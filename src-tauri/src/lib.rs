mod backup;
mod database;
mod db;
mod google_tasks;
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
async fn google_tasks_status(
    gtasks: tauri::State<'_, google_tasks::GoogleTasksService>,
) -> Result<google_tasks::GoogleTasksStatus, String> {
    gtasks.status().await
}
#[tauri::command]
async fn google_tasks_import_secret(
    gtasks: tauri::State<'_, google_tasks::GoogleTasksService>,
    path: String,
) -> Result<google_tasks::GoogleTasksStatus, String> {
    gtasks.import_secret(&path).await
}
#[tauri::command]
async fn google_tasks_auth(
    gtasks: tauri::State<'_, google_tasks::GoogleTasksService>,
) -> Result<google_tasks::GoogleTasksStatus, String> {
    gtasks.authenticate().await
}
#[tauri::command]
async fn google_tasks_sign_out(
    gtasks: tauri::State<'_, google_tasks::GoogleTasksService>,
) -> Result<google_tasks::GoogleTasksStatus, String> {
    gtasks.sign_out().await
}
#[tauri::command]
async fn google_tasks_fetch_snapshot(
    gtasks: tauri::State<'_, google_tasks::GoogleTasksService>,
    list_title: String,
    create_if_missing: bool,
) -> Result<google_tasks::RemoteSnapshot, String> {
    gtasks.fetch_snapshot(&list_title, create_if_missing).await
}
#[tauri::command]
async fn google_tasks_apply_mutations(
    gtasks: tauri::State<'_, google_tasks::GoogleTasksService>,
    list_id: String,
    operations: Vec<google_tasks::TaskMutation>,
    next_sync_state: google_tasks::SyncState,
) -> Result<google_tasks::ApplyMutationsResult, String> {
    gtasks
        .apply_mutations(&list_id, operations, next_sync_state)
        .await
}
#[tauri::command]
async fn google_tasks_reset_state(
    gtasks: tauri::State<'_, google_tasks::GoogleTasksService>,
) -> Result<google_tasks::GoogleTasksStatus, String> {
    gtasks.reset_state().await
}
#[tauri::command]
async fn google_tasks_update_settings(
    gtasks: tauri::State<'_, google_tasks::GoogleTasksService>,
    sync_on_close: bool,
    days: u32,
    list_title: String,
) -> Result<google_tasks::GoogleTasksStatus, String> {
    gtasks
        .update_settings(sync_on_close, days, &list_title)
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
            let gtasks_dir = dir
                .as_ref()
                .map(|d| d.join("google-tasks"))
                .map_err(Clone::clone);
            app.manage(google_tasks::GoogleTasksService::new(gtasks_dir));
            app.manage(Database::new(dir.map(|dir| dir.join("studyplan.sqlite3"))));
            if let Some(window) = app.get_webview_window("main") {
                if let Err(error) = window_state::initialize(&window.as_ref().window()) {
                    eprintln!("Window restore: {error}");
                }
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
            commit_state,
            export_backup,
            validate_backup,
            restore_backup,
            load_restore_point,
            undo_restore,
            lan_host_status,
            lan_host_start,
            lan_host_stop,
            google_tasks_status,
            google_tasks_import_secret,
            google_tasks_auth,
            google_tasks_sign_out,
            google_tasks_fetch_snapshot,
            google_tasks_apply_mutations,
            google_tasks_reset_state,
            google_tasks_update_settings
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
