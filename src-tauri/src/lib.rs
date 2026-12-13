mod backup;
mod database;
mod db;
mod google_calendar;
mod lan_bridge;
mod lan_host;
mod lan_interfaces;
mod window_state;
use database::Database;
use tauri::Manager;
#[tauri::command]
async fn lan_host_status(
    host: tauri::State<'_, lan_host::LanHost>,
) -> Result<lan_host::Status, String> {
    host.status().await
}
#[tauri::command]
async fn lan_host_start(
    host: tauri::State<'_, lan_host::LanHost>,
    db: tauri::State<'_, Database>,
    address: String,
) -> Result<lan_host::Status, String> {
    host.start(address, db.inner().clone()).await
}
#[tauri::command]
async fn lan_host_stop(
    host: tauri::State<'_, lan_host::LanHost>,
) -> Result<lan_host::Status, String> {
    host.stop().await
}
#[tauri::command]
async fn google_calendar_status(
    gcal: tauri::State<'_, google_calendar::GoogleCalendarService>,
) -> Result<google_calendar::GoogleCalendarStatus, String> {
    gcal.status().await
}
#[tauri::command]
async fn google_calendar_import_secret(
    gcal: tauri::State<'_, google_calendar::GoogleCalendarService>,
    path: String,
) -> Result<google_calendar::GoogleCalendarStatus, String> {
    gcal.import_secret(&path).await
}
#[tauri::command]
async fn google_calendar_auth(
    gcal: tauri::State<'_, google_calendar::GoogleCalendarService>,
) -> Result<google_calendar::GoogleCalendarStatus, String> {
    gcal.authenticate().await
}
#[tauri::command]
async fn google_calendar_sign_out(
    gcal: tauri::State<'_, google_calendar::GoogleCalendarService>,
) -> Result<google_calendar::GoogleCalendarStatus, String> {
    gcal.sign_out().await
}
#[tauri::command]
async fn google_calendar_fetch_snapshot(
    gcal: tauri::State<'_, google_calendar::GoogleCalendarService>,
    calendar_summary: String,
    time_zone: String,
    create_if_missing: bool,
    time_min: String,
) -> Result<google_calendar::CalendarRemoteSnapshot, String> {
    gcal.fetch_snapshot(&calendar_summary, &time_zone, create_if_missing, &time_min)
        .await
}
#[tauri::command]
async fn google_calendar_apply_mutations(
    gcal: tauri::State<'_, google_calendar::GoogleCalendarService>,
    calendar_id: String,
    operations: Vec<google_calendar::CalendarEventMutation>,
    next_sync_state: google_calendar::CalendarSyncState,
) -> Result<google_calendar::CalendarApplyMutationsResult, String> {
    gcal.apply_mutations(&calendar_id, operations, next_sync_state)
        .await
}
#[tauri::command]
async fn google_calendar_reset_state(
    gcal: tauri::State<'_, google_calendar::GoogleCalendarService>,
) -> Result<google_calendar::GoogleCalendarStatus, String> {
    gcal.reset_state().await
}
#[tauri::command]
async fn google_calendar_update_settings(
    gcal: tauri::State<'_, google_calendar::GoogleCalendarService>,
    sync_on_close: bool,
    days: u32,
    calendar_summary: String,
) -> Result<google_calendar::GoogleCalendarStatus, String> {
    gcal.update_settings(sync_on_close, days, &calendar_summary)
        .await
}
// SQLite, file and schema work runs on the blocking pool so commands never stall async workers.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn save_window_state(window: tauri::Window) -> Result<(), String> {
    // Window getters hop to the UI thread, so persist must not run on it (this one is not).
    blocking(move || window_state::persist(&window)).await
}
#[cfg(windows)]
fn apply_windows_backdrop(window: &tauri::Window, appearance: &str) {
    use windows_sys::Win32::{
        Graphics::Dwm::{
            DwmEnableBlurBehindWindow, DwmExtendFrameIntoClientArea, DwmSetWindowAttribute,
            DWMSBT_TRANSIENTWINDOW, DWMWA_SYSTEMBACKDROP_TYPE, DWMWA_USE_IMMERSIVE_DARK_MODE,
            DWM_BB_ENABLE, DWM_BLURBEHIND,
        },
        UI::Controls::MARGINS,
    };

    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = hwnd.0;
    let disable_legacy_blur = DWM_BLURBEHIND {
        dwFlags: DWM_BB_ENABLE,
        fEnable: 0,
        hRgnBlur: std::ptr::null_mut(),
        fTransitionOnMaximized: 0,
    };
    let margins = MARGINS {
        cxLeftWidth: -1,
        cxRightWidth: -1,
        cyTopHeight: -1,
        cyBottomHeight: -1,
    };
    let dark: u32 = match appearance {
        "dark" => 1,
        "light" => 0,
        _ => u32::from(matches!(window.theme(), Ok(tauri::Theme::Dark))),
    };
    let backdrop: i32 = DWMSBT_TRANSIENTWINDOW;
    unsafe {
        let _ = DwmEnableBlurBehindWindow(hwnd, &disable_legacy_blur);
        let _ = DwmExtendFrameIntoClientArea(hwnd, &margins);
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE as u32,
            (&raw const dark).cast(),
            std::mem::size_of::<u32>() as u32,
        );
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_SYSTEMBACKDROP_TYPE as u32,
            (&raw const backdrop).cast(),
            std::mem::size_of::<i32>() as u32,
        );
    }
}
#[cfg(not(windows))]
fn apply_windows_backdrop(_window: &tauri::Window, _appearance: &str) {}
#[tauri::command]
fn set_window_appearance(window: tauri::Window, appearance: String) -> Result<(), String> {
    let theme = match appearance.as_str() {
        "dark" => Some(tauri::Theme::Dark),
        "light" => Some(tauri::Theme::Light),
        _ => None,
    };
    window.set_theme(theme).map_err(|e| e.to_string())?;
    apply_windows_backdrop(&window, &appearance);
    Ok(())
}
#[tauri::command]
async fn load_state(db: tauri::State<'_, Database>) -> Result<Option<db::Envelope>, String> {
    let db = db.inner().clone();
    blocking(move || db.with(|conn| db::load(conn))).await
}
#[tauri::command]
async fn revision(db: tauri::State<'_, Database>) -> Result<i64, String> {
    let db = db.inner().clone();
    blocking(move || db.with(|conn| db::revision(conn))).await
}
#[tauri::command]
async fn commit_state(
    db: tauri::State<'_, Database>,
    expected: i64,
    request_id: String,
    changes: serde_json::Map<String, serde_json::Value>,
    removed: Vec<String>,
    history_prefix: Option<usize>,
) -> Result<i64, String> {
    let db = db.inner().clone();
    blocking(move || {
        db.with(|conn| {
            db::commit_changes(conn, expected, &request_id, changes, removed, history_prefix)
        })
    })
    .await
}
#[tauri::command]
async fn export_backup(db: tauri::State<'_, Database>, path: String) -> Result<(), String> {
    let db = db.inner().clone();
    blocking(move || {
        let file = db.with(|conn| backup::packet(conn))?;
        backup::write_file(std::path::Path::new(&path), &file)
    })
    .await
}
#[tauri::command]
async fn validate_backup(text: String) -> Result<(), String> {
    blocking(move || backup::parse(&text).map(|_| ())).await
}
#[tauri::command]
async fn restore_backup(
    db: tauri::State<'_, Database>,
    expected: i64,
    request_id: String,
    text: String,
) -> Result<db::Envelope, String> {
    let db = db.inner().clone();
    blocking(move || {
        let file = backup::parse(&text)?;
        db.with(|conn| db::restore(conn, expected, &request_id, file["data"].clone()))
    })
    .await
}
#[tauri::command]
async fn load_restore_point(
    db: tauri::State<'_, Database>,
) -> Result<Option<serde_json::Value>, String> {
    let db = db.inner().clone();
    blocking(move || db.with(|conn| backup::recovery(conn))).await
}
#[tauri::command]
async fn undo_restore(
    db: tauri::State<'_, Database>,
    expected: i64,
    request_id: String,
) -> Result<db::Envelope, String> {
    let db = db.inner().clone();
    blocking(move || {
        db.with(|conn| {
            let previous = backup::recovery(conn)?.ok_or("復元前のデータがありません。")?;
            db::restore(conn, expected, &request_id, previous["data"].clone())
        })
    })
    .await
}
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(lan_host::LanHost::default())
        .setup(|app| {
            let dir = app.path().app_data_dir().map_err(|e| e.to_string());
            #[cfg(debug_assertions)]
            let dir = std::env::var_os("STUDYPLAN_TEST_DATA_DIR")
                .map(|p| Ok(std::path::PathBuf::from(p)))
                .unwrap_or(dir);
            let gcal_dir = dir
                .as_ref()
                .map(|d| d.join("google-calendar"))
                .map_err(Clone::clone);
            let legacy_secret_dir = dir.as_ref().ok().map(|d| d.join("google-tasks"));
            app.manage(google_calendar::GoogleCalendarService::new(
                gcal_dir,
                legacy_secret_dir,
            ));
            app.manage(Database::new(dir.map(|dir| dir.join("studyplan.sqlite3"))));
            if let Some(window) = app.get_webview_window("main") {
                if let Err(error) = window_state::initialize(&window.as_ref().window()) {
                    eprintln!("Window restore: {error}");
                }
                let _ = window.set_theme(Some(tauri::Theme::Dark));
                apply_windows_backdrop(&window.as_ref().window(), "dark");
                window.show()?;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            let result = match event {
                tauri::WindowEvent::Resized(_) | tauri::WindowEvent::ScaleFactorChanged { .. } => {
                    window_state::capture(window)
                }
                tauri::WindowEvent::CloseRequested { .. } => window_state::persist(window),
                _ => Ok(()),
            };
            if let Err(error) = result {
                eprintln!("Window state: {error}");
            }
        })
        .invoke_handler(tauri::generate_handler![
            load_state,
            revision,
            save_window_state,
            set_window_appearance,
            commit_state,
            export_backup,
            validate_backup,
            restore_backup,
            load_restore_point,
            undo_restore,
            lan_host_status,
            lan_host_start,
            lan_host_stop,
            google_calendar_status,
            google_calendar_import_secret,
            google_calendar_auth,
            google_calendar_sign_out,
            google_calendar_fetch_snapshot,
            google_calendar_apply_mutations,
            google_calendar_reset_state,
            google_calendar_update_settings
        ])
        .build(tauri::generate_context!())
        .expect("StudyPlanを起動できませんでした")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // Actual app exit, after the existing save/close decision. No second close veto.
                let _ = tauri::async_runtime::block_on(app.state::<lan_host::LanHost>().stop());
            }
        });
}
