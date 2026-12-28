use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use futures_util::{stream, StreamExt};
use http_body_util::Full;
use hyper::{body::Bytes, service::service_fn, Request, Response, StatusCode as HyperStatus};
use hyper_util::rt::TokioIo;
use reqwest::{Client, Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    convert::Infallible,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tempfile::NamedTempFile;
use tokio::{
    net::TcpListener,
    sync::{oneshot, watch, Mutex},
};
use url::{form_urlencoded, Url};

const DEFAULT_SCOPE: &str = "https://www.googleapis.com/auth/calendar";
const DEFAULT_AUTH_URI: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const DEFAULT_TOKEN_URI: &str = "https://oauth2.googleapis.com/token";
const DEFAULT_CALENDAR_API_BASE: &str = "https://www.googleapis.com/calendar/v3";
const CLIENT_SECRET_FILE: &str = "client_secret.json";
const TOKEN_FILE: &str = "token.json";
const SYNC_STATE_FILE: &str = "sync-state.json";
const AUTH_TIMEOUT: Duration = Duration::from_secs(300);
const CURRENT_SCHEMA_VERSION: u32 = 1;
/// Event writes in flight at once. The request rate is set by `WRITE_INTERVAL`, not by this.
const MAX_CONCURRENT_MUTATIONS: usize = 5;
/// Minimum gap between two writes: 300/min, half of Google's 600/min per-user quota, and slow
/// enough for the separate burst limit on writes to a single calendar.
const WRITE_INTERVAL: Duration = Duration::from_millis(200);
/// Attempts for one request that hits transient 5xx or safe transport errors.
const TRANSIENT_ATTEMPTS: u32 = 3;
/// Attempts for one rate-limited (429/403) request, backing off 1, 2, 4 and 8 seconds.
const RATE_LIMIT_ATTEMPTS: u32 = 5;
const RATE_LIMIT_BASE_MS: u64 = if cfg!(test) { 10 } else { 1000 };
/// Attempts for OAuth token exchange on transient transport failures.
const OAUTH_TRANSPORT_ATTEMPTS: u32 = 2;
/// Upper bound on paginated list responses so malformed nextPageToken values cannot loop forever.
const MAX_LIST_PAGES: usize = 50;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleCalendarStatus {
    pub has_client_secret: bool,
    pub has_token: bool,
    pub client_id_hint: Option<String>,
    pub token_expires_at: Option<i64>,
    pub calendar_id: Option<String>,
    pub calendar_summary: Option<String>,
    pub last_synced_at: Option<String>,
    pub tracked_count: usize,
    pub days: Option<u32>,
    pub sync_on_close: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CalendarSyncEventEntry {
    pub event_id: String,
    pub date: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CalendarSyncState {
    #[serde(default)]
    pub schema_version: Option<u32>,
    #[serde(default)]
    pub calendar_id: Option<String>,
    #[serde(default)]
    pub calendar_summary: Option<String>,
    #[serde(default)]
    pub last_synced_at: Option<String>,
    #[serde(default)]
    pub days: Option<u32>,
    #[serde(default)]
    pub sync_on_close: bool,
    #[serde(default)]
    pub events: HashMap<String, CalendarSyncEventEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEventDateTime {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date_time: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_zone: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteCalendarEvent {
    pub id: String,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub start: Option<CalendarEventDateTime>,
    #[serde(default)]
    pub end: Option<CalendarEventDateTime>,
    #[serde(default)]
    pub studyplan_key: Option<String>,
    #[serde(default)]
    pub updated: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarRemoteSnapshot {
    pub calendar_id: Option<String>,
    pub calendar_summary: Option<String>,
    pub events: Vec<RemoteCalendarEvent>,
    pub sync_state: CalendarSyncState,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CalendarEventMutation {
    #[serde(rename_all = "camelCase")]
    Insert {
        key: String,
        summary: String,
        description: String,
        start: CalendarEventDateTime,
        end: CalendarEventDateTime,
    },
    #[serde(rename_all = "camelCase")]
    Patch {
        event_id: String,
        key: String,
        summary: String,
        description: String,
        start: CalendarEventDateTime,
        end: CalendarEventDateTime,
    },
    #[serde(rename_all = "camelCase")]
    Delete { event_id: String },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarApplyMutationsResult {
    pub created_ids: HashMap<String, String>,
    pub status: GoogleCalendarStatus,
}

#[derive(Debug, Clone)]
struct ClientConfig {
    client_id: String,
    client_secret: String,
    auth_uri: String,
    token_uri: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredToken {
    access_token: String,
    refresh_token: Option<String>,
    expires_at: i64,
    #[serde(default)]
    scope: String,
    #[serde(default)]
    token_type: String,
    #[serde(default)]
    obtained_at_ms: i64,
}

#[derive(Debug, Deserialize)]
struct CalendarListEntry {
    id: String,
    #[serde(default)]
    summary: String,
    #[serde(default)]
    primary: bool,
    #[serde(default, rename = "accessRole")]
    access_role: String,
    #[serde(default)]
    deleted: bool,
}

#[derive(Debug, Deserialize)]
struct CalendarListResponse {
    #[serde(default)]
    items: Vec<CalendarListEntry>,
    #[serde(rename = "nextPageToken")]
    next_page_token: Option<String>,
}

#[derive(Debug, Deserialize)]
struct CreatedCalendarResponse {
    id: String,
    #[serde(default)]
    summary: String,
}

#[derive(Debug, Deserialize)]
struct RawExtendedProperties {
    #[serde(default)]
    private: HashMap<String, String>,
}

#[derive(Debug, Deserialize)]
struct RawCalendarEvent {
    id: String,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    summary: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    start: Option<CalendarEventDateTime>,
    #[serde(default)]
    end: Option<CalendarEventDateTime>,
    #[serde(default, rename = "extendedProperties")]
    extended_properties: Option<RawExtendedProperties>,
    #[serde(default)]
    updated: Option<String>,
}

#[derive(Debug, Deserialize)]
struct CalendarEventsListResponse {
    #[serde(default)]
    items: Vec<RawCalendarEvent>,
    #[serde(rename = "nextPageToken")]
    next_page_token: Option<String>,
}

type AuthCancelSlot = Arc<std::sync::Mutex<Option<(u64, oneshot::Sender<()>)>>>;

struct AuthCancelGuard {
    id: u64,
    slot: AuthCancelSlot,
}

impl Drop for AuthCancelGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.slot.lock() {
            if guard.as_ref().map(|(id, _)| *id) == Some(self.id) {
                guard.take();
            }
        }
    }
}

#[derive(Clone)]
pub struct GoogleCalendarService {
    dir: Result<PathBuf, String>,
    legacy_secret_dir: Option<PathBuf>,
    http: Client,
    /// Guards fast local file reads/writes only (never held across OAuth waits or network I/O).
    state_lock: Arc<Mutex<()>>,
    /// Serializes remote calendar sync operations (`fetch_snapshot` / `apply_mutations`).
    sync_lock: Arc<Mutex<()>>,
    token_lock: Arc<Mutex<()>>,
    /// Earliest time the next write may be sent; pushed back while Google is rate limiting.
    next_write: Arc<std::sync::Mutex<tokio::time::Instant>>,
    auth_cancel: AuthCancelSlot,
    auth_seq: Arc<AtomicU64>,
    sync_cancel_tx: Arc<watch::Sender<u64>>,
    api_base_url: String,
    oauth_token_override: Option<String>,
    #[cfg(test)]
    skip_browser_open: bool,
}

impl GoogleCalendarService {
    pub fn new(dir: Result<PathBuf, String>, legacy_secret_dir: Option<PathBuf>) -> Self {
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(15))
            .pool_idle_timeout(Duration::from_secs(20))
            .tcp_keepalive(Duration::from_secs(30))
            .build()
            .expect("HTTPクライアントを初期化できませんでした");
        let (sync_cancel_tx, _) = watch::channel(0u64);
        Self {
            dir,
            legacy_secret_dir,
            http,
            state_lock: Arc::new(Mutex::new(())),
            sync_lock: Arc::new(Mutex::new(())),
            token_lock: Arc::new(Mutex::new(())),
            next_write: Arc::new(std::sync::Mutex::new(tokio::time::Instant::now())),
            auth_cancel: Arc::new(std::sync::Mutex::new(None)),
            auth_seq: Arc::new(AtomicU64::new(0)),
            sync_cancel_tx: Arc::new(sync_cancel_tx),
            api_base_url: DEFAULT_CALENDAR_API_BASE.to_string(),
            oauth_token_override: None,
            #[cfg(test)]
            skip_browser_open: false,
        }
    }

    pub fn cancel_auth(&self) {
        if let Ok(mut slot) = self.auth_cancel.lock() {
            if let Some((_, tx)) = slot.take() {
                let _ = tx.send(());
            }
        }
    }

    pub fn cancel_sync(&self) {
        self.sync_cancel_tx
            .send_modify(|gen| *gen = gen.wrapping_add(1));
    }

    #[cfg(test)]
    fn with_endpoints(dir: PathBuf, api_base_url: String, token_url: String) -> Self {
        Self::with_endpoints_and_legacy(dir, None, api_base_url, token_url)
    }

    #[cfg(test)]
    fn with_endpoints_and_legacy(
        dir: PathBuf,
        legacy_secret_dir: Option<PathBuf>,
        api_base_url: String,
        token_url: String,
    ) -> Self {
        let mut service = Self::new(Ok(dir), legacy_secret_dir);
        service.api_base_url = api_base_url;
        service.oauth_token_override = Some(token_url);
        service
    }

    fn base_dir(&self) -> Result<&PathBuf, String> {
        self.dir
            .as_ref()
            .map_err(|e| format!("Google カレンダー同期の保存先を確認できません。{e}"))
    }

    fn file_path(&self, name: &str) -> Result<PathBuf, String> {
        Ok(self.base_dir()?.join(name))
    }

    fn resolve_client_secret_path(&self) -> Result<Option<PathBuf>, String> {
        let primary = self.file_path(CLIENT_SECRET_FILE)?;
        if primary.exists() {
            return Ok(Some(primary));
        }
        if let Some(ref legacy_dir) = self.legacy_secret_dir {
            let legacy = legacy_dir.join(CLIENT_SECRET_FILE);
            if legacy.exists() {
                return Ok(Some(legacy));
            }
        }
        Ok(None)
    }

    fn read_client_config(&self) -> Result<ClientConfig, String> {
        let path = self.resolve_client_secret_path()?.ok_or_else(|| {
            "OAuth クライアント JSON が未設定です。「JSONを選択」から client_secret.json を取り込んでください。"
                .to_string()
        })?;
        let raw = fs::read_to_string(&path)
            .map_err(|e| format!("client_secret.json を読み取れません: {e}"))?;
        parse_client_secret_json(&raw)
    }

    fn read_token(&self) -> Result<Option<StoredToken>, String> {
        let path = self.file_path(TOKEN_FILE)?;
        if !path.exists() {
            return Ok(None);
        }
        let raw = match fs::read_to_string(&path) {
            Ok(text) => text,
            Err(_) => return Ok(None),
        };
        Ok(serde_json::from_str(&raw).ok())
    }

    fn read_sync_state(&self) -> Result<CalendarSyncState, String> {
        let path = self.file_path(SYNC_STATE_FILE)?;
        if !path.exists() {
            return Ok(CalendarSyncState::default());
        }
        let raw = match fs::read_to_string(&path) {
            Ok(text) => text,
            Err(_) => return Ok(CalendarSyncState::default()),
        };
        Ok(serde_json::from_str(&raw).unwrap_or_default())
    }

    fn build_status(&self) -> Result<GoogleCalendarStatus, String> {
        let client_id_hint = match self.resolve_client_secret_path()? {
            Some(path) => fs::read_to_string(&path)
                .ok()
                .and_then(|raw| parse_client_secret_json(&raw).ok())
                .map(|cfg| mask_client_id(&cfg.client_id)),
            None => None,
        };
        let token = self.read_token()?;
        let sync_state = self.read_sync_state()?;
        let effective_days =
            if sync_state.schema_version.unwrap_or(0) >= CURRENT_SCHEMA_VERSION {
                sync_state.days
            } else {
                None
            };
        Ok(GoogleCalendarStatus {
            has_client_secret: client_id_hint.is_some(),
            has_token: token.is_some(),
            client_id_hint,
            token_expires_at: token.as_ref().map(|t| t.expires_at),
            calendar_id: sync_state.calendar_id,
            calendar_summary: sync_state.calendar_summary,
            last_synced_at: sync_state.last_synced_at,
            tracked_count: sync_state.events.len(),
            days: effective_days,
            sync_on_close: sync_state.sync_on_close,
        })
    }

    pub async fn status(&self) -> Result<GoogleCalendarStatus, String> {
        let _guard = self.state_lock.lock().await;
        self.build_status()
    }

    pub async fn import_secret(&self, path: &str) -> Result<GoogleCalendarStatus, String> {
        let _guard = self.state_lock.lock().await;
        let raw = fs::read_to_string(path)
            .map_err(|e| format!("選択した JSON ファイルを読み取れません: {e}"))?;
        let _parsed = parse_client_secret_json(&raw)?;
        let dest = self.file_path(CLIENT_SECRET_FILE)?;
        write_atomic(&dest, raw.as_bytes())?;
        self.build_status()
    }

    pub async fn sign_out(&self) -> Result<GoogleCalendarStatus, String> {
        self.cancel_auth();
        let _guard = self.state_lock.lock().await;
        let path = self.file_path(TOKEN_FILE)?;
        if path.exists() {
            fs::remove_file(&path)
                .map_err(|e| format!("認証トークンを削除できません: {e}"))?;
        }
        self.build_status()
    }

    pub async fn reset_state(&self) -> Result<GoogleCalendarStatus, String> {
        let _guard = self.state_lock.lock().await;
        let path = self.file_path(SYNC_STATE_FILE)?;
        if path.exists() {
            fs::remove_file(&path)
                .map_err(|e| format!("同期状態を初期化できません: {e}"))?;
        }
        self.build_status()
    }

    pub async fn update_settings(
        &self,
        sync_on_close: bool,
        days: u32,
        calendar_summary: &str,
    ) -> Result<GoogleCalendarStatus, String> {
        let _guard = self.state_lock.lock().await;
        if !(1..=180).contains(&days) {
            return Err("同期日数は 1〜180 日の範囲で指定してください。".to_string());
        }
        let mut sync_state = self.read_sync_state()?;
        let normalized_summary = if calendar_summary.trim().is_empty() {
            "StudyPlan".to_string()
        } else {
            calendar_summary.trim().to_string()
        };
        sync_state.schema_version = Some(CURRENT_SCHEMA_VERSION);
        sync_state.sync_on_close = sync_on_close;
        sync_state.days = Some(days);
        sync_state.calendar_summary = Some(normalized_summary);
        let dest = self.file_path(SYNC_STATE_FILE)?;
        let bytes = serde_json::to_vec_pretty(&sync_state).map_err(|e| e.to_string())?;
        write_atomic(&dest, &bytes)?;
        self.build_status()
    }

    pub async fn authenticate(&self) -> Result<GoogleCalendarStatus, SyncError> {
        let client = {
            let _guard = self.state_lock.lock().await;
            self.read_client_config()?
        };

        let auth_id = self.auth_seq.fetch_add(1, Ordering::Relaxed) + 1;
        let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
        if let Ok(mut slot) = self.auth_cancel.lock() {
            if let Some((_, prev_tx)) = slot.replace((auth_id, cancel_tx)) {
                let _ = prev_tx.send(());
            }
        }
        let _auth_guard = AuthCancelGuard {
            id: auth_id,
            slot: self.auth_cancel.clone(),
        };

        let (code_verifier, code_challenge) = generate_pkce()?;
        let state = random_base64_url(16)?;

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("認証待受サーバーを起動できません: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("認証待受ポートを取得できません: {e}"))?
            .port();
        let redirect_uri = format!("http://127.0.0.1:{port}/callback");

        let mut auth_url = Url::parse(&client.auth_uri)
            .map_err(|e| format!("認可エンドポイント URL が不正です: {e}"))?;
        if auth_url.scheme() != "https" {
            return Err("認可エンドポイントは https のみ許可されています。".to_string().into());
        }
        auth_url
            .query_pairs_mut()
            .append_pair("client_id", &client.client_id)
            .append_pair("redirect_uri", &redirect_uri)
            .append_pair("response_type", "code")
            .append_pair("scope", DEFAULT_SCOPE)
            .append_pair("access_type", "offline")
            .append_pair("prompt", "consent")
            .append_pair("code_challenge", &code_challenge)
            .append_pair("code_challenge_method", "S256")
            .append_pair("state", &state);

        #[cfg(test)]
        let skip_browser_open = self.skip_browser_open;
        #[cfg(not(test))]
        let skip_browser_open = false;

        let code = wait_for_oauth_callback(
            listener,
            &state,
            auth_url.as_str(),
            &mut cancel_rx,
            skip_browser_open,
        )
        .await?;

        let token_uri = self
            .oauth_token_override
            .as_deref()
            .unwrap_or(&client.token_uri);
        let token_params = [
            ("code", code.as_str()),
            ("client_id", client.client_id.as_str()),
            ("client_secret", client.client_secret.as_str()),
            ("redirect_uri", redirect_uri.as_str()),
            ("grant_type", "authorization_code"),
            ("code_verifier", code_verifier.as_str()),
        ];
        let token_data = tokio::select! {
            biased;
            _ = &mut cancel_rx => {
                return Err(SyncError::cancelled("Google 認証をキャンセルしました。"));
            }
            res = self.exchange_token(token_uri, &token_params) => {
                res.map_err(|e| SyncError::from(e.message))?
            }
        };

        if cancel_rx.try_recv().is_ok() {
            return Err(SyncError::cancelled("Google 認証をキャンセルしました。"));
        }

        let now = now_millis();
        let access_token = token_data
            .get("access_token")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "Google OAuth からアクセストークンが返されませんでした。".to_string())?
            .to_string();
        let refresh_token = token_data
            .get("refresh_token")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let expires_in = token_data
            .get("expires_in")
            .and_then(Value::as_i64)
            .unwrap_or(3600);

        let stored = StoredToken {
            access_token,
            refresh_token,
            expires_at: now + expires_in * 1000,
            scope: token_data
                .get("scope")
                .and_then(Value::as_str)
                .unwrap_or(DEFAULT_SCOPE)
                .to_string(),
            token_type: token_data
                .get("token_type")
                .and_then(Value::as_str)
                .unwrap_or("Bearer")
                .to_string(),
            obtained_at_ms: now,
        };
        let _guard = self.state_lock.lock().await;
        let dest = self.file_path(TOKEN_FILE)?;
        let json_bytes = serde_json::to_vec_pretty(&stored).map_err(|e| e.to_string())?;
        write_atomic(&dest, &json_bytes)?;
        Ok(self.build_status()?)
    }

    pub async fn fetch_snapshot(
        &self,
        calendar_summary: &str,
        time_zone: &str,
        create_if_missing: bool,
        time_min: &str,
    ) -> Result<CalendarRemoteSnapshot, SyncError> {
        let mut cancel_rx = self.sync_cancel_tx.subscribe();
        let _guard = tokio::select! {
            biased;
            _ = cancel_rx.changed() => {
                return Err(SyncError::cancelled("Google カレンダー同期をキャンセルしました。"));
            }
            guard = self.sync_lock.lock() => guard,
        };
        tokio::select! {
            biased;
            _ = cancel_rx.changed() => {
                Err(SyncError::cancelled("Google カレンダー同期をキャンセルしました。"))
            }
            res = self.fetch_snapshot_inner(
                calendar_summary,
                time_zone,
                create_if_missing,
                time_min,
            ) => res,
        }
    }

    async fn fetch_snapshot_inner(
        &self,
        calendar_summary: &str,
        time_zone: &str,
        create_if_missing: bool,
        time_min: &str,
    ) -> Result<CalendarRemoteSnapshot, SyncError> {
        let sync_state = {
            let _guard = self.state_lock.lock().await;
            self.read_sync_state()?
        };
        let normalized_summary = if calendar_summary.trim().is_empty() {
            "StudyPlan"
        } else {
            calendar_summary.trim()
        };
        let normalized_tz = if time_zone.trim().is_empty() {
            "Asia/Tokyo"
        } else {
            time_zone.trim()
        };

        if let Some(cached_id) = sync_state
            .calendar_id
            .as_deref()
            .filter(|id| !id.is_empty() && *id != "primary")
        {
            if sync_state.calendar_summary.as_deref().map(str::trim) == Some(normalized_summary) {
                match self.list_calendar_events(cached_id, time_min).await {
                    Ok(events) => {
                        return Ok(CalendarRemoteSnapshot {
                            calendar_id: Some(cached_id.to_string()),
                            calendar_summary: Some(normalized_summary.to_string()),
                            events,
                            sync_state,
                        });
                    }
                    Err(err)
                        if matches!(
                            err.status,
                            Some(StatusCode::NOT_FOUND | StatusCode::GONE)
                        ) =>
                    {
                        // Cached calendar disappeared remotely; fall back to full discovery.
                    }
                    Err(err) => return Err(err),
                }
            }
        }

        let calendars = self.list_calendars().await?;
        let writable_secondary = |c: &&CalendarListEntry| -> bool {
            !c.deleted
                && !c.primary
                && (c.access_role == "owner" || c.access_role == "writer")
        };

        let matched = sync_state
            .calendar_id
            .as_deref()
            .and_then(|id| calendars.iter().filter(writable_secondary).find(|c| c.id == id))
            .or_else(|| {
                calendars
                    .iter()
                    .filter(writable_secondary)
                    .find(|c| c.summary == normalized_summary)
            });

        let target_cal = match matched {
            Some(found) => Some((found.id.clone(), found.summary.clone())),
            None if create_if_missing => {
                let created = self
                    .create_secondary_calendar(normalized_summary, normalized_tz)
                    .await?;
                let summary = if created.summary.trim().is_empty() {
                    normalized_summary.to_string()
                } else {
                    created.summary
                };
                Some((created.id, summary))
            }
            None => None,
        };

        let (calendar_id, resolved_summary, events) = match target_cal {
            Some((id, summary)) => {
                let events = self.list_calendar_events(&id, time_min).await?;
                (Some(id), Some(summary), events)
            }
            None => (None, Some(normalized_summary.to_string()), Vec::new()),
        };

        Ok(CalendarRemoteSnapshot {
            calendar_id,
            calendar_summary: resolved_summary,
            events,
            sync_state,
        })
    }

    pub async fn apply_mutations(
        &self,
        calendar_id: &str,
        operations: Vec<CalendarEventMutation>,
        next_sync_state: CalendarSyncState,
    ) -> Result<CalendarApplyMutationsResult, SyncError> {
        let mut cancel_rx = self.sync_cancel_tx.subscribe();
        let _guard = tokio::select! {
            biased;
            _ = cancel_rx.changed() => {
                return Err(SyncError::cancelled("Google カレンダー同期をキャンセルしました。"));
            }
            guard = self.sync_lock.lock() => guard,
        };
        tokio::select! {
            biased;
            _ = cancel_rx.changed() => {
                Err(SyncError::cancelled("Google カレンダー同期をキャンセルしました。"))
            }
            res = self.apply_mutations_inner(calendar_id, operations, next_sync_state) => res,
        }
    }

    async fn apply_mutations_inner(
        &self,
        calendar_id: &str,
        operations: Vec<CalendarEventMutation>,
        mut next_sync_state: CalendarSyncState,
    ) -> Result<CalendarApplyMutationsResult, SyncError> {
        let mut created_ids = HashMap::new();
        if !operations.is_empty() {
            // Refresh the access token once so the concurrent requests below never race to refresh it.
            self.get_valid_access_token(None).await?;

            // Each event is one API call; stop dispatching immediately on the first error so a
            // network outage or rate limit does not stall across dozens of queued writes.
            let mut pending = stream::iter(operations)
                .map(|op| self.apply_mutation(calendar_id, op))
                .buffer_unordered(MAX_CONCURRENT_MUTATIONS);
            while let Some(result) = pending.next().await {
                if let Some((key, id)) = result? {
                    if let Some(entry) = next_sync_state.events.get_mut(&key) {
                        entry.event_id = id.clone();
                    }
                    created_ids.insert(key, id);
                }
            }
        }

        let _state_guard = self.state_lock.lock().await;
        let dest = self.file_path(SYNC_STATE_FILE)?;
        let bytes = serde_json::to_vec_pretty(&next_sync_state).map_err(|e| e.to_string())?;
        write_atomic(&dest, &bytes)?;

        Ok(CalendarApplyMutationsResult {
            created_ids,
            status: self.build_status()?,
        })
    }

    /// Apply one mutation; an insert returns its StudyPlan key and the created event ID.
    async fn apply_mutation(
        &self,
        calendar_id: &str,
        op: CalendarEventMutation,
    ) -> Result<Option<(String, String)>, SyncError> {
        match op {
                CalendarEventMutation::Insert {
                    key,
                    summary,
                    description,
                    start,
                    end,
                } => {
                    let body = json!({
                        "summary": summary,
                        "description": description,
                        "start": event_dt_to_json(&start, false)?,
                        "end": event_dt_to_json(&end, false)?,
                        "extendedProperties": {
                            "private": {
                                "studyplanKey": key,
                                "studyplanVersion": "1",
                            }
                        }
                    });
                    let created = self
                        .api_json(
                            Method::POST,
                            &["calendars", calendar_id, "events"],
                            &[],
                            Some(body),
                            false,
                        )
                        .await?;
                    let id = created
                        .get("id")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| {
                            "作成した Google カレンダー予定の ID を取得できませんでした。".to_string()
                        })?
                        .to_string();
                    Ok(Some((key, id)))
                }
                CalendarEventMutation::Patch {
                    event_id,
                    key,
                    summary,
                    description,
                    start,
                    end,
                } => {
                    let body = json!({
                        "summary": summary,
                        "description": description,
                        "start": event_dt_to_json(&start, true)?,
                        "end": event_dt_to_json(&end, true)?,
                        "extendedProperties": {
                            "private": {
                                "studyplanKey": key,
                                "studyplanVersion": "1",
                            }
                        }
                    });
                    self.api_json(
                        Method::PATCH,
                        &["calendars", calendar_id, "events", &event_id],
                        &[],
                        Some(body),
                        false,
                    )
                    .await?;
                    Ok(None)
                }
                CalendarEventMutation::Delete { event_id } => {
                    self.api_json(
                        Method::DELETE,
                        &["calendars", calendar_id, "events", &event_id],
                        &[],
                        None,
                        true,
                    )
                    .await?;
                    Ok(None)
                }
        }
    }

    async fn get_valid_access_token(&self, failed_token: Option<&str>) -> Result<String, SyncError> {
        let token = self.read_token()?.ok_or_else(not_signed_in)?;
        let now = now_millis();
        if failed_token.is_none()
            && !token.access_token.is_empty()
            && now < token.expires_at - 60_000
        {
            return Ok(token.access_token);
        }

        let _token_guard = self.token_lock.lock().await;
        let token = self.read_token()?.ok_or_else(not_signed_in)?;
        let now = now_millis();
        if !token.access_token.is_empty()
            && now < token.expires_at - 60_000
            && failed_token != Some(token.access_token.as_str())
        {
            return Ok(token.access_token);
        }
        let refresh_token = token
            .refresh_token
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                SyncError::auth(
                    "更新用リフレッシュトークンがありません。「再認証」から Google にログインし直してください。",
                )
            })?;

        let client = self.read_client_config()?;
        let token_uri = self
            .oauth_token_override
            .as_deref()
            .unwrap_or(&client.token_uri);
        let refreshed = self
            .exchange_token(
                token_uri,
                &[
                    ("client_id", client.client_id.as_str()),
                    ("client_secret", client.client_secret.as_str()),
                    ("refresh_token", refresh_token),
                    ("grant_type", "refresh_token"),
                ],
            )
            .await
            .map_err(|e| {
                if e.oauth_error.as_deref() == Some("invalid_grant") {
                    SyncError::auth(
                        "Google 認証の有効期限が切れたか無効になりました（テスト公開モードでは 7 日間で失効します）。「再認証」から Google にログインし直してください。",
                    )
                } else {
                    SyncError::from(e.message)
                }
            })?;

        let now_after = now_millis();
        let next_access = refreshed
            .get("access_token")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "トークン更新応答に access_token が含まれていません。".to_string())?
            .to_string();
        let next_refresh = refreshed
            .get("refresh_token")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| token.refresh_token.clone());
        let expires_in = refreshed
            .get("expires_in")
            .and_then(Value::as_i64)
            .unwrap_or(3600);

        let updated = StoredToken {
            access_token: next_access.clone(),
            refresh_token: next_refresh,
            expires_at: now_after + expires_in * 1000,
            scope: refreshed
                .get("scope")
                .and_then(Value::as_str)
                .unwrap_or(&token.scope)
                .to_string(),
            token_type: refreshed
                .get("token_type")
                .and_then(Value::as_str)
                .unwrap_or(&token.token_type)
                .to_string(),
            obtained_at_ms: now_after,
        };
        let _state_guard = self.state_lock.lock().await;
        let dest = self.file_path(TOKEN_FILE)?;
        let bytes = serde_json::to_vec_pretty(&updated).map_err(|e| e.to_string())?;
        write_atomic(&dest, &bytes)?;
        Ok(next_access)
    }

    async fn exchange_token(
        &self,
        token_uri: &str,
        params: &[(&str, &str)],
    ) -> Result<Value, OAuthExchangeError> {
        let body = {
            let mut ser = form_urlencoded::Serializer::new(String::new());
            for (k, v) in params {
                ser.append_pair(k, v);
            }
            ser.finish()
        };

        let is_refresh_grant = params
            .iter()
            .any(|(k, v)| *k == "grant_type" && *v == "refresh_token");
        let mut attempts: u32 = 0;
        let res = loop {
            match self
                .http
                .post(token_uri)
                .header("Content-Type", "application/x-www-form-urlencoded")
                .body(body.clone())
                .send()
                .await
            {
                Ok(resp) => break resp,
                Err(e)
                    if (e.is_connect() || (e.is_timeout() && is_refresh_grant))
                        && attempts + 1 < OAUTH_TRANSPORT_ATTEMPTS =>
                {
                    attempts += 1;
                    tokio::time::sleep(Duration::from_millis(350)).await;
                }
                Err(e) => {
                    return Err(OAuthExchangeError {
                        oauth_error: None,
                        message: format!("Google OAuth サーバーへ接続できませんでした: {e}"),
                    });
                }
            }
        };

        let status = res.status();
        let text = res.text().await.unwrap_or_default();
        let data: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({}));
        if !status.is_success() {
            let code = data
                .get("error")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| format!("HTTP_{}", status.as_u16()));
            let desc = data
                .get("error_description")
                .and_then(Value::as_str)
                .unwrap_or("詳細は返されませんでした");
            return Err(OAuthExchangeError {
                oauth_error: Some(code.clone()),
                message: format!("Google OAuth トークン取得に失敗しました ({code}): {desc}"),
            });
        }
        Ok(data)
    }

    async fn list_calendars(&self) -> Result<Vec<CalendarListEntry>, SyncError> {
        let mut items = Vec::new();
        let mut page_token: Option<String> = None;
        let mut seen_tokens = HashSet::new();
        for _ in 0..MAX_LIST_PAGES {
            let mut query: Vec<(&str, String)> = vec![("maxResults", "250".to_string())];
            if let Some(ref token) = page_token {
                query.push(("pageToken", token.clone()));
            }
            let val = self
                .api_json(
                    Method::GET,
                    &["users", "me", "calendarList"],
                    &query,
                    None,
                    false,
                )
                .await?;
            let parsed: CalendarListResponse = serde_json::from_value(val)
                .map_err(|e| format!("Google カレンダー一覧の解析に失敗しました: {e}"))?;
            items.extend(parsed.items);
            match parsed.next_page_token {
                Some(t) if !t.is_empty() && seen_tokens.insert(t.clone()) => page_token = Some(t),
                _ => break,
            }
        }
        Ok(items)
    }

    async fn create_secondary_calendar(
        &self,
        summary: &str,
        time_zone: &str,
    ) -> Result<CreatedCalendarResponse, SyncError> {
        let val = self
            .api_json(
                Method::POST,
                &["calendars"],
                &[],
                Some(json!({ "summary": summary, "timeZone": time_zone })),
                false,
            )
            .await?;
        serde_json::from_value(val)
            .map_err(|e| format!("作成した Google カレンダーの解析に失敗しました: {e}").into())
    }

    async fn list_calendar_events(
        &self,
        calendar_id: &str,
        time_min: &str,
    ) -> Result<Vec<RemoteCalendarEvent>, SyncError> {
        let mut items = Vec::new();
        let mut page_token: Option<String> = None;
        let mut seen_tokens = HashSet::new();
        for _ in 0..MAX_LIST_PAGES {
            let mut query: Vec<(&str, String)> = vec![
                ("showDeleted", "false".to_string()),
                ("singleEvents", "false".to_string()),
                ("maxResults", "250".to_string()),
            ];
            if !time_min.trim().is_empty() {
                query.push(("timeMin", time_min.trim().to_string()));
            }
            if let Some(ref token) = page_token {
                query.push(("pageToken", token.clone()));
            }
            let val = self
                .api_json(
                    Method::GET,
                    &["calendars", calendar_id, "events"],
                    &query,
                    None,
                    false,
                )
                .await?;
            let parsed: CalendarEventsListResponse = serde_json::from_value(val)
                .map_err(|e| format!("Google カレンダー予定一覧の解析に失敗しました: {e}"))?;
            for raw in parsed.items {
                let studyplan_key = raw
                    .extended_properties
                    .and_then(|ep| ep.private.get("studyplanKey").cloned())
                    .filter(|s| !s.is_empty());
                items.push(RemoteCalendarEvent {
                    id: raw.id,
                    status: raw.status,
                    summary: raw.summary,
                    description: raw.description,
                    start: raw.start,
                    end: raw.end,
                    studyplan_key,
                    updated: raw.updated,
                });
            }
            match parsed.next_page_token {
                Some(t) if !t.is_empty() && seen_tokens.insert(t.clone()) => page_token = Some(t),
                _ => break,
            }
        }
        Ok(items)
    }

    async fn wait_for_write_slot(&self) {
        loop {
            let until = {
                let mut next = self.next_write.lock().unwrap_or_else(|e| e.into_inner());
                let now = tokio::time::Instant::now();
                if *next <= now {
                    *next = now + WRITE_INTERVAL;
                    return;
                }
                *next
            };
            tokio::time::sleep_until(until).await;
        }
    }

    fn defer_writes(&self, delay: Duration) {
        let mut next = self.next_write.lock().unwrap_or_else(|e| e.into_inner());
        *next = (*next).max(tokio::time::Instant::now() + delay);
    }

    async fn api_json(
        &self,
        method: Method,
        segments: &[&str],
        query: &[(&str, String)],
        body: Option<Value>,
        ignore_not_found: bool,
    ) -> Result<Value, SyncError> {
        let mut auth_retried = false;
        let mut failed_token: Option<String> = None;
        let mut transient_attempts: u32 = 0;
        loop {
            if method != Method::GET {
                self.wait_for_write_slot().await;
            }
            let token = self.get_valid_access_token(failed_token.as_deref()).await?;
            let url = build_api_url(&self.api_base_url, segments, query)?;

            let mut req = self.http.request(method.clone(), url).bearer_auth(&token);
            if let Some(ref payload) = body {
                req = req.json(payload);
            }

            let res = match req.send().await {
                Ok(resp) => resp,
                Err(e)
                    if (e.is_connect() || (e.is_timeout() && method != Method::POST))
                        && transient_attempts + 1 < TRANSIENT_ATTEMPTS =>
                {
                    transient_attempts += 1;
                    tokio::time::sleep(Duration::from_millis(transient_backoff_ms(
                        transient_attempts,
                    )))
                    .await;
                    continue;
                }
                Err(e) => {
                    return Err(format!("Google Calendar API への接続に失敗しました: {e}").into());
                }
            };
            let status = res.status();
            let retry_after_ms =
                parse_retry_after_ms(res.headers().get(reqwest::header::RETRY_AFTER));
            if status == StatusCode::UNAUTHORIZED && !auth_retried {
                auth_retried = true;
                failed_token = Some(token);
                continue;
            }
            if status == StatusCode::NO_CONTENT
                || (ignore_not_found
                    && (status == StatusCode::NOT_FOUND || status == StatusCode::GONE))
            {
                return Ok(Value::Null);
            }
            let text = res.text().await.unwrap_or_default();
            let parsed: Value = if text.is_empty() {
                Value::Null
            } else {
                serde_json::from_str(&text).unwrap_or_else(|_| json!({ "raw": text }))
            };
            if !status.is_success() {
                let msg = parsed
                    .pointer("/error/message")
                    .and_then(Value::as_str)
                    .or_else(|| parsed.get("error_description").and_then(Value::as_str))
                    .unwrap_or("API がエラーを返しました");
                let reason = parsed
                    .pointer("/error/errors/0/reason")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let rate_limit = status == StatusCode::TOO_MANY_REQUESTS
                    || (status == StatusCode::FORBIDDEN
                        && matches!(reason, "rateLimitExceeded" | "userRateLimitExceeded"));
                let transient_5xx = matches!(
                    status,
                    StatusCode::INTERNAL_SERVER_ERROR
                        | StatusCode::BAD_GATEWAY
                        | StatusCode::SERVICE_UNAVAILABLE
                        | StatusCode::GATEWAY_TIMEOUT
                );
                let attempts = if rate_limit {
                    RATE_LIMIT_ATTEMPTS
                } else {
                    TRANSIENT_ATTEMPTS
                };
                if (transient_5xx || rate_limit) && transient_attempts + 1 < attempts {
                    transient_attempts += 1;
                    let backoff_ms = if rate_limit {
                        RATE_LIMIT_BASE_MS << (transient_attempts - 1)
                    } else {
                        transient_backoff_ms(transient_attempts)
                    };
                    let delay =
                        Duration::from_millis(retry_after_ms.unwrap_or(0).max(backoff_ms));
                    if rate_limit {
                        // Hold back the other writes too; they would only be rejected as well.
                        self.defer_writes(delay);
                    }
                    tokio::time::sleep(delay).await;
                    continue;
                }
                if rate_limit {
                    return Err(SyncError::status(
                        status,
                        "Google カレンダーの利用制限（レート制限）に達しました。数分おいて同期し直すと、続きから反映されます。",
                    ));
                }
                if status == StatusCode::FORBIDDEN && reason == "quotaExceeded" {
                    return Err(SyncError::status(
                        status,
                        "Google カレンダーの利用上限に達しました。時間をおいて同期し直すと、続きから反映されます。",
                    ));
                }
                if status == StatusCode::UNAUTHORIZED {
                    // Still rejected after refreshing the token once: only signing in again helps.
                    return Err(SyncError::auth(
                        "Google 認証に失敗しました。「再認証」から Google にログインし直してください。",
                    ));
                }
                if status == StatusCode::FORBIDDEN {
                    if reason == "accessNotConfigured"
                        || msg.contains("has not been used")
                        || msg.contains("is disabled")
                    {
                        return Err(SyncError::status(
                            status,
                            "Google Calendar API が有効になっていません。Google Cloud Console の「API とサービス」から Google Calendar API を有効にしてください。",
                        ));
                    }
                    if reason == "insufficientPermissions"
                        || msg.to_ascii_lowercase().contains("insufficient")
                        || msg.contains("ACCESS_TOKEN_SCOPE_INSUFFICIENT")
                    {
                        return Err(SyncError::auth(
                            "Google カレンダーのアクセス権限が不足しています。「再認証」から権限を許可し直してください。",
                        ));
                    }
                }
                return Err(SyncError::status(
                    status,
                    &format!(
                        "Google Calendar API エラー ({method} /{} -> {}): {msg}",
                        segments.join("/"),
                        status.as_u16()
                    ),
                ));
            }
            return Ok(parsed);
        }
    }
}

/// Error from the sync/auth commands. `auth_required` tells the UI that signing in again can fix it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncError {
    #[serde(skip)]
    status: Option<StatusCode>,
    pub auth_required: bool,
    pub cancelled: bool,
    pub message: String,
}

impl SyncError {
    fn auth(message: &str) -> Self {
        Self {
            status: None,
            auth_required: true,
            cancelled: false,
            message: message.to_string(),
        }
    }

    fn status(status: StatusCode, message: &str) -> Self {
        Self {
            status: Some(status),
            auth_required: false,
            cancelled: false,
            message: message.to_string(),
        }
    }

    fn cancelled(message: &str) -> Self {
        Self {
            status: None,
            auth_required: false,
            cancelled: true,
            message: message.to_string(),
        }
    }
}

impl From<String> for SyncError {
    fn from(message: String) -> Self {
        Self {
            status: None,
            auth_required: false,
            cancelled: false,
            message,
        }
    }
}

fn not_signed_in() -> SyncError {
    SyncError::auth(
        "Google アカウントに未ログインです。「再認証」（未接続時は「Googleにログイン」）から認証してください。",
    )
}

fn parse_retry_after_ms(header: Option<&reqwest::header::HeaderValue>) -> Option<u64> {
    let secs: u64 = header?.to_str().ok()?.trim().parse().ok()?;
    Some(secs.clamp(1, 32) * 1000)
}

fn transient_backoff_ms(attempt: u32) -> u64 {
    match attempt {
        1 => 350,
        _ => 850,
    }
}

fn event_dt_to_json(dt: &CalendarEventDateTime, for_patch: bool) -> Result<Value, String> {
    let mut map = Map::new();
    if let Some(ref date_time) = dt.date_time {
        if !date_time.trim().is_empty() {
            map.insert("dateTime".to_string(), Value::String(date_time.clone()));
            if let Some(ref tz) = dt.time_zone {
                if !tz.trim().is_empty() {
                    map.insert("timeZone".to_string(), Value::String(tz.clone()));
                }
            }
            if for_patch {
                map.insert("date".to_string(), Value::Null);
            }
            return Ok(Value::Object(map));
        }
    }
    if let Some(ref date) = dt.date {
        if !date.trim().is_empty() {
            map.insert("date".to_string(), Value::String(date.clone()));
            if for_patch {
                map.insert("dateTime".to_string(), Value::Null);
                map.insert("timeZone".to_string(), Value::Null);
            }
            return Ok(Value::Object(map));
        }
    }
    Err("予定の開始・終了日時が不正です。".to_string())
}

struct OAuthExchangeError {
    oauth_error: Option<String>,
    message: String,
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn random_base64_url(byte_len: usize) -> Result<String, String> {
    let mut buf = vec![0u8; byte_len];
    getrandom::fill(&mut buf).map_err(|_| "安全な乱数を生成できませんでした。".to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(buf))
}

fn pkce_challenge(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

fn generate_pkce() -> Result<(String, String), String> {
    let verifier = random_base64_url(32)?;
    let challenge = pkce_challenge(&verifier);
    Ok((verifier, challenge))
}

fn mask_client_id(id: &str) -> String {
    let count = id.chars().count();
    let keep = if count <= 16 { count / 2 } else { 16 };
    let prefix: String = id.chars().take(keep).collect();
    format!("{prefix}...")
}

fn parse_client_secret_json(raw: &str) -> Result<ClientConfig, String> {
    let root: Value = serde_json::from_str(raw)
        .map_err(|e| format!("client_secret.json を JSON として読み取れません: {e}"))?;
    let section = root
        .get("installed")
        .or_else(|| root.get("web"))
        .and_then(Value::as_object)
        .ok_or_else(|| {
            "client_secret.json の形式が不正です。Google Cloud Console で「デスクトップ アプリ」用の OAuth クライアント JSON をダウンロードしてください。"
                .to_string()
        })?;
    let client_id = section
        .get("client_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "client_secret.json に client_id が含まれていません。".to_string())?
        .to_string();
    let client_secret = section
        .get("client_secret")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let auth_uri = section
        .get("auth_uri")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_AUTH_URI)
        .to_string();
    let token_uri = section
        .get("token_uri")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_TOKEN_URI)
        .to_string();
    Ok(ClientConfig {
        client_id,
        client_secret,
        auth_uri,
        token_uri,
    })
}

fn build_api_url(base: &str, segments: &[&str], query: &[(&str, String)]) -> Result<Url, String> {
    let trimmed = base.trim_end_matches('/');
    let mut url =
        Url::parse(trimmed).map_err(|e| format!("Google Calendar API URL が不正です: {e}"))?;
    {
        let mut path_segs = url
            .path_segments_mut()
            .map_err(|_| "Google Calendar API URL のパスを構築できません。".to_string())?;
        for seg in segments {
            path_segs.push(seg);
        }
    }
    if !query.is_empty() {
        let mut pairs = url.query_pairs_mut();
        for (k, v) in query {
            pairs.append_pair(k, v);
        }
    }
    Ok(url)
}

fn write_atomic(dest: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = dest
        .parent()
        .ok_or_else(|| "保存先フォルダーを特定できません。".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("保存フォルダーを作成できません: {e}"))?;
    let mut tmp = NamedTempFile::new_in(parent)
        .map_err(|e| format!("一時ファイルを作成できません: {e}"))?;
    tmp.write_all(bytes)
        .and_then(|()| tmp.flush())
        .map_err(|e| format!("ファイルへ書き込めません: {e}"))?;
    tmp.persist(dest)
        .map_err(|e| format!("ファイルを保存できません: {}", e.error))?;
    Ok(())
}

fn open_external_url(raw_url: &str) -> Result<(), String> {
    let parsed =
        Url::parse(raw_url).map_err(|e| format!("ブラウザーで開く URL が不正です: {e}"))?;
    if parsed.scheme() != "https" {
        return Err("https 以外の URL はブラウザーで開けません。".to_string());
    }
    #[cfg(windows)]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        fn to_wide(s: &str) -> Vec<u16> {
            OsStr::new(s).encode_wide().chain(Some(0)).collect()
        }
        let op = to_wide("open");
        let target = to_wide(parsed.as_str());
        let rc = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                op.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if (rc as isize) <= 32 {
            return Err("ブラウザーを開けませんでした。既定のブラウザー設定を確認してください。".to_string());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let opener = if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        };
        std::process::Command::new(opener)
            .arg(parsed.as_str())
            .spawn()
            .map_err(|e| format!("ブラウザーを開けませんでした: {e}"))?;
        Ok(())
    }
}

fn html_reply(status: HyperStatus, html: &str) -> Response<Full<Bytes>> {
    Response::builder()
        .status(status)
        .header("Content-Type", "text/html; charset=utf-8")
        .header("Cache-Control", "no-store")
        .body(Full::new(Bytes::from(html.to_string())))
        .unwrap()
}

async fn wait_for_oauth_callback(
    listener: TcpListener,
    expected_state: &str,
    auth_url: &str,
    cancel_rx: &mut oneshot::Receiver<()>,
    skip_browser_open: bool,
) -> Result<String, SyncError> {
    if !skip_browser_open {
        let url_for_browser = auth_url.to_string();
        tokio::task::spawn_blocking(move || open_external_url(&url_for_browser))
            .await
            .map_err(|e| format!("ブラウザー起動処理に失敗しました: {e}"))??;
    }

    let (tx, mut rx) = oneshot::channel::<Result<String, String>>();
    let shared_tx = Arc::new(std::sync::Mutex::new(Some(tx)));
    let expected = expected_state.to_string();

    let server_future = async {
        loop {
            tokio::select! {
                biased;
                _ = &mut *cancel_rx => {
                    break Err(SyncError::cancelled("Google 認証をキャンセルしました。"));
                }
                accepted = listener.accept() => {
                    let Ok((stream, _)) = accepted else {
                        break Err("認証コールバックの受付が中断されました。".to_string().into());
                    };
                    let tx_clone = shared_tx.clone();
                    let expected_clone = expected.clone();
                    let service = service_fn(move |req: Request<hyper::body::Incoming>| {
                        let tx_clone = tx_clone.clone();
                        let expected_clone = expected_clone.clone();
                        async move {
                            let path = req.uri().path();
                            if path != "/callback" {
                                return Ok::<_, Infallible>(
                                    Response::builder()
                                        .status(HyperStatus::NO_CONTENT)
                                        .body(Full::new(Bytes::new()))
                                        .unwrap(),
                                );
                            }
                            let parsed = Url::parse(&format!(
                                "http://127.0.0.1{}",
                                req.uri()
                                    .path_and_query()
                                    .map(|pq| pq.as_str())
                                    .unwrap_or("/callback")
                            ));
                            let mut err_param: Option<String> = None;
                            let mut state_param: Option<String> = None;
                            let mut code_param: Option<String> = None;
                            if let Ok(url) = parsed {
                                for (k, v) in url.query_pairs() {
                                    match k.as_ref() {
                                        "error" => err_param = Some(v.into_owned()),
                                        "state" => state_param = Some(v.into_owned()),
                                        "code" => code_param = Some(v.into_owned()),
                                        _ => {}
                                    }
                                }
                            }
                            let (outcome, reply) = if let Some(err_code) = err_param {
                                (
                                    Err(format!("Google 認証が拒否または中断されました ({err_code})。")),
                                    html_reply(
                                        HyperStatus::BAD_REQUEST,
                                        "<!doctype html><html lang=\"ja\"><body style=\"font-family:sans-serif;padding:24px\"><h1>認証がキャンセルされました</h1><p>このタブを閉じて StudyPlan に戻ってください。</p></body></html>",
                                    ),
                                )
                            } else if state_param.as_deref() != Some(expected_clone.as_str())
                                || code_param.as_deref().unwrap_or("").is_empty()
                            {
                                (
                                    Err("OAuth コールバックの state または code が一致しません。再度ログインしてください。".to_string()),
                                    html_reply(
                                        HyperStatus::BAD_REQUEST,
                                        "<!doctype html><html lang=\"ja\"><body style=\"font-family:sans-serif;padding:24px\"><h1>認証の検証に失敗しました</h1><p>StudyPlan に戻って再度お試しください。</p></body></html>",
                                    ),
                                )
                            } else {
                                (
                                    Ok(code_param.unwrap()),
                                    html_reply(
                                        HyperStatus::OK,
                                        "<!doctype html><html lang=\"ja\"><body style=\"font-family:sans-serif;padding:24px\"><h1>Google アカウントの認証が完了しました</h1><p>このタブを閉じて StudyPlan に戻ってください。</p></body></html>",
                                    ),
                                )
                            };
                            if let Ok(mut slot) = tx_clone.lock() {
                                if let Some(sender) = slot.take() {
                                    let _ = sender.send(outcome);
                                }
                            }
                            Ok::<_, Infallible>(reply)
                        }
                    });
                    tokio::spawn(async move {
                        let mut builder = hyper::server::conn::http1::Builder::new();
                        builder.keep_alive(false);
                        let _ = builder.serve_connection(TokioIo::new(stream), service).await;
                    });
                }
                result = &mut rx => {
                    break match result {
                        Ok(Ok(code)) => Ok(code),
                        Ok(Err(msg)) => Err(SyncError::from(msg)),
                        Err(_) => Err(SyncError::from("認証結果を待機できませんでした。".to_string())),
                    };
                }
            }
        }
    };

    match tokio::time::timeout(AUTH_TIMEOUT, server_future).await {
        Ok(res) => res,
        Err(_) => Err(
            "Google 認証がタイムアウトしました（5分）。もう一度ログインしてください。"
                .to_string()
                .into(),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::BodyExt;
    use hyper::body::Incoming;
    use tokio::sync::Mutex as AsyncMutex;

    async fn start_mock_google_server<F, Fut>(handler: F) -> (String, oneshot::Sender<()>)
    where
        F: Fn(Request<Bytes>) -> Fut + Send + Sync + 'static,
        Fut: std::future::Future<Output = Response<Full<Bytes>>> + Send,
    {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let handler = Arc::new(handler);
        let (stop_tx, mut stop_rx) = oneshot::channel::<()>();

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = &mut stop_rx => break,
                    accepted = listener.accept() => {
                        let Ok((stream, _)) = accepted else { break };
                        let handler = handler.clone();
                        let svc = service_fn(move |req: Request<Incoming>| {
                            let handler = handler.clone();
                            async move {
                                let (parts, body) = req.into_parts();
                                let bytes = body.collect().await.map(|c| c.to_bytes()).unwrap_or_default();
                                let full_req = Request::from_parts(parts, bytes);
                                Ok::<_, Infallible>(handler(full_req).await)
                            }
                        });
                        tokio::spawn(async move {
                            let mut builder = hyper::server::conn::http1::Builder::new();
                            builder.keep_alive(false);
                            let _ = builder.serve_connection(TokioIo::new(stream), svc).await;
                        });
                    }
                }
            }
        });
        (format!("http://127.0.0.1:{port}"), stop_tx)
    }

    fn json_resp(status: HyperStatus, v: Value) -> Response<Full<Bytes>> {
        Response::builder()
            .status(status)
            .header("Content-Type", "application/json")
            .body(Full::new(Bytes::from(v.to_string())))
            .unwrap()
    }

    #[tokio::test]
    async fn import_secret_validates_masks_and_falls_back_to_legacy_dir() {
        let dir = tempfile::tempdir().unwrap();
        let legacy_dir = tempfile::tempdir().unwrap();
        let src_dir = tempfile::tempdir().unwrap();

        fs::write(
            legacy_dir.path().join(CLIENT_SECRET_FILE),
            r#"{"installed":{"client_id":"legacy1234567890-xyz.apps.googleusercontent.com","client_secret":"legacy-sec"}}"#,
        )
        .unwrap();

        let service =
            GoogleCalendarService::new(Ok(dir.path().to_path_buf()), Some(legacy_dir.path().to_path_buf()));

        // 旧 google-tasks の client_secret.json を読み取り専用で引き継げる
        let legacy_status = service.status().await.unwrap();
        assert!(legacy_status.has_client_secret);
        assert!(!legacy_status.has_token);
        assert_eq!(
            legacy_status.client_id_hint.as_deref(),
            Some("legacy1234567890...")
        );

        let bad_path = src_dir.path().join("bad.json");
        fs::write(&bad_path, "{ not json").unwrap();
        assert!(service
            .import_secret(bad_path.to_str().unwrap())
            .await
            .is_err());

        let missing_id_path = src_dir.path().join("no_id.json");
        fs::write(&missing_id_path, r#"{"installed":{"client_secret":"sec"}}"#).unwrap();
        assert!(service
            .import_secret(missing_id_path.to_str().unwrap())
            .await
            .is_err());

        let valid_path = src_dir.path().join("client_secret.json");
        fs::write(
            &valid_path,
            r#"{"installed":{"client_id":"1234567890abcdef-xyz.apps.googleusercontent.com","client_secret":"top-secret-value"}}"#,
        )
        .unwrap();
        let status = service
            .import_secret(valid_path.to_str().unwrap())
            .await
            .unwrap();
        assert!(status.has_client_secret);
        let hint = status.client_id_hint.unwrap();
        assert_eq!(hint, "1234567890abcdef...");
        assert!(!hint.contains("apps.googleusercontent.com"));
        // 旧ディレクトリのファイルは変更されない
        assert!(fs::read_to_string(legacy_dir.path().join(CLIENT_SECRET_FILE))
            .unwrap()
            .contains("legacy1234567890"));
    }

    #[tokio::test]
    async fn pkce_s256_matches_rfc_vector_and_sync_state_resets() {
        // RFC 7636 Appendix B test vector
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let expected_challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
        assert_eq!(pkce_challenge(verifier), expected_challenge);

        let dir = tempfile::tempdir().unwrap();
        let service = GoogleCalendarService::new(Ok(dir.path().to_path_buf()), None);
        let mut events = HashMap::new();
        events.insert(
            "2026-12-06|m1|0|s1".to_string(),
            CalendarSyncEventEntry {
                event_id: "ev-1".to_string(),
                date: "2026-12-06".to_string(),
            },
        );
        let state = CalendarSyncState {
            schema_version: Some(CURRENT_SCHEMA_VERSION),
            calendar_id: Some("cal-1".to_string()),
            calendar_summary: Some("StudyPlan".to_string()),
            last_synced_at: Some("2026-12-06T10:00:00Z".to_string()),
            days: Some(3),
            sync_on_close: false,
            events,
        };
        write_atomic(
            &dir.path().join(SYNC_STATE_FILE),
            &serde_json::to_vec(&state).unwrap(),
        )
        .unwrap();

        let status = service.status().await.unwrap();
        assert_eq!(status.tracked_count, 1);
        assert_eq!(status.calendar_id.as_deref(), Some("cal-1"));

        let reset = service.reset_state().await.unwrap();
        assert_eq!(reset.tracked_count, 0);
        assert!(reset.calendar_id.is_none());
    }

    #[tokio::test]
    async fn fetch_snapshot_retries_401_skips_primary_creates_secondary_and_handles_invalid_grant() {
        let dir = tempfile::tempdir().unwrap();
        write_atomic(
            &dir.path().join(CLIENT_SECRET_FILE),
            br#"{"installed":{"client_id":"cid-1","client_secret":"csec-1"}}"#,
        )
        .unwrap();
        let initial_token = StoredToken {
            access_token: "stale-access".to_string(),
            refresh_token: Some("rt-valid".to_string()),
            expires_at: now_millis() + 600_000,
            scope: DEFAULT_SCOPE.to_string(),
            token_type: "Bearer".to_string(),
            obtained_at_ms: now_millis(),
        };
        write_atomic(
            &dir.path().join(TOKEN_FILE),
            &serde_json::to_vec(&initial_token).unwrap(),
        )
        .unwrap();

        let created_cal_body = Arc::new(AsyncMutex::new(Option::<Value>::None));
        let created_ref = created_cal_body.clone();
        let (base, stop_tx) = start_mock_google_server(move |req| {
            let created_ref = created_ref.clone();
            async move {
                let method = req.method().as_str().to_string();
                let path = req.uri().path().to_string();
                let auth = req
                    .headers()
                    .get("authorization")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("")
                    .to_string();
                if path == "/token" {
                    let body = String::from_utf8_lossy(req.body()).to_string();
                    if body.contains("refresh_token=rt-expired") {
                        return json_resp(
                            HyperStatus::BAD_REQUEST,
                            json!({"error":"invalid_grant","error_description":"Token has been expired or revoked."}),
                        );
                    }
                    return json_resp(
                        HyperStatus::OK,
                        json!({"access_token":"fresh-access","expires_in":3600,"token_type":"Bearer"}),
                    );
                }
                if method == "GET" && path == "/calendar/v3/users/me/calendarList" {
                    if auth != "Bearer fresh-access" {
                        return json_resp(
                            HyperStatus::UNAUTHORIZED,
                            json!({"error":{"code":401,"message":"Invalid Credentials"}}),
                        );
                    }
                    // 同名でも primary: true なメインカレンダーは候補から除外する
                    return json_resp(
                        HyperStatus::OK,
                        json!({
                            "items": [
                                {
                                    "id": "primary",
                                    "summary": "StudyPlan",
                                    "primary": true,
                                    "accessRole": "owner"
                                },
                                {
                                    "id": "readonly-sub",
                                    "summary": "StudyPlan",
                                    "primary": false,
                                    "accessRole": "reader"
                                }
                            ]
                        }),
                    );
                }
                if method == "POST" && path == "/calendar/v3/calendars" {
                    let val: Value = serde_json::from_slice(req.body()).unwrap_or(Value::Null);
                    *created_ref.lock().await = Some(val);
                    return json_resp(
                        HyperStatus::OK,
                        json!({"id":"secondary-sp-id","summary":"StudyPlan"}),
                    );
                }
                if method == "GET" && path == "/calendar/v3/calendars/secondary-sp-id/events" {
                    return json_resp(
                        HyperStatus::OK,
                        json!({
                            "items": [
                                {
                                    "id": "ev-1",
                                    "status": "confirmed",
                                    "summary": "民法問題集 10問",
                                    "description": "[studyplan:v2 key=2026-12-09|m1|0|s1]",
                                    "start": { "dateTime": "2026-12-09T09:00:00+09:00" },
                                    "end": { "dateTime": "2026-12-09T09:50:00+09:00" },
                                    "extendedProperties": {
                                        "private": {
                                            "studyplanKey": "2026-12-09|m1|0|s1"
                                        }
                                    }
                                }
                            ]
                        }),
                    );
                }
                json_resp(HyperStatus::NOT_FOUND, json!({}))
            }
        })
        .await;

        let service = GoogleCalendarService::with_endpoints(
            dir.path().to_path_buf(),
            format!("{base}/calendar/v3"),
            format!("{base}/token"),
        );

        let snap = service
            .fetch_snapshot("StudyPlan", "Asia/Tokyo", true, "2026-12-08T00:00:00Z")
            .await
            .unwrap();
        assert_eq!(snap.calendar_id.as_deref(), Some("secondary-sp-id"));
        assert_eq!(snap.calendar_summary.as_deref(), Some("StudyPlan"));
        assert_eq!(snap.events.len(), 1);
        assert_eq!(snap.events[0].id, "ev-1");
        assert_eq!(
            snap.events[0].studyplan_key.as_deref(),
            Some("2026-12-09|m1|0|s1")
        );
        let created_payload = created_cal_body.lock().await.clone().unwrap();
        assert_eq!(created_payload["summary"], "StudyPlan");
        assert_eq!(created_payload["timeZone"], "Asia/Tokyo");

        // refresh_token 失効時の 7 日間失効案内
        let bad_token = StoredToken {
            access_token: "".to_string(),
            refresh_token: Some("rt-expired".to_string()),
            expires_at: 0,
            scope: DEFAULT_SCOPE.to_string(),
            token_type: "Bearer".to_string(),
            obtained_at_ms: 0,
        };
        write_atomic(
            &dir.path().join(TOKEN_FILE),
            &serde_json::to_vec(&bad_token).unwrap(),
        )
        .unwrap();
        let err = service
            .fetch_snapshot("StudyPlan", "Asia/Tokyo", true, "2026-12-08T00:00:00Z")
            .await
            .unwrap_err();
        assert!(err.message.contains("7 日間"), "actual error: {}", err.message);
        // 失効は再ログインで直るため、終了時の同期エラーから再認証を出せるよう種別を付ける。
        assert!(err.auth_required);
        let _ = stop_tx.send(());
    }

    /// A rate-limited write keeps backing off (past the 3 transient attempts) instead of failing.
    #[tokio::test]
    async fn apply_mutations_retries_rate_limited_requests() {
        let dir = tempfile::tempdir().unwrap();
        write_atomic(
            &dir.path().join(CLIENT_SECRET_FILE),
            br#"{"installed":{"client_id":"cid-1","client_secret":"csec-1"}}"#,
        )
        .unwrap();
        let token = StoredToken {
            access_token: "ok-access".to_string(),
            refresh_token: Some("rt-ok".to_string()),
            expires_at: now_millis() + 600_000,
            scope: DEFAULT_SCOPE.to_string(),
            token_type: "Bearer".to_string(),
            obtained_at_ms: now_millis(),
        };
        write_atomic(&dir.path().join(TOKEN_FILE), &serde_json::to_vec(&token).unwrap()).unwrap();

        let attempts = Arc::new(AsyncMutex::new(0u32));
        let attempts_ref = attempts.clone();
        let (base, stop_tx) = start_mock_google_server(move |_req| {
            let attempts_ref = attempts_ref.clone();
            async move {
                let mut count = attempts_ref.lock().await;
                *count += 1;
                if *count <= 3 {
                    return json_resp(
                        HyperStatus::FORBIDDEN,
                        json!({"error":{"code":403,"message":"Rate Limit Exceeded","errors":[{"reason":"rateLimitExceeded"}]}}),
                    );
                }
                json_resp(HyperStatus::OK, json!({"id":"patched"}))
            }
        })
        .await;
        let service = GoogleCalendarService::with_endpoints(
            dir.path().to_path_buf(),
            format!("{base}/calendar/v3"),
            format!("{base}/token"),
        );
        let state = CalendarSyncState {
            schema_version: Some(CURRENT_SCHEMA_VERSION),
            calendar_id: Some("cal-1".to_string()),
            calendar_summary: Some("StudyPlan".to_string()),
            last_synced_at: None,
            days: Some(3),
            sync_on_close: false,
            events: HashMap::new(),
        };
        let time = |t: &str| CalendarEventDateTime {
            date_time: Some(format!("2026-12-09T{t}:00+09:00")),
            date: None,
            time_zone: Some("Asia/Tokyo".to_string()),
        };
        let ops = vec![CalendarEventMutation::Patch {
            event_id: "ev-1".to_string(),
            key: "2026-12-09|m1|0|s1".to_string(),
            summary: "民法 5問".to_string(),
            description: "[studyplan:v2 key=2026-12-09|m1|0|s1]".to_string(),
            start: time("10:00"),
            end: time("10:50"),
        }];

        service.apply_mutations("cal-1", ops, state).await.unwrap();
        assert_eq!(*attempts.lock().await, 4);
        let _ = stop_tx.send(());
    }

    /// Writes are spaced out so a large sync does not burst into Google's rate limit.
    #[tokio::test]
    async fn apply_mutations_spaces_out_writes() {
        let dir = tempfile::tempdir().unwrap();
        write_atomic(
            &dir.path().join(CLIENT_SECRET_FILE),
            br#"{"installed":{"client_id":"cid-1","client_secret":"csec-1"}}"#,
        )
        .unwrap();
        let token = StoredToken {
            access_token: "ok-access".to_string(),
            refresh_token: Some("rt-ok".to_string()),
            expires_at: now_millis() + 600_000,
            scope: DEFAULT_SCOPE.to_string(),
            token_type: "Bearer".to_string(),
            obtained_at_ms: now_millis(),
        };
        write_atomic(&dir.path().join(TOKEN_FILE), &serde_json::to_vec(&token).unwrap()).unwrap();

        let (base, stop_tx) = start_mock_google_server(|_req| async {
            json_resp(HyperStatus::OK, json!({"id":"patched"}))
        })
        .await;
        let service = GoogleCalendarService::with_endpoints(
            dir.path().to_path_buf(),
            format!("{base}/calendar/v3"),
            format!("{base}/token"),
        );
        let state = CalendarSyncState {
            schema_version: Some(CURRENT_SCHEMA_VERSION),
            calendar_id: Some("cal-1".to_string()),
            calendar_summary: Some("StudyPlan".to_string()),
            last_synced_at: None,
            days: Some(3),
            sync_on_close: false,
            events: HashMap::new(),
        };
        let time = |t: &str| CalendarEventDateTime {
            date_time: Some(format!("2026-12-09T{t}:00+09:00")),
            date: None,
            time_zone: Some("Asia/Tokyo".to_string()),
        };
        let ops = (1..=4)
            .map(|i| CalendarEventMutation::Patch {
                event_id: format!("ev-{i}"),
                key: format!("2026-12-09|m1|0|s{i}"),
                summary: "民法 5問".to_string(),
                description: format!("[studyplan:v2 key=2026-12-09|m1|0|s{i}]"),
                start: time("10:00"),
                end: time("10:50"),
            })
            .collect();

        let started = std::time::Instant::now();
        service.apply_mutations("cal-1", ops, state).await.unwrap();
        assert!(started.elapsed() >= WRITE_INTERVAL * 3);
        let _ = stop_tx.send(());
    }

    #[tokio::test]
    async fn apply_mutations_patches_null_fields_ignores_410_and_persists_state() {
        let dir = tempfile::tempdir().unwrap();
        write_atomic(
            &dir.path().join(CLIENT_SECRET_FILE),
            br#"{"installed":{"client_id":"cid-1","client_secret":"csec-1"}}"#,
        )
        .unwrap();
        let valid_token = StoredToken {
            access_token: "ok-access".to_string(),
            refresh_token: Some("rt-ok".to_string()),
            expires_at: now_millis() + 600_000,
            scope: DEFAULT_SCOPE.to_string(),
            token_type: "Bearer".to_string(),
            obtained_at_ms: now_millis(),
        };
        write_atomic(
            &dir.path().join(TOKEN_FILE),
            &serde_json::to_vec(&valid_token).unwrap(),
        )
        .unwrap();

        let captured = Arc::new(AsyncMutex::new(Vec::<(String, String, Value)>::new()));
        let captured_ref = captured.clone();
        let (base, stop_tx) = start_mock_google_server(move |req| {
            let captured_ref = captured_ref.clone();
            async move {
                let method = req.method().as_str().to_string();
                let path = req.uri().path().to_string();
                let body_val: Value =
                    serde_json::from_slice(req.body()).unwrap_or(Value::Null);
                captured_ref
                    .lock()
                    .await
                    .push((method.clone(), path.clone(), body_val));
                if method == "POST" && path == "/calendar/v3/calendars/cal-1/events" {
                    return json_resp(
                        HyperStatus::OK,
                        json!({"id":"remote-ev-created"}),
                    );
                }
                if method == "PATCH" && path.starts_with("/calendar/v3/calendars/cal-1/events/") {
                    return json_resp(HyperStatus::OK, json!({"id":"patched"}));
                }
                if method == "DELETE" && path == "/calendar/v3/calendars/cal-1/events/ev-gone" {
                    return json_resp(
                        HyperStatus::GONE,
                        json!({"error":{"code":410,"message":"Resource has been deleted"}}),
                    );
                }
                json_resp(HyperStatus::NOT_FOUND, json!({}))
            }
        })
        .await;

        let service = GoogleCalendarService::with_endpoints(
            dir.path().to_path_buf(),
            format!("{base}/calendar/v3"),
            format!("{base}/token"),
        );

        let mut events = HashMap::new();
        events.insert(
            "2026-12-09|m2|0|s1".to_string(),
            CalendarSyncEventEntry {
                event_id: "pending".to_string(),
                date: "2026-12-09".to_string(),
            },
        );
        let next_state = CalendarSyncState {
            schema_version: Some(CURRENT_SCHEMA_VERSION),
            calendar_id: Some("cal-1".to_string()),
            calendar_summary: Some("StudyPlan".to_string()),
            last_synced_at: Some("2026-12-09T09:00:00Z".to_string()),
            days: Some(3),
            sync_on_close: false,
            events,
        };

        let ops = vec![
            CalendarEventMutation::Insert {
                key: "2026-12-09|m2|0|s1".to_string(),
                summary: "民訴 3問".to_string(),
                description: "[studyplan:v2 key=2026-12-09|m2|0|s1]".to_string(),
                start: CalendarEventDateTime {
                    date_time: Some("2026-12-09T09:00:00+09:00".to_string()),
                    date: None,
                    time_zone: Some("Asia/Tokyo".to_string()),
                },
                end: CalendarEventDateTime {
                    date_time: Some("2026-12-09T09:45:00+09:00".to_string()),
                    date: None,
                    time_zone: Some("Asia/Tokyo".to_string()),
                },
            },
            CalendarEventMutation::Patch {
                event_id: "ev-to-timed".to_string(),
                key: "2026-12-09|m1|0|s1".to_string(),
                summary: "民法 5問".to_string(),
                description: "[studyplan:v2 key=2026-12-09|m1|0|s1]".to_string(),
                start: CalendarEventDateTime {
                    date_time: Some("2026-12-09T10:00:00+09:00".to_string()),
                    date: None,
                    time_zone: Some("Asia/Tokyo".to_string()),
                },
                end: CalendarEventDateTime {
                    date_time: Some("2026-12-09T10:50:00+09:00".to_string()),
                    date: None,
                    time_zone: Some("Asia/Tokyo".to_string()),
                },
            },
            CalendarEventMutation::Patch {
                event_id: "ev-to-allday".to_string(),
                key: "2026-12-09|m3|0|s1".to_string(),
                summary: "憲法 2問".to_string(),
                description: "[studyplan:v2 key=2026-12-09|m3|0|s1]".to_string(),
                start: CalendarEventDateTime {
                    date_time: None,
                    date: Some("2026-12-09".to_string()),
                    time_zone: None,
                },
                end: CalendarEventDateTime {
                    date_time: None,
                    date: Some("2026-12-10".to_string()),
                    time_zone: None,
                },
            },
            CalendarEventMutation::Delete {
                event_id: "ev-gone".to_string(),
            },
        ];

        let res = service
            .apply_mutations("cal-1", ops, next_state)
            .await
            .unwrap();
        assert_eq!(
            res.created_ids.get("2026-12-09|m2|0|s1").map(String::as_str),
            Some("remote-ev-created")
        );

        let log = captured.lock().await;
        assert_eq!(log.len(), 4);
        // Writes run concurrently, so each request is found by method and path instead of arrival order.
        let body_of = |method: &str, suffix: &str| {
            &log
                .iter()
                .find(|(m, p, _)| m == method && p.ends_with(suffix))
                .unwrap_or_else(|| panic!("{method} {suffix} が送信されていません"))
                .2
        };
        assert_eq!(
            body_of("POST", "/events")["extendedProperties"]["private"]["studyplanKey"],
            "2026-12-09|m2|0|s1"
        );
        // PATCH で時刻ありへ切り替える際は date: null を明示送信
        let to_timed = body_of("PATCH", "/ev-to-timed");
        assert!(to_timed["start"].as_object().unwrap().contains_key("date"));
        assert!(to_timed["start"]["date"].is_null());
        assert!(to_timed["end"]["date"].is_null());
        // PATCH で終日へ切り替える際は dateTime: null, timeZone: null を明示送信
        let to_allday = body_of("PATCH", "/ev-to-allday");
        assert!(to_allday["start"]["dateTime"].is_null());
        assert!(to_allday["start"]["timeZone"].is_null());
        assert!(to_allday["end"]["dateTime"].is_null());
        assert!(to_allday["end"]["timeZone"].is_null());
        body_of("DELETE", "/ev-gone");

        let saved: CalendarSyncState = serde_json::from_str(
            &fs::read_to_string(dir.path().join(SYNC_STATE_FILE)).unwrap(),
        )
        .unwrap();
        assert_eq!(
            saved.events.get("2026-12-09|m2|0|s1").unwrap().event_id,
            "remote-ev-created"
        );
        let _ = stop_tx.send(());
    }

    #[tokio::test]
    async fn update_settings_and_403_errors_preserve_events_and_guide_user() {
        let dir = tempfile::tempdir().unwrap();
        write_atomic(
            &dir.path().join(CLIENT_SECRET_FILE),
            br#"{"installed":{"client_id":"cid-1","client_secret":"csec-1"}}"#,
        )
        .unwrap();
        let valid_token = StoredToken {
            access_token: "ok-access".to_string(),
            refresh_token: Some("rt-ok".to_string()),
            expires_at: now_millis() + 600_000,
            scope: DEFAULT_SCOPE.to_string(),
            token_type: "Bearer".to_string(),
            obtained_at_ms: now_millis(),
        };
        write_atomic(
            &dir.path().join(TOKEN_FILE),
            &serde_json::to_vec(&valid_token).unwrap(),
        )
        .unwrap();

        let mode = Arc::new(AsyncMutex::new("disabled"));
        let mode_ref = mode.clone();
        let (base, stop_tx) = start_mock_google_server(move |_req| {
            let mode_ref = mode_ref.clone();
            async move {
                let current = *mode_ref.lock().await;
                if current == "disabled" {
                    return json_resp(
                        HyperStatus::FORBIDDEN,
                        json!({
                            "error": {
                                "code": 403,
                                "message": "Google Calendar API has not been used in project 123 before or it is disabled.",
                                "errors": [{"reason": "accessNotConfigured"}]
                            }
                        }),
                    );
                }
                json_resp(
                    HyperStatus::FORBIDDEN,
                    json!({
                        "error": {
                            "code": 403,
                            "message": "Request had insufficient authentication scopes.",
                            "errors": [{"reason": "insufficientPermissions"}]
                        }
                    }),
                )
            }
        })
        .await;

        let service = GoogleCalendarService::with_endpoints(
            dir.path().to_path_buf(),
            format!("{base}/calendar/v3"),
            format!("{base}/token"),
        );

        let mut events = HashMap::new();
        events.insert(
            "2026-12-09|m1|0|s1".to_string(),
            CalendarSyncEventEntry {
                event_id: "existing-ev-id".to_string(),
                date: "2026-12-09".to_string(),
            },
        );
        let initial = CalendarSyncState {
            schema_version: Some(CURRENT_SCHEMA_VERSION),
            calendar_id: Some("cal-existing".to_string()),
            calendar_summary: Some("StudyPlan".to_string()),
            last_synced_at: Some("2026-12-09T09:00:00Z".to_string()),
            days: Some(3),
            sync_on_close: false,
            events,
        };
        write_atomic(
            &dir.path().join(SYNC_STATE_FILE),
            &serde_json::to_vec(&initial).unwrap(),
        )
        .unwrap();

        assert!(service.update_settings(true, 0, "StudyPlan").await.is_err());

        let updated = service
            .update_settings(true, 14, " StudyPlan Custom ")
            .await
            .unwrap();
        assert!(updated.sync_on_close);
        assert_eq!(updated.days, Some(14));
        assert_eq!(updated.calendar_id.as_deref(), Some("cal-existing"));
        assert_eq!(
            updated.calendar_summary.as_deref(),
            Some("StudyPlan Custom")
        );
        assert_eq!(
            updated.last_synced_at.as_deref(),
            Some("2026-12-09T09:00:00Z")
        );
        assert_eq!(updated.tracked_count, 1);

        let err_disabled = service
            .fetch_snapshot("StudyPlan", "Asia/Tokyo", true, "2026-12-08T00:00:00Z")
            .await
            .unwrap_err();
        assert!(
            err_disabled.message.contains("有効になっていません"),
            "actual: {}",
            err_disabled.message
        );
        // API の無効化は再ログインでは直らないので、再認証の対象にしない。
        assert!(!err_disabled.auth_required);

        *mode.lock().await = "scope";
        let err_scope = service
            .fetch_snapshot("StudyPlan", "Asia/Tokyo", true, "2026-12-08T00:00:00Z")
            .await
            .unwrap_err();
        assert!(
            err_scope.message.contains("再認証"),
            "actual: {}",
            err_scope.message
        );
        assert!(err_scope.auth_required);

        let _ = stop_tx.send(());
    }

    #[tokio::test]
    async fn apply_mutations_retries_503_transient_errors() {
        let dir = tempfile::tempdir().unwrap();
        write_atomic(
            &dir.path().join(CLIENT_SECRET_FILE),
            br#"{"installed":{"client_id":"cid-1","client_secret":"csec-1"}}"#,
        )
        .unwrap();
        let token = StoredToken {
            access_token: "ok-access".to_string(),
            refresh_token: Some("rt-ok".to_string()),
            expires_at: now_millis() + 600_000,
            scope: DEFAULT_SCOPE.to_string(),
            token_type: "Bearer".to_string(),
            obtained_at_ms: now_millis(),
        };
        write_atomic(&dir.path().join(TOKEN_FILE), &serde_json::to_vec(&token).unwrap()).unwrap();

        let attempts = Arc::new(AsyncMutex::new(0u32));
        let attempts_ref = attempts.clone();
        let (base, stop_tx) = start_mock_google_server(move |_req| {
            let attempts_ref = attempts_ref.clone();
            async move {
                let mut count = attempts_ref.lock().await;
                *count += 1;
                if *count == 1 {
                    return Response::builder()
                        .status(HyperStatus::SERVICE_UNAVAILABLE)
                        .header("Content-Type", "application/json")
                        .header("Retry-After", "1")
                        .body(Full::new(Bytes::from(
                            json!({"error":{"code":503,"message":"Backend Error"}}).to_string(),
                        )))
                        .unwrap();
                }
                json_resp(HyperStatus::OK, json!({"id":"patched"}))
            }
        })
        .await;
        let service = GoogleCalendarService::with_endpoints(
            dir.path().to_path_buf(),
            format!("{base}/calendar/v3"),
            format!("{base}/token"),
        );
        let state = CalendarSyncState {
            schema_version: Some(CURRENT_SCHEMA_VERSION),
            calendar_id: Some("cal-1".to_string()),
            calendar_summary: Some("StudyPlan".to_string()),
            last_synced_at: None,
            days: Some(3),
            sync_on_close: false,
            events: HashMap::new(),
        };
        let ops = vec![CalendarEventMutation::Patch {
            event_id: "ev-1".to_string(),
            key: "2026-12-09|m1|0|s1".to_string(),
            summary: "民法 5問".to_string(),
            description: "[studyplan:v2 key=2026-12-09|m1|0|s1]".to_string(),
            start: CalendarEventDateTime {
                date_time: Some("2026-12-09T10:00:00+09:00".to_string()),
                date: None,
                time_zone: Some("Asia/Tokyo".to_string()),
            },
            end: CalendarEventDateTime {
                date_time: Some("2026-12-09T10:50:00+09:00".to_string()),
                date: None,
                time_zone: Some("Asia/Tokyo".to_string()),
            },
        }];

        service.apply_mutations("cal-1", ops, state).await.unwrap();
        assert_eq!(*attempts.lock().await, 2);
        let _ = stop_tx.send(());
    }

    #[tokio::test]
    async fn apply_mutations_empty_operations_makes_no_http_calls() {
        let dir = tempfile::tempdir().unwrap();
        let hits = Arc::new(AsyncMutex::new(0u32));
        let hits_ref = hits.clone();
        let (base, stop_tx) = start_mock_google_server(move |_req| {
            let hits_ref = hits_ref.clone();
            async move {
                *hits_ref.lock().await += 1;
                json_resp(HyperStatus::INTERNAL_SERVER_ERROR, json!({}))
            }
        })
        .await;
        let service = GoogleCalendarService::with_endpoints(
            dir.path().to_path_buf(),
            format!("{base}/calendar/v3"),
            format!("{base}/token"),
        );
        let state = CalendarSyncState {
            schema_version: Some(CURRENT_SCHEMA_VERSION),
            calendar_id: Some("cal-1".to_string()),
            calendar_summary: Some("StudyPlan".to_string()),
            last_synced_at: Some("2026-12-13T12:00:00Z".to_string()),
            days: Some(3),
            sync_on_close: true,
            events: HashMap::new(),
        };

        let result = service
            .apply_mutations("cal-1", Vec::new(), state)
            .await
            .unwrap();
        assert!(result.created_ids.is_empty());
        assert_eq!(*hits.lock().await, 0);
        let _ = stop_tx.send(());
    }

    #[tokio::test]
    async fn fetch_snapshot_fast_path_skips_calendar_list_and_falls_back_on_404() {
        let dir = tempfile::tempdir().unwrap();
        write_atomic(
            &dir.path().join(CLIENT_SECRET_FILE),
            br#"{"installed":{"client_id":"cid-1","client_secret":"csec-1"}}"#,
        )
        .unwrap();
        let token = StoredToken {
            access_token: "ok-access".to_string(),
            refresh_token: Some("rt-ok".to_string()),
            expires_at: now_millis() + 600_000,
            scope: DEFAULT_SCOPE.to_string(),
            token_type: "Bearer".to_string(),
            obtained_at_ms: now_millis(),
        };
        write_atomic(&dir.path().join(TOKEN_FILE), &serde_json::to_vec(&token).unwrap()).unwrap();

        let initial = CalendarSyncState {
            schema_version: Some(CURRENT_SCHEMA_VERSION),
            calendar_id: Some("cal-cached".to_string()),
            calendar_summary: Some("StudyPlan".to_string()),
            last_synced_at: None,
            days: Some(3),
            sync_on_close: false,
            events: HashMap::new(),
        };
        write_atomic(
            &dir.path().join(SYNC_STATE_FILE),
            &serde_json::to_vec(&initial).unwrap(),
        )
        .unwrap();

        let paths = Arc::new(AsyncMutex::new(Vec::<String>::new()));
        let missing_cached = Arc::new(AsyncMutex::new(false));
        let paths_ref = paths.clone();
        let missing_ref = missing_cached.clone();
        let (base, stop_tx) = start_mock_google_server(move |req| {
            let paths_ref = paths_ref.clone();
            let missing_ref = missing_ref.clone();
            async move {
                let path = req.uri().path().to_string();
                paths_ref.lock().await.push(path.clone());
                if path == "/calendar/v3/calendars/cal-cached/events" {
                    if *missing_ref.lock().await {
                        return json_resp(
                            HyperStatus::NOT_FOUND,
                            json!({"error":{"code":404,"message":"Not Found"}}),
                        );
                    }
                    return json_resp(
                        HyperStatus::OK,
                        json!({
                            "items": [{
                                "id": "ev-cached",
                                "status": "confirmed",
                                "summary": "民法 2問",
                                "start": { "dateTime": "2026-12-09T10:00:00+09:00" },
                                "end": { "dateTime": "2026-12-09T10:50:00+09:00" }
                            }]
                        }),
                    );
                }
                if path == "/calendar/v3/users/me/calendarList" {
                    return json_resp(
                        HyperStatus::OK,
                        json!({
                            "items": [{
                                "id": "cal-rebuilt",
                                "summary": "StudyPlan",
                                "primary": false,
                                "accessRole": "owner"
                            }]
                        }),
                    );
                }
                if path == "/calendar/v3/calendars/cal-rebuilt/events" {
                    return json_resp(HyperStatus::OK, json!({ "items": [] }));
                }
                json_resp(HyperStatus::NOT_FOUND, json!({}))
            }
        })
        .await;

        let service = GoogleCalendarService::with_endpoints(
            dir.path().to_path_buf(),
            format!("{base}/calendar/v3"),
            format!("{base}/token"),
        );

        let fast = service
            .fetch_snapshot("StudyPlan", "Asia/Tokyo", true, "2026-12-08T00:00:00Z")
            .await
            .unwrap();
        assert_eq!(fast.calendar_id.as_deref(), Some("cal-cached"));
        assert_eq!(fast.events.len(), 1);
        assert_eq!(
            paths.lock().await.as_slice(),
            &["/calendar/v3/calendars/cal-cached/events"]
        );

        paths.lock().await.clear();
        *missing_cached.lock().await = true;
        let fallback = service
            .fetch_snapshot("StudyPlan", "Asia/Tokyo", true, "2026-12-08T00:00:00Z")
            .await
            .unwrap();
        assert_eq!(fallback.calendar_id.as_deref(), Some("cal-rebuilt"));
        assert_eq!(
            paths.lock().await.as_slice(),
            &[
                "/calendar/v3/calendars/cal-cached/events",
                "/calendar/v3/users/me/calendarList",
                "/calendar/v3/calendars/cal-rebuilt/events",
            ]
        );

        let _ = stop_tx.send(());
    }

    /// 認証待ち中でも status が即座に応答し、cancel_auth および後続の再認証が前の待受を即座に打ち切る。
    #[tokio::test]
    async fn status_does_not_block_during_auth_and_cancel_auth_aborts_listener() {
        let dir = tempfile::tempdir().unwrap();
        write_atomic(
            &dir.path().join(CLIENT_SECRET_FILE),
            br#"{"installed":{"client_id":"cid-1","client_secret":"csec-1"}}"#,
        )
        .unwrap();

        let mut service = GoogleCalendarService::new(Ok(dir.path().to_path_buf()), None);
        service.skip_browser_open = true;

        let svc_auth = service.clone();
        let auth_task = tokio::spawn(async move { svc_auth.authenticate().await });
        tokio::time::sleep(Duration::from_millis(50)).await;

        let status = tokio::time::timeout(Duration::from_millis(500), service.status())
            .await
            .expect("status() は認証待ち中にブロックしないこと")
            .unwrap();
        assert!(status.has_client_secret);
        assert!(!status.has_token);

        service.cancel_auth();
        let err = tokio::time::timeout(Duration::from_millis(500), auth_task)
            .await
            .expect("cancel_auth() で認証待ちが即座に終了すること")
            .unwrap()
            .unwrap_err();
        assert!(err.cancelled);

        // 2回目の authenticate() を呼ぶと、未完了の1回目を待たずに即座にキャンセルして置き換える
        let svc_first = service.clone();
        let first_task = tokio::spawn(async move { svc_first.authenticate().await });
        tokio::time::sleep(Duration::from_millis(50)).await;

        let svc_second = service.clone();
        let second_task = tokio::spawn(async move { svc_second.authenticate().await });
        let first_err = tokio::time::timeout(Duration::from_millis(500), first_task)
            .await
            .expect("後続の authenticate() が先行の認証待ちを即座に打ち切ること")
            .unwrap()
            .unwrap_err();
        assert!(first_err.cancelled);

        service.cancel_auth();
        let second_err = tokio::time::timeout(Duration::from_millis(500), second_task)
            .await
            .expect("2回目も cancel_auth() で即座に終了すること")
            .unwrap()
            .unwrap_err();
        assert!(second_err.cancelled);
    }

    /// 応答がない同期通信を cancel_sync() で即座に中断でき、ロック解放後に次の同期が成功する。
    #[tokio::test]
    async fn cancel_sync_aborts_inflight_request_and_allows_subsequent_sync() {
        let dir = tempfile::tempdir().unwrap();
        write_atomic(
            &dir.path().join(CLIENT_SECRET_FILE),
            br#"{"installed":{"client_id":"cid-1","client_secret":"csec-1"}}"#,
        )
        .unwrap();
        let token = StoredToken {
            access_token: "ok-access".to_string(),
            refresh_token: Some("rt-ok".to_string()),
            expires_at: now_millis() + 600_000,
            scope: DEFAULT_SCOPE.to_string(),
            token_type: "Bearer".to_string(),
            obtained_at_ms: now_millis(),
        };
        write_atomic(&dir.path().join(TOKEN_FILE), &serde_json::to_vec(&token).unwrap()).unwrap();
        let initial = CalendarSyncState {
            schema_version: Some(CURRENT_SCHEMA_VERSION),
            calendar_id: Some("cal-1".to_string()),
            calendar_summary: Some("StudyPlan".to_string()),
            last_synced_at: None,
            days: Some(3),
            sync_on_close: true,
            events: HashMap::new(),
        };
        write_atomic(
            &dir.path().join(SYNC_STATE_FILE),
            &serde_json::to_vec(&initial).unwrap(),
        )
        .unwrap();

        let stall_first = Arc::new(AsyncMutex::new(true));
        let stall_ref = stall_first.clone();
        let (base, stop_tx) = start_mock_google_server(move |_req| {
            let stall_ref = stall_ref.clone();
            async move {
                let should_stall = {
                    let mut guard = stall_ref.lock().await;
                    let current = *guard;
                    *guard = false;
                    current
                };
                if should_stall {
                    tokio::time::sleep(Duration::from_secs(30)).await;
                }
                json_resp(HyperStatus::OK, json!({ "items": [] }))
            }
        })
        .await;

        let service = GoogleCalendarService::with_endpoints(
            dir.path().to_path_buf(),
            format!("{base}/calendar/v3"),
            format!("{base}/token"),
        );

        let svc_sync = service.clone();
        let sync_task = tokio::spawn(async move {
            svc_sync
                .fetch_snapshot("StudyPlan", "Asia/Tokyo", true, "2026-12-08T00:00:00Z")
                .await
        });
        tokio::time::sleep(Duration::from_millis(80)).await;

        service.cancel_sync();
        let err = tokio::time::timeout(Duration::from_millis(500), sync_task)
            .await
            .expect("cancel_sync() で滞留中の同期が即座に中断すること")
            .unwrap()
            .unwrap_err();
        assert!(err.cancelled);

        let next = tokio::time::timeout(
            Duration::from_secs(2),
            service.fetch_snapshot("StudyPlan", "Asia/Tokyo", true, "2026-12-08T00:00:00Z"),
        )
        .await
        .expect("中断後の再同期がロックに詰まらず完了すること")
        .unwrap();
        assert_eq!(next.calendar_id.as_deref(), Some("cal-1"));
        let _ = stop_tx.send(());
    }

    /// apply_mutations は最初のエラーで残りのキュー投入を打ち切り、大量の未送信リクエストを流し続けない。
    #[tokio::test]
    async fn apply_mutations_short_circuits_on_first_error() {
        let dir = tempfile::tempdir().unwrap();
        write_atomic(
            &dir.path().join(CLIENT_SECRET_FILE),
            br#"{"installed":{"client_id":"cid-1","client_secret":"csec-1"}}"#,
        )
        .unwrap();
        let token = StoredToken {
            access_token: "ok-access".to_string(),
            refresh_token: Some("rt-ok".to_string()),
            expires_at: now_millis() + 600_000,
            scope: DEFAULT_SCOPE.to_string(),
            token_type: "Bearer".to_string(),
            obtained_at_ms: now_millis(),
        };
        write_atomic(&dir.path().join(TOKEN_FILE), &serde_json::to_vec(&token).unwrap()).unwrap();

        let hits = Arc::new(AsyncMutex::new(0usize));
        let hits_ref = hits.clone();
        let (base, stop_tx) = start_mock_google_server(move |_req| {
            let hits_ref = hits_ref.clone();
            async move {
                *hits_ref.lock().await += 1;
                json_resp(
                    HyperStatus::BAD_REQUEST,
                    json!({"error":{"code":400,"message":"Invalid Request"}}),
                )
            }
        })
        .await;

        let service = GoogleCalendarService::with_endpoints(
            dir.path().to_path_buf(),
            format!("{base}/calendar/v3"),
            format!("{base}/token"),
        );
        let ops: Vec<CalendarEventMutation> = (1..=15)
            .map(|i| CalendarEventMutation::Insert {
                key: format!("2026-12-09|m1|0|s{i}"),
                summary: format!("民法 {i}問"),
                description: format!("[studyplan:v2 key=2026-12-09|m1|0|s{i}]"),
                start: CalendarEventDateTime {
                    date_time: Some("2026-12-09T10:00:00+09:00".to_string()),
                    date: None,
                    time_zone: Some("Asia/Tokyo".to_string()),
                },
                end: CalendarEventDateTime {
                    date_time: Some("2026-12-09T10:30:00+09:00".to_string()),
                    date: None,
                    time_zone: Some("Asia/Tokyo".to_string()),
                },
            })
            .collect();
        let state = CalendarSyncState {
            schema_version: Some(CURRENT_SCHEMA_VERSION),
            calendar_id: Some("cal-1".to_string()),
            calendar_summary: Some("StudyPlan".to_string()),
            last_synced_at: None,
            days: Some(3),
            sync_on_close: false,
            events: HashMap::new(),
        };

        assert!(service.apply_mutations("cal-1", ops, state).await.is_err());
        let sent = *hits.lock().await;
        assert!(
            sent <= MAX_CONCURRENT_MUTATIONS,
            "初回エラー後も残りの変更を送信し続けています: sent={sent}"
        );
        let _ = stop_tx.send(());
    }
}
