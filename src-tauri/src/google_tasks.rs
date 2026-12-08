use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use http_body_util::Full;
use hyper::{body::Bytes, service::service_fn, Request, Response, StatusCode as HyperStatus};
use hyper_util::rt::TokioIo;
use reqwest::{Client, Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    convert::Infallible,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tempfile::NamedTempFile;
use tokio::{
    net::TcpListener,
    sync::{oneshot, Mutex},
};
use url::{form_urlencoded, Url};

const DEFAULT_SCOPE: &str = "https://www.googleapis.com/auth/tasks";
const DEFAULT_AUTH_URI: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const DEFAULT_TOKEN_URI: &str = "https://oauth2.googleapis.com/token";
const DEFAULT_TASKS_API_BASE: &str = "https://tasks.googleapis.com/tasks/v1";
const CLIENT_SECRET_FILE: &str = "client_secret.json";
const TOKEN_FILE: &str = "token.json";
const SYNC_STATE_FILE: &str = "sync-state.json";
const AUTH_TIMEOUT: Duration = Duration::from_secs(300);
const CURRENT_SCHEMA_VERSION: u32 = 2;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleTasksStatus {
    pub has_client_secret: bool,
    pub has_token: bool,
    pub client_id_hint: Option<String>,
    pub token_expires_at: Option<i64>,
    pub task_list_id: Option<String>,
    pub task_list_title: Option<String>,
    pub last_synced_at: Option<String>,
    pub tracked_count: usize,
    pub days: Option<u32>,
    pub sync_on_close: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncTaskEntry {
    pub task_id: String,
    pub last_seen_task_status: String,
    pub planned_count: i64,
    #[serde(default)]
    pub synced_record_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncState {
    #[serde(default)]
    pub schema_version: Option<u32>,
    #[serde(default)]
    pub task_list_id: Option<String>,
    #[serde(default)]
    pub task_list_title: Option<String>,
    #[serde(default)]
    pub last_synced_at: Option<String>,
    #[serde(default)]
    pub days: Option<u32>,
    #[serde(default)]
    pub sync_on_close: bool,
    #[serde(default)]
    pub tasks: HashMap<String, SyncTaskEntry>,
}

fn default_needs_action() -> String {
    "needsAction".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteTask {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub due: Option<String>,
    #[serde(default = "default_needs_action")]
    pub status: String,
    #[serde(default)]
    pub completed: Option<String>,
    #[serde(default)]
    pub updated: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSnapshot {
    pub task_list_id: Option<String>,
    pub task_list_title: Option<String>,
    pub tasks: Vec<RemoteTask>,
    pub sync_state: SyncState,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TaskMutation {
    #[serde(rename_all = "camelCase")]
    Insert {
        key: String,
        title: String,
        due: String,
        notes: String,
        status: String,
    },
    #[serde(rename_all = "camelCase")]
    Patch {
        task_id: String,
        title: String,
        due: String,
        notes: String,
        status: String,
        #[serde(default)]
        clear_completed: bool,
    },
    #[serde(rename_all = "camelCase")]
    Delete { task_id: String },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyMutationsResult {
    pub created_ids: HashMap<String, String>,
    pub status: GoogleTasksStatus,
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
struct TaskListItem {
    id: String,
    #[serde(default)]
    title: String,
}

#[derive(Debug, Deserialize)]
struct TaskListsResponse {
    #[serde(default)]
    items: Vec<TaskListItem>,
    #[serde(rename = "nextPageToken")]
    next_page_token: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TasksListResponse {
    #[serde(default)]
    items: Vec<RemoteTask>,
    #[serde(rename = "nextPageToken")]
    next_page_token: Option<String>,
}

#[derive(Clone)]
pub struct GoogleTasksService {
    dir: Result<PathBuf, String>,
    http: Client,
    lock: Arc<Mutex<()>>,
    api_base_url: String,
    oauth_token_override: Option<String>,
}

impl GoogleTasksService {
    pub fn new(dir: Result<PathBuf, String>) -> Self {
        let http = Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .expect("HTTPクライアントを初期化できませんでした");
        Self {
            dir,
            http,
            lock: Arc::new(Mutex::new(())),
            api_base_url: DEFAULT_TASKS_API_BASE.to_string(),
            oauth_token_override: None,
        }
    }

    #[cfg(test)]
    fn with_endpoints(dir: PathBuf, api_base_url: String, token_url: String) -> Self {
        let mut service = Self::new(Ok(dir));
        service.api_base_url = api_base_url;
        service.oauth_token_override = Some(token_url);
        service
    }

    fn base_dir(&self) -> Result<&PathBuf, String> {
        self.dir
            .as_ref()
            .map_err(|e| format!("Google タスク同期の保存先を確認できません。{e}"))
    }

    fn file_path(&self, name: &str) -> Result<PathBuf, String> {
        Ok(self.base_dir()?.join(name))
    }

    fn read_client_config(&self) -> Result<ClientConfig, String> {
        let path = self.file_path(CLIENT_SECRET_FILE)?;
        if !path.exists() {
            return Err(
                "OAuth クライアント JSON が未設定です。「JSON を選択」から client_secret.json を取り込んでください。"
                    .to_string(),
            );
        }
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

    fn read_sync_state(&self) -> Result<SyncState, String> {
        let path = self.file_path(SYNC_STATE_FILE)?;
        if !path.exists() {
            return Ok(SyncState::default());
        }
        let raw = match fs::read_to_string(&path) {
            Ok(text) => text,
            Err(_) => return Ok(SyncState::default()),
        };
        Ok(serde_json::from_str(&raw).unwrap_or_default())
    }

    fn build_status(&self) -> Result<GoogleTasksStatus, String> {
        let secret_path = self.file_path(CLIENT_SECRET_FILE)?;
        let client_id_hint = if secret_path.exists() {
            fs::read_to_string(&secret_path)
                .ok()
                .and_then(|raw| parse_client_secret_json(&raw).ok())
                .map(|cfg| mask_client_id(&cfg.client_id))
        } else {
            None
        };
        let token = self.read_token()?;
        let sync_state = self.read_sync_state()?;
        // Ignore legacy v1 `days` (e.g. 14) on upgrade so the client migrates to the new default (3).
        let effective_days = if sync_state.schema_version.unwrap_or(1) >= CURRENT_SCHEMA_VERSION {
            sync_state.days
        } else {
            None
        };
        Ok(GoogleTasksStatus {
            has_client_secret: client_id_hint.is_some(),
            has_token: token.is_some(),
            client_id_hint,
            token_expires_at: token.as_ref().map(|t| t.expires_at),
            task_list_id: sync_state.task_list_id,
            task_list_title: sync_state.task_list_title,
            last_synced_at: sync_state.last_synced_at,
            tracked_count: sync_state.tasks.len(),
            days: effective_days,
            sync_on_close: sync_state.sync_on_close,
        })
    }

    pub async fn status(&self) -> Result<GoogleTasksStatus, String> {
        let _guard = self.lock.lock().await;
        self.build_status()
    }

    pub async fn import_secret(&self, path: &str) -> Result<GoogleTasksStatus, String> {
        let _guard = self.lock.lock().await;
        let raw = fs::read_to_string(path)
            .map_err(|e| format!("選択した JSON ファイルを読み取れません: {e}"))?;
        let _parsed = parse_client_secret_json(&raw)?;
        let dest = self.file_path(CLIENT_SECRET_FILE)?;
        write_atomic(&dest, raw.as_bytes())?;
        self.build_status()
    }

    pub async fn sign_out(&self) -> Result<GoogleTasksStatus, String> {
        let _guard = self.lock.lock().await;
        let path = self.file_path(TOKEN_FILE)?;
        if path.exists() {
            fs::remove_file(&path).map_err(|e| format!("認証トークンを削除できません: {e}"))?;
        }
        self.build_status()
    }

    pub async fn reset_state(&self) -> Result<GoogleTasksStatus, String> {
        let _guard = self.lock.lock().await;
        let path = self.file_path(SYNC_STATE_FILE)?;
        if path.exists() {
            fs::remove_file(&path).map_err(|e| format!("同期状態を初期化できません: {e}"))?;
        }
        self.build_status()
    }

    pub async fn update_settings(
        &self,
        sync_on_close: bool,
        days: u32,
        list_title: &str,
    ) -> Result<GoogleTasksStatus, String> {
        let _guard = self.lock.lock().await;
        if !(1..=180).contains(&days) {
            return Err("同期日数は 1〜180 日の範囲で指定してください。".to_string());
        }
        let mut sync_state = self.read_sync_state()?;
        let normalized_title = if list_title.trim().is_empty() {
            "StudyPlan".to_string()
        } else {
            list_title.trim().to_string()
        };
        sync_state.schema_version = Some(CURRENT_SCHEMA_VERSION);
        sync_state.sync_on_close = sync_on_close;
        sync_state.days = Some(days);
        sync_state.task_list_title = Some(normalized_title);
        let dest = self.file_path(SYNC_STATE_FILE)?;
        let bytes = serde_json::to_vec_pretty(&sync_state).map_err(|e| e.to_string())?;
        write_atomic(&dest, &bytes)?;
        self.build_status()
    }

    pub async fn authenticate(&self) -> Result<GoogleTasksStatus, String> {
        let _guard = self.lock.lock().await;
        let client = self.read_client_config()?;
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
            return Err("認可エンドポイントは https のみ許可されています。".to_string());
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

        let code = wait_for_oauth_callback(listener, &state, auth_url.as_str()).await?;

        let token_uri = self
            .oauth_token_override
            .as_deref()
            .unwrap_or(&client.token_uri);
        let token_data = self
            .exchange_token(
                token_uri,
                &[
                    ("code", code.as_str()),
                    ("client_id", client.client_id.as_str()),
                    ("client_secret", client.client_secret.as_str()),
                    ("redirect_uri", redirect_uri.as_str()),
                    ("grant_type", "authorization_code"),
                    ("code_verifier", code_verifier.as_str()),
                ],
            )
            .await
            .map_err(|e| e.message)?;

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
        let dest = self.file_path(TOKEN_FILE)?;
        let json_bytes = serde_json::to_vec_pretty(&stored).map_err(|e| e.to_string())?;
        write_atomic(&dest, &json_bytes)?;
        self.build_status()
    }

    pub async fn fetch_snapshot(
        &self,
        list_title: &str,
        create_if_missing: bool,
    ) -> Result<RemoteSnapshot, String> {
        let _guard = self.lock.lock().await;
        let sync_state = self.read_sync_state()?;
        let lists = self.list_task_lists().await?;

        let matched = sync_state
            .task_list_id
            .as_deref()
            .and_then(|id| lists.iter().find(|l| l.id == id))
            .or_else(|| lists.iter().find(|l| l.title == list_title));

        let target_list = match matched {
            Some(found) => Some((found.id.clone(), found.title.clone())),
            None if create_if_missing => {
                let created = self.create_task_list(list_title).await?;
                Some((created.id, created.title))
            }
            None => None,
        };

        let (task_list_id, task_list_title, tasks) = match target_list {
            Some((id, title)) => {
                let tasks = self.list_tasks(&id).await?;
                (Some(id), Some(title), tasks)
            }
            None => (None, Some(list_title.to_string()), Vec::new()),
        };

        Ok(RemoteSnapshot {
            task_list_id,
            task_list_title,
            tasks,
            sync_state,
        })
    }

    pub async fn apply_mutations(
        &self,
        list_id: &str,
        operations: Vec<TaskMutation>,
        mut next_sync_state: SyncState,
    ) -> Result<ApplyMutationsResult, String> {
        let _guard = self.lock.lock().await;
        let mut created_ids = HashMap::new();

        for op in operations {
            match op {
                TaskMutation::Insert {
                    key,
                    title,
                    due,
                    notes,
                    status,
                } => {
                    let body = json!({
                        "title": title,
                        "due": due,
                        "notes": notes,
                        "status": status,
                    });
                    let created = self
                        .api_json(
                            Method::POST,
                            &["lists", list_id, "tasks"],
                            &[],
                            Some(body),
                            false,
                        )
                        .await?;
                    let id = created
                        .get("id")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| "作成した Google タスクの ID を取得できませんでした。".to_string())?
                        .to_string();
                    if let Some(entry) = next_sync_state.tasks.get_mut(&key) {
                        entry.task_id = id.clone();
                    }
                    created_ids.insert(key, id);
                }
                TaskMutation::Patch {
                    task_id,
                    title,
                    due,
                    notes,
                    status,
                    clear_completed,
                } => {
                    let mut map = Map::new();
                    map.insert("title".to_string(), Value::String(title));
                    map.insert("due".to_string(), Value::String(due));
                    map.insert("notes".to_string(), Value::String(notes));
                    map.insert("status".to_string(), Value::String(status));
                    if clear_completed {
                        map.insert("completed".to_string(), Value::Null);
                    }
                    self.api_json(
                        Method::PATCH,
                        &["lists", list_id, "tasks", &task_id],
                        &[],
                        Some(Value::Object(map)),
                        false,
                    )
                    .await?;
                }
                TaskMutation::Delete { task_id } => {
                    self.api_json(
                        Method::DELETE,
                        &["lists", list_id, "tasks", &task_id],
                        &[],
                        None,
                        true,
                    )
                    .await?;
                }
            }
        }

        let dest = self.file_path(SYNC_STATE_FILE)?;
        let bytes = serde_json::to_vec_pretty(&next_sync_state).map_err(|e| e.to_string())?;
        write_atomic(&dest, &bytes)?;

        Ok(ApplyMutationsResult {
            created_ids,
            status: self.build_status()?,
        })
    }

    async fn get_valid_access_token(&self, force_refresh: bool) -> Result<String, String> {
        let token = self.read_token()?.ok_or_else(|| {
            "Google アカウントに未ログインです。「Google にログイン」から認証してください。".to_string()
        })?;
        let now = now_millis();
        if !force_refresh && !token.access_token.is_empty() && now < token.expires_at - 60_000 {
            return Ok(token.access_token);
        }
        let refresh_token = token
            .refresh_token
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                "更新用リフレッシュトークンがありません。「Google にログイン」から再認証してください。"
                    .to_string()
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
                    "Google 認証の有効期限が切れたか無効になりました（テスト公開モードでは 7 日間で失効します）。「Google にログイン」ボタンから再認証してください。"
                        .to_string()
                } else {
                    e.message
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

        let res = self
            .http
            .post(token_uri)
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body(body)
            .send()
            .await
            .map_err(|e| OAuthExchangeError {
                oauth_error: None,
                message: format!("Google OAuth サーバーへ接続できませんでした: {e}"),
            })?;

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

    async fn list_task_lists(&self) -> Result<Vec<TaskListItem>, String> {
        let mut items = Vec::new();
        let mut page_token: Option<String> = None;
        loop {
            let mut query: Vec<(&str, String)> = vec![("maxResults", "100".to_string())];
            if let Some(ref token) = page_token {
                query.push(("pageToken", token.clone()));
            }
            let val = self
                .api_json(Method::GET, &["users", "@me", "lists"], &query, None, false)
                .await?;
            let parsed: TaskListsResponse = serde_json::from_value(val)
                .map_err(|e| format!("Google タスクリスト一覧の解析に失敗しました: {e}"))?;
            items.extend(parsed.items);
            match parsed.next_page_token {
                Some(t) if !t.is_empty() => page_token = Some(t),
                _ => break,
            }
        }
        Ok(items)
    }

    async fn create_task_list(&self, title: &str) -> Result<TaskListItem, String> {
        let val = self
            .api_json(
                Method::POST,
                &["users", "@me", "lists"],
                &[],
                Some(json!({ "title": title })),
                false,
            )
            .await?;
        serde_json::from_value(val)
            .map_err(|e| format!("作成した Google タスクリストの解析に失敗しました: {e}"))
    }

    async fn list_tasks(&self, list_id: &str) -> Result<Vec<RemoteTask>, String> {
        let mut items = Vec::new();
        let mut page_token: Option<String> = None;
        loop {
            let mut query: Vec<(&str, String)> = vec![
                ("showCompleted", "true".to_string()),
                ("showHidden", "true".to_string()),
                ("maxResults", "100".to_string()),
            ];
            if let Some(ref token) = page_token {
                query.push(("pageToken", token.clone()));
            }
            let val = self
                .api_json(Method::GET, &["lists", list_id, "tasks"], &query, None, false)
                .await?;
            let parsed: TasksListResponse = serde_json::from_value(val)
                .map_err(|e| format!("Google タスク一覧の解析に失敗しました: {e}"))?;
            items.extend(parsed.items);
            match parsed.next_page_token {
                Some(t) if !t.is_empty() => page_token = Some(t),
                _ => break,
            }
        }
        Ok(items)
    }

    async fn api_json(
        &self,
        method: Method,
        segments: &[&str],
        query: &[(&str, String)],
        body: Option<Value>,
        ignore_not_found: bool,
    ) -> Result<Value, String> {
        let mut retried = false;
        loop {
            let token = self.get_valid_access_token(retried).await?;
            let url = build_api_url(&self.api_base_url, segments, query)?;

            let mut req = self.http.request(method.clone(), url).bearer_auth(&token);
            if let Some(ref payload) = body {
                req = req.json(payload);
            }

            let res = req
                .send()
                .await
                .map_err(|e| format!("Google Tasks API への接続に失敗しました: {e}"))?;
            let status = res.status();
            if status == StatusCode::UNAUTHORIZED && !retried {
                retried = true;
                continue;
            }
            if status == StatusCode::NO_CONTENT || (ignore_not_found && status == StatusCode::NOT_FOUND)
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
                return Err(format!(
                    "Google Tasks API エラー ({method} /{} -> {}): {msg}",
                    segments.join("/"),
                    status.as_u16()
                ));
            }
            return Ok(parsed);
        }
    }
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
        Url::parse(trimmed).map_err(|e| format!("Google Tasks API URL が不正です: {e}"))?;
    {
        let mut path_segs = url
            .path_segments_mut()
            .map_err(|_| "Google Tasks API URL のパスを構築できません。".to_string())?;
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
) -> Result<String, String> {
    open_external_url(auth_url)?;

    let (tx, mut rx) = oneshot::channel::<Result<String, String>>();
    let shared_tx = Arc::new(std::sync::Mutex::new(Some(tx)));
    let expected = expected_state.to_string();

    let server_future = async {
        loop {
            tokio::select! {
                accepted = listener.accept() => {
                    let Ok((stream, _)) = accepted else {
                        break Err("認証コールバックの受付が中断されました。".to_string());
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
                    break result.unwrap_or_else(|_| Err("認証結果を待機できませんでした。".to_string()));
                }
            }
        }
    };

    match tokio::time::timeout(AUTH_TIMEOUT, server_future).await {
        Ok(res) => res,
        Err(_) => {
            Err("Google 認証がタイムアウトしました（5分）。もう一度ログインを実行してください。".to_string())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::BodyExt;
    use hyper::body::Incoming;
    use tokio::sync::Mutex as AsyncMutex;

    #[tokio::test]
    async fn import_secret_validates_and_masks_client_id() {
        let dir = tempfile::tempdir().unwrap();
        let src_dir = tempfile::tempdir().unwrap();
        let service = GoogleTasksService::new(Ok(dir.path().to_path_buf()));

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
        assert!(!status.has_token);
        let hint = status.client_id_hint.unwrap();
        assert_eq!(hint, "1234567890abcdef...");
        assert!(!hint.contains("apps.googleusercontent.com"));
    }

    #[tokio::test]
    async fn pkce_s256_matches_rfc_vector_and_sync_state_resets() {
        // RFC 7636 Appendix B test vector
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let expected_challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
        assert_eq!(pkce_challenge(verifier), expected_challenge);

        let dir = tempfile::tempdir().unwrap();
        let service = GoogleTasksService::new(Ok(dir.path().to_path_buf()));
        let mut tasks = HashMap::new();
        tasks.insert(
            "2026-12-06|m1|0".to_string(),
            SyncTaskEntry {
                task_id: "gt-1".to_string(),
                last_seen_task_status: "needsAction".to_string(),
                planned_count: 5,
                synced_record_ids: vec![],
            },
        );
        let state = SyncState {
            schema_version: None,
            task_list_id: Some("list-1".to_string()),
            task_list_title: Some("StudyPlan".to_string()),
            last_synced_at: Some("2026-12-06T10:00:00Z".to_string()),
            days: Some(14),
            sync_on_close: false,
            tasks,
        };
        write_atomic(
            &dir.path().join(SYNC_STATE_FILE),
            &serde_json::to_vec(&state).unwrap(),
        )
        .unwrap();

        let status = service.status().await.unwrap();
        assert_eq!(status.tracked_count, 1);
        assert_eq!(status.task_list_id.as_deref(), Some("list-1"));

        let reset = service.reset_state().await.unwrap();
        assert_eq!(reset.tracked_count, 0);
        assert!(reset.task_list_id.is_none());
    }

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
    async fn fetch_snapshot_retries_401_and_handles_invalid_grant() {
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

        let seen_invalid_grant = Arc::new(AsyncMutex::new(false));
        let flag = seen_invalid_grant.clone();
        let (base, stop_tx) = start_mock_google_server(move |req| {
            let flag = flag.clone();
            async move {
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
                if path == "/tasks/v1/users/@me/lists" {
                    if auth != "Bearer fresh-access" {
                        return json_resp(
                            HyperStatus::UNAUTHORIZED,
                            json!({"error":{"code":401,"message":"Invalid Credentials"}}),
                        );
                    }
                    return json_resp(
                        HyperStatus::OK,
                        json!({"items":[{"id":"list-sp","title":"StudyPlan"}]}),
                    );
                }
                if path == "/tasks/v1/lists/list-sp/tasks" {
                    return json_resp(
                        HyperStatus::OK,
                        json!({"items":[{"id":"t1","title":"民法","status":"needsAction"}]}),
                    );
                }
                let _ = *flag.lock().await;
                json_resp(HyperStatus::NOT_FOUND, json!({}))
            }
        })
        .await;

        let service = GoogleTasksService::with_endpoints(
            dir.path().to_path_buf(),
            format!("{base}/tasks/v1"),
            format!("{base}/token"),
        );

        let snap = service.fetch_snapshot("StudyPlan", true).await.unwrap();
        assert_eq!(snap.task_list_id.as_deref(), Some("list-sp"));
        assert_eq!(snap.tasks.len(), 1);
        assert_eq!(snap.tasks[0].id, "t1");

        // Now force expired refresh_token -> invalid_grant Japanese message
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
            .fetch_snapshot("StudyPlan", true)
            .await
            .unwrap_err();
        assert!(err.contains("7 日間"), "actual error: {err}");
        let _ = stop_tx.send(());
    }

    #[tokio::test]
    async fn apply_mutations_sends_null_completed_and_updates_sync_state() {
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
                captured_ref.lock().await.push((method.clone(), path.clone(), body_val));
                if method == "POST" && path == "/tasks/v1/lists/list-1/tasks" {
                    return json_resp(
                        HyperStatus::OK,
                        json!({"id":"remote-created-1","title":"民訴","status":"needsAction"}),
                    );
                }
                if method == "PATCH" && path == "/tasks/v1/lists/list-1/tasks/t-existing" {
                    return json_resp(
                        HyperStatus::OK,
                        json!({"id":"t-existing","title":"民法","status":"needsAction"}),
                    );
                }
                if method == "DELETE" && path == "/tasks/v1/lists/list-1/tasks/t-old" {
                    return Response::builder()
                        .status(HyperStatus::NO_CONTENT)
                        .body(Full::new(Bytes::new()))
                        .unwrap();
                }
                json_resp(HyperStatus::NOT_FOUND, json!({}))
            }
        })
        .await;

        let service = GoogleTasksService::with_endpoints(
            dir.path().to_path_buf(),
            format!("{base}/tasks/v1"),
            format!("{base}/token"),
        );

        let mut tasks = HashMap::new();
        tasks.insert(
            "2026-12-06|m2|0".to_string(),
            SyncTaskEntry {
                task_id: "pending".to_string(),
                last_seen_task_status: "needsAction".to_string(),
                planned_count: 3,
                synced_record_ids: vec![],
            },
        );
        let next_state = SyncState {
            schema_version: Some(CURRENT_SCHEMA_VERSION),
            task_list_id: Some("list-1".to_string()),
            task_list_title: Some("StudyPlan".to_string()),
            last_synced_at: Some("2026-12-06T12:00:00Z".to_string()),
            days: Some(14),
            sync_on_close: false,
            tasks,
        };

        let ops = vec![
            TaskMutation::Insert {
                key: "2026-12-06|m2|0".to_string(),
                title: "民訴 3問".to_string(),
                due: "2026-12-06T00:00:00.000Z".to_string(),
                notes: "[studyplan:v1 key=2026-12-06|m2|0]".to_string(),
                status: "needsAction".to_string(),
            },
            TaskMutation::Patch {
                task_id: "t-existing".to_string(),
                title: "民法 5問".to_string(),
                due: "2026-12-06T00:00:00.000Z".to_string(),
                notes: "[studyplan:v1 key=2026-12-06|m1|0]".to_string(),
                status: "needsAction".to_string(),
                clear_completed: true,
            },
            TaskMutation::Delete {
                task_id: "t-old".to_string(),
            },
        ];

        let res = service
            .apply_mutations("list-1", ops, next_state)
            .await
            .unwrap();
        assert_eq!(
            res.created_ids.get("2026-12-06|m2|0").map(String::as_str),
            Some("remote-created-1")
        );

        let log = captured.lock().await;
        assert_eq!(log.len(), 3);
        let patch_body = &log[1].2;
        assert!(patch_body.as_object().unwrap().contains_key("completed"));
        assert!(patch_body["completed"].is_null());

        let saved: SyncState = serde_json::from_str(
            &fs::read_to_string(dir.path().join(SYNC_STATE_FILE)).unwrap(),
        )
        .unwrap();
        assert_eq!(
            saved.tasks.get("2026-12-06|m2|0").unwrap().task_id,
            "remote-created-1"
        );
        let _ = stop_tx.send(());
    }

    #[tokio::test]
    async fn update_settings_persists_sync_on_close_without_clobbering_tasks() {
        let dir = tempfile::tempdir().unwrap();
        let service = GoogleTasksService::new(Ok(dir.path().to_path_buf()));

        let mut tasks = HashMap::new();
        tasks.insert(
            "2026-12-08|m1|0".to_string(),
            SyncTaskEntry {
                task_id: "existing-task-id".to_string(),
                last_seen_task_status: "needsAction".to_string(),
                planned_count: 4,
                synced_record_ids: vec!["gtask-rec-1".to_string()],
            },
        );
        let initial = SyncState {
            schema_version: None,
            task_list_id: Some("list-existing".to_string()),
            task_list_title: Some("StudyPlan".to_string()),
            last_synced_at: Some("2026-12-08T10:00:00Z".to_string()),
            days: Some(14),
            sync_on_close: false,
            tasks,
        };
        write_atomic(
            &dir.path().join(SYNC_STATE_FILE),
            &serde_json::to_vec(&initial).unwrap(),
        )
        .unwrap();

        let legacy_status = service.status().await.unwrap();
        assert_eq!(legacy_status.days, None);

        assert!(service.update_settings(true, 0, "StudyPlan").await.is_err());

        let updated = service
            .update_settings(true, 30, " StudyPlan Custom ")
            .await
            .unwrap();
        assert!(updated.sync_on_close);
        assert_eq!(updated.days, Some(30));
        assert_eq!(updated.task_list_id.as_deref(), Some("list-existing"));
        assert_eq!(updated.task_list_title.as_deref(), Some("StudyPlan Custom"));
        assert_eq!(
            updated.last_synced_at.as_deref(),
            Some("2026-12-08T10:00:00Z")
        );
        assert_eq!(updated.tracked_count, 1);

        let snap_status = service.status().await.unwrap();
        assert!(snap_status.sync_on_close);
        assert_eq!(snap_status.days, Some(30));
    }
}
