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
) -> Result<google_calendar::GoogleCalendarStatus, google_calendar::SyncError> {
    gcal.authenticate().await
}
#[tauri::command]
fn google_calendar_cancel_auth(
    gcal: tauri::State<'_, google_calendar::GoogleCalendarService>,
) {
    gcal.cancel_auth();
}
#[tauri::command]
fn google_calendar_cancel_sync(
    gcal: tauri::State<'_, google_calendar::GoogleCalendarService>,
) {
    gcal.cancel_sync();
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
) -> Result<google_calendar::CalendarRemoteSnapshot, google_calendar::SyncError> {
    gcal.fetch_snapshot(&calendar_summary, &time_zone, create_if_missing, &time_min)
        .await
}
#[tauri::command]
async fn google_calendar_apply_mutations(
    gcal: tauri::State<'_, google_calendar::GoogleCalendarService>,
    calendar_id: String,
    operations: Vec<google_calendar::CalendarEventMutation>,
    next_sync_state: google_calendar::CalendarSyncState,
) -> Result<google_calendar::CalendarApplyMutationsResult, google_calendar::SyncError> {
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
fn apply_windows_titlebar_theme(window: &tauri::Window, appearance: &str) {
    use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE};

    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let dark: u32 = match appearance {
        "dark" => 1,
        "light" => 0,
        _ => u32::from(matches!(window.theme(), Ok(tauri::Theme::Dark))),
    };
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd.0,
            DWMWA_USE_IMMERSIVE_DARK_MODE as u32,
            (&raw const dark).cast(),
            std::mem::size_of::<u32>() as u32,
        );
    }
}
#[cfg(not(windows))]
fn apply_windows_titlebar_theme(_window: &tauri::Window, _appearance: &str) {}
const DARK_STARTUP_BG: tauri::window::Color = tauri::window::Color(20, 21, 30, 255);
const LIGHT_STARTUP_BG: tauri::window::Color = tauri::window::Color(238, 235, 230, 255);

/// Native theme for an appearance preference; `None` follows the OS ("system").
fn window_theme(appearance: &str) -> Option<tauri::Theme> {
    match appearance {
        "dark" => Some(tauri::Theme::Dark),
        "light" => Some(tauri::Theme::Light),
        _ => None,
    }
}
/// Appearance to open the window with: the saved preference, or the app default (dark) when unsaved.
fn startup_appearance(saved: Option<String>) -> String {
    saved.unwrap_or_else(|| "dark".into())
}
fn startup_background_color(appearance: &str, system_dark: bool) -> tauri::window::Color {
    match appearance {
        "light" => LIGHT_STARTUP_BG,
        "dark" => DARK_STARTUP_BG,
        _ => {
            if system_dark {
                DARK_STARTUP_BG
            } else {
                LIGHT_STARTUP_BG
            }
        }
    }
}
fn startup_appearance_script(appearance: &str) -> String {
    let mode = match appearance {
        "light" => "light",
        "system" => "system",
        _ => "dark",
    };
    format!(
        r#"(function(){{var m={mode:?};window.__STUDYPLAN_STARTUP_APPEARANCE__=m;var r=function(){{return m==='light'||m==='dark'?m:(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');}};var apply=function(el){{if(!el)return false;el.dataset.appearance=r();return true;}};if(!apply(document.documentElement)&&typeof MutationObserver!=='undefined'){{var o=new MutationObserver(function(){{if(apply(document.documentElement))o.disconnect();}});o.observe(document,{{childList:true,subtree:true}});}}}})();"#,
    )
}
/// Debug-only: native E2E keeps the window off-screen, unfocused and off the taskbar,
/// so a run neither covers the user's screen nor picks up their mouse and keyboard.
#[cfg(debug_assertions)]
fn test_background() -> bool {
    std::env::var_os("STUDYPLAN_TEST_BACKGROUND").is_some()
}
#[cfg(not(debug_assertions))]
fn test_background() -> bool {
    false
}
fn move_offscreen(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    // A maximized window always fills its monitor; leave it where the OS put it.
    if window.is_maximized()? {
        return Ok(());
    }
    let width = i32::try_from(window.outer_size()?.width).unwrap_or(i32::MAX / 2);
    let left = window
        .available_monitors()?
        .iter()
        .map(|monitor| monitor.position().x)
        .min()
        .unwrap_or(0);
    window.set_position(tauri::PhysicalPosition::new(left - width - 100, 0))
}
#[tauri::command]
fn set_window_appearance(window: tauri::Window, appearance: String) -> Result<(), String> {
    window
        .set_theme(window_theme(&appearance))
        .map_err(|e| e.to_string())?;
    apply_windows_titlebar_theme(&window, &appearance);
    let is_dark = matches!(window.theme(), Ok(tauri::Theme::Dark));
    let _ = window.set_background_color(Some(startup_background_color(&appearance, is_dark)));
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
            let database = Database::new(dir.map(|dir| dir.join("studyplan.sqlite3")));
            // Open the window in the saved light/dark so the WebView's prefers-color-scheme matches it
            // from the first paint (set_theme after creation does not reach the WebView reliably).
            let appearance =
                startup_appearance(database.with(|conn| db::appearance(conn)).ok().flatten());
            app.manage(database);
            if let Some(config) = app.config().app.windows.iter().find(|w| w.label == "main") {
                let background = test_background();
                let mut builder = tauri::WebviewWindowBuilder::from_config(app, config)?
                    .theme(window_theme(&appearance))
                    .initialization_script(startup_appearance_script(&appearance))
                    .focused(!background)
                    .skip_taskbar(background);
                if appearance != "system" {
                    builder = builder.background_color(startup_background_color(&appearance, true));
                }
                let window = builder.build()?;
                let is_dark = matches!(window.theme(), Ok(tauri::Theme::Dark));
                let _ = window.set_background_color(Some(startup_background_color(
                    &appearance,
                    is_dark,
                )));
                if let Err(error) = window_state::initialize(&window.as_ref().window()) {
                    eprintln!("Window restore: {error}");
                }
                if background {
                    move_offscreen(&window)?;
                }
                apply_windows_titlebar_theme(&window.as_ref().window(), &appearance);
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
            google_calendar_cancel_auth,
            google_calendar_cancel_sync,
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn startup_window_theme_follows_saved_appearance_and_defaults_to_dark() {
        let theme = |saved: Option<&str>| window_theme(&startup_appearance(saved.map(Into::into)));
        assert_eq!(theme(None), Some(tauri::Theme::Dark));
        assert_eq!(theme(Some("light")), Some(tauri::Theme::Light));
        assert_eq!(theme(Some("dark")), Some(tauri::Theme::Dark));
        assert_eq!(theme(Some("system")), None);
    }

    #[test]
    fn startup_background_and_script_reflect_saved_and_system_appearance() {
        assert_eq!(startup_background_color("light", true), LIGHT_STARTUP_BG);
        assert_eq!(startup_background_color("dark", false), DARK_STARTUP_BG);
        assert_eq!(startup_background_color("system", true), DARK_STARTUP_BG);
        assert_eq!(startup_background_color("system", false), LIGHT_STARTUP_BG);

        let light_script = startup_appearance_script("light");
        assert!(light_script.contains(r#"var m="light";window.__STUDYPLAN_STARTUP_APPEARANCE__=m;"#));
        assert!(light_script.contains("MutationObserver"));

        let system_script = startup_appearance_script("system");
        assert!(system_script.contains(r#"var m="system";window.__STUDYPLAN_STARTUP_APPEARANCE__=m;"#));
    }
}
