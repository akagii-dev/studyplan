use crate::db;
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{collections::HashSet, io::Write, path::Path, sync::OnceLock};

const MAX_BYTES: usize = 50 * 1024 * 1024;
static SCHEMA: OnceLock<jsonschema::Validator> = OnceLock::new();

/// Version recorded in exported backups; local builds override Cargo's version at build time.
fn app_version() -> &'static str {
    option_env!("STUDYPLAN_APP_VERSION")
        .filter(|v| !v.is_empty())
        .unwrap_or(env!("CARGO_PKG_VERSION"))
}

/// The bundled backup schema. Repeated definitions are shared through `#/$defs/*` references.
pub(crate) fn raw_schema() -> &'static Value {
    static RAW: OnceLock<Value> = OnceLock::new();
    RAW.get_or_init(|| {
        serde_json::from_str(include_str!("../../src/domain/backupSchema.json"))
            .expect("bundled backup schema")
    })
}
/// Follows local `#/$defs/<name>` references (bounded, so a cycle cannot loop forever).
pub(crate) fn resolve_ref<'a>(root: &'a Value, mut node: &'a Value) -> &'a Value {
    for _ in 0..64 {
        let target = node
            .get("$ref")
            .and_then(Value::as_str)
            .and_then(|path| path.strip_prefix("#/$defs/"))
            .and_then(|name| root.get("$defs")?.get(name));
        match target {
            Some(next) => node = next,
            None => break,
        }
    }
    node
}
/// A self-contained schema for the node at `path`; `$defs` stays attached for inner references.
pub(crate) fn subschema(root: &Value, path: &[&str]) -> Value {
    let mut node = resolve_ref(root, root);
    for key in path {
        node = resolve_ref(root, &node[*key]);
    }
    let mut schema = node.clone();
    schema["$schema"] = root["$schema"].clone();
    schema["$defs"] = root["$defs"].clone();
    schema
}
fn build(schema: &Value) -> jsonschema::Validator {
    jsonschema::options()
        .should_validate_formats(true)
        .build(schema)
        .expect("valid backup schema")
}

pub fn check(file: &Value) -> Result<(), String> {
    let schema = SCHEMA.get_or_init(|| build(raw_schema()));
    if let Some(error) = schema.iter_errors(file).next() {
        return Err(format!("保存形式に合わない値があります（{}）。値を修正してください。現在のデータは変更していません。", error.instance_path()));
    }
    check_state(&file["data"])?;
    if let Some(previous) = file["data"].get("resetBackup") {
        check_state(previous)?;
    }
    Ok(())
}
/// The same accepted state must be writable, exportable and restorable.
pub fn check_data(data: &Value) -> Result<(), String> {
    check_data_known(data, 0)
}
/// `known_history`: the number of leading history items identical to ones that already
/// passed this check; only their schema is not evaluated again. Every other check covers
/// the whole state.
pub fn check_data_known(data: &Value, known_history: usize) -> Result<(), String> {
    static DATA_SCHEMAS: OnceLock<(
        jsonschema::Validator,
        jsonschema::Validator,
        jsonschema::Validator,
    )> = OnceLock::new();
    let (full, known, item) = DATA_SCHEMAS.get_or_init(|| {
        let root = raw_schema();
        let data = subschema(root, &["properties", "data"]);
        let mut light = data.clone();
        light["properties"]["history"] = json!({"type":"array"});
        let plan = subschema(root, &["properties", "data", "properties", "history", "items"]);
        (build(&data), build(&light), build(&plan))
    });
    let invalid = |path: String| {
        format!("保存形式に合わない値があります（/data{path}）。値を修正してください。現在のデータは変更していません。")
    };
    if known_history == 0 {
        if let Some(error) = full.iter_errors(data).next() {
            return Err(invalid(error.instance_path().to_string()));
        }
    } else {
        if let Some(error) = known.iter_errors(data).next() {
            return Err(invalid(error.instance_path().to_string()));
        }
        for (index, plan) in data["history"]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
            .skip(known_history)
        {
            if let Some(error) = item.iter_errors(plan).next() {
                return Err(invalid(format!(
                    "/history/{index}{}",
                    error.instance_path()
                )));
            }
        }
    }
    check_state(data)?;
    if let Some(previous) = data.get("resetBackup") {
        check_state(previous)?;
    }
    // Count the exported size without allocating the pretty-printed backup.
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Packet<'a> {
        format: &'a str,
        version: u8,
        created_at: &'a str,
        app_version: &'a str,
        data: &'a Value,
    }
    struct Counter(usize);
    impl Write for Counter {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0 += bytes.len();
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut size = Counter(0);
    let packet = Packet {
        format: "StudyPlanBackup",
        version: 1,
        created_at: "2026-09-25T00:00:00Z",
        app_version: app_version(),
        data,
    };
    serde_json::to_writer_pretty(&mut size, &packet).map_err(|e| e.to_string())?;
    if size.0 > MAX_BYTES - 32 {
        return Err("保存内容がバックアップの50MB上限を超えています。".into());
    }
    Ok(())
}
/// Old invalid data stays readable. Only editing drafts/display is allowed until repaired.
pub fn check_commit(previous: Option<&Value>, data: &Value) -> Result<(), String> {
    match check_data(data) {
        Ok(()) => Ok(()),
        Err(error) => {
            if let Some(previous) = previous.filter(|old| check_data(old).is_err()) {
                let committed = |value: &Value| {
                    let mut value = value.clone();
                    if let Some(fields) = value.as_object_mut() {
                        for key in [
                            "draft",
                            "step",
                            "theme",
                            "appearance",
                            "uiStyle",
                            "textScale",
                            "sidebarCollapsed",
                            "calendarDensity",
                            "warningExpanded",
                            "ignoredWarnings",
                        ] {
                            fields.remove(key);
                        }
                    }
                    value
                };
                if committed(previous) == committed(data) {
                    return Ok(());
                }
            }
            Err(error)
        }
    }
}
fn unique(items: &Value) -> Result<(), String> {
    let mut ids = HashSet::new();
    for item in items.as_array().ok_or("一覧の形式が不正です。")? {
        let id = item["id"].as_str().ok_or("IDがありません。")?;
        if id.is_empty() || !ids.insert(id) {
            return Err("データのIDが空か重複しています。".into());
        }
    }
    Ok(())
}
/// Draft settings may contain unfinished relationships; validate only committed cancellation entries.
fn check_class_cancellations(s: &Value) -> Result<(), String> {
    if let Some(cancellations) = s.get("classCancellations") {
        unique(cancellations)?;
        for item in cancellations.as_array().unwrap() {
            if item["id"].as_str().unwrap().trim().is_empty() {
                return Err("休講のIDを確認してください。".into());
            }
            if item["from"].as_str().unwrap() > item["to"].as_str().unwrap() {
                return Err("休講の開始日・終了日を確認してください。".into());
            }
            if let Some(class_ids) = item.get("classIds") {
                let mut ids = HashSet::new();
                for id in class_ids.as_array().unwrap() {
                    if id.as_str().unwrap().trim().is_empty() || !ids.insert(id.as_str().unwrap()) {
                        return Err("休講の対象の授業を確認してください。".into());
                    }
                }
            }
        }
    }
    Ok(())
}
fn check_settings(s: &Value) -> Result<(), String> {
    for key in ["exams", "materials", "windows", "exceptions"] {
        unique(&s[key])?;
    }
    check_class_cancellations(s)?;
    for m in s["materials"].as_array().unwrap() {
        if !s["exams"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["id"] == m["examId"])
        {
            return Err("教材に対応する試験がありません。".into());
        }
    }
    Ok(())
}
fn check_plan(plan: &Value, current: &Value) -> Result<(), String> {
    if plan.is_null() {
        return Ok(());
    }
    let settings = plan.get("settingsSnapshot").unwrap_or(current);
    check_settings(settings)?;
    unique(&plan["sessions"])?;
    for session in plan["sessions"].as_array().unwrap() {
        let start = session["start"].as_f64().unwrap();
        let end = session["end"].as_f64().unwrap();
        // Legacy progress reflection keeps fully consumed study sessions for comparison
        // and correction. They have zero count and duration; do not delete that history.
        let consumed = session["kind"] == "study" && session["count"] == 0;
        if end < start || (end == start && !consumed) {
            return Err("学習予定の開始・終了時刻が不正です。".into());
        }
        if !settings["exams"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["id"] == session["examId"])
        {
            return Err("学習予定に対応する試験がありません。".into());
        }
        if session["kind"] == "study" {
            let material = settings["materials"]
                .as_array()
                .unwrap()
                .iter()
                .find(|m| m["id"] == session["materialId"])
                .ok_or("学習予定の教材がありません。")?;
            if material["examId"] != session["examId"]
                || material["rounds"]
                    .as_array()
                    .unwrap()
                    .get(session["round"].as_u64().unwrap() as usize)
                    .is_none()
            {
                return Err("学習予定の試験・教材・周回が一致しません。".into());
            }
        }
    }
    Ok(())
}
fn check_state(data: &Value) -> Result<(), String> {
    db::validate(data)?;
    check_settings(&data["settings"])?;
    check_plan(&data["plan"], &data["settings"])?;
    for plan in data["history"].as_array().unwrap() {
        check_plan(plan, &data["settings"])?;
    }
    if !data["proposal"].is_null() {
        check_plan(&data["proposal"]["plan"], &data["settings"])?;
        if let Some(settings) = data["proposal"].get("settingsBase") {
            check_class_cancellations(settings)?;
        }
    }
    if let Some(revision) = data["draft"].get("revision") {
        check_class_cancellations(&revision["base"])?;
        check_class_cancellations(&revision["settings"])?;
    }
    Ok(())
}
pub fn parse(text: &str) -> Result<Value, String> {
    if text.len() > MAX_BYTES {
        return Err("バックアップは50MB以下のファイルを選んでください。".into());
    }
    let file: Value = serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .map_err(|_| "ファイルを読み取れません。StudyPlanのバックアップを選んでください。")?;
    check(&file)?;
    Ok(file)
}
pub fn packet(db: &Connection) -> Result<Value, String> {
    let data = db::load(db)?
        .ok_or("保存済みの学習データがありません。")?
        .data;
    let created_at: String = db
        .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')", [], |r| {
            r.get(0)
        })
        .map_err(|e| e.to_string())?;
    let file = json!({"format":"StudyPlanBackup","version":1,"createdAt":created_at,"appVersion":app_version(),"data":data});
    check(&file)?;
    Ok(file)
}
pub fn write_file(path: &Path, file: &Value) -> Result<(), String> {
    if !path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase()
        .ends_with(".studyplan.json")
    {
        return Err("ファイル名の末尾を .studyplan.json にしてください。".into());
    }
    check(file)?;
    let bytes = serde_json::to_vec_pretty(file).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_BYTES {
        return Err("データが50MBを超えるため、バックアップを書き出せません。".into());
    }
    let parent = path.parent().ok_or("保存先を選択してください。")?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent)
        .map_err(|e| format!("保存先に書き込めません。{e}"))?;
    temporary
        .write_all(&bytes)
        .and_then(|_| temporary.as_file().sync_all())
        .map_err(|e| format!("バックアップを保存できませんでした。{e}"))?;
    temporary.persist(path).map_err(|e| {
        format!("バックアップを保存できませんでした。既存ファイルは変更していません。{e}")
    })?;
    Ok(())
}
pub fn recovery(db: &Connection) -> Result<Option<Value>, String> {
    let row: Option<(String, String)> = db
        .query_row(
            "SELECT data,saved_at FROM restore_point WHERE id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    row.map(|(data, saved_at)| {
        serde_json::from_str::<Value>(&data)
            .map(|data| json!({"data":data,"savedAt":saved_at}))
            .map_err(|e| e.to_string())
    })
    .transpose()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn state() -> Value {
        json!({"settings":{"exams":[],"materials":[],"windows":[],"exceptions":[],"block":50,"rest":10,"buffer":0.2,"periods":[540]},"draft":{"numberEdits":{"test":{"text":"","base":"50"}}},"step":0,"records":[],"plan":null,"history":[],"proposal":null})
    }
    fn file() -> Value {
        json!({"format":"StudyPlanBackup","version":1,"createdAt":"2026-09-20T00:00:00.000Z","appVersion":"0.1.0","data":state()})
    }
    fn consumed_state() -> Value {
        let mut data = state();
        data["settings"]["exams"] = json!([{"id":"e","name":"試験","start":"2026-09-01","target":"2026-12-01","priority":1,"color":"#287569","reviewDays":0}]);
        data["settings"]["materials"] = json!([{"id":"m","examId":"e","name":"教材","order":1,"total":7,"rounds":[{"completed":0,"minutes":3}]}]);
        data["plan"] = json!({"id":"p","createdAt":"2026-09-20T00:00:00Z","from":"2026-09-20","sessions":[{"id":"s","date":"2026-09-21","start":540,"end":540,"examId":"e","materialId":"m","round":0,"count":0,"fixed":false,"kind":"study"}],"capacities":[],"shortfalls":[],"conflicts":[],"progressBaseline":{"records":{},"sessions":{"s":{"count":5,"end":555}},"shortfalls":{}}});
        data
    }
    #[test]
    fn shared_defs_schema_resolves_for_file_data_history_and_commute() {
        let root = raw_schema();
        assert!(root["$defs"].is_object());
        let commute = subschema(root, &["properties", "data", "properties", "settings", "properties", "commute"]);
        assert_eq!(commute["type"], "object");
        assert!(commute["$defs"].is_object() && commute["$schema"].is_string());
        let plan = subschema(root, &["properties", "data", "properties", "history", "items"]);
        assert_eq!(plan["type"], "object");
        let cyclic = json!({"$defs":{"a":{"$ref":"#/$defs/b"},"b":{"$ref":"#/$defs/a"}}});
        resolve_ref(&cyclic, &cyclic["$defs"]["a"]);

        assert!(check(&file()).is_ok());
        let mut bad = file();
        bad["data"]["settings"]["block"] = json!(-1);
        assert!(check(&bad).is_err());
        assert!(check_data(&state()).is_ok());
        let mut bad = state();
        bad["settings"]["rest"] = json!(-1);
        assert!(check_data(&bad).is_err());

        let mut data = consumed_state();
        data["history"] = json!([data["plan"].clone(), data["plan"].clone()]);
        assert!(check_data_known(&data, 0).is_ok());
        assert!(check_data_known(&data, 1).is_ok());
        data["history"][1]["sessions"][0]["count"] = json!(-1);
        assert!(check_data_known(&data, 0).is_err());
        let error = check_data_known(&data, 1).unwrap_err();
        assert!(error.contains("/data/history/1"), "{error}");
        data["history"][0]["createdAt"] = json!(5);
        data["history"][1]["sessions"][0]["count"] = json!(0);
        assert!(check_data_known(&data, 0).is_err());
        assert!(check_data_known(&data, 1).is_ok(), "known items are not re-evaluated");

        let mut data = state();
        data["settings"]["commute"] = json!({"enabled":true,"mode":"classDays","from":"2026-09-21","to":"2026-12-31","weekdays":[1,2],"outboundMinutes":30,"returnMinutes":45,"outboundStart":480,"returnStart":1080});
        assert!(db::validate(&data).is_ok());
        data["settings"]["commute"]["returnMinutes"] = json!(-1);
        assert!(db::validate(&data).is_err());
    }
    #[test]
    fn study_note_keeps_sqlite_backup_restore_legacy_and_text_boundaries() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("notes.sqlite3");
        let mut conn = db::open(&path).unwrap();
        let old = state();
        db::commit(&mut conn, 0, "old", old.clone()).unwrap();
        assert!(db::load(&conn)
            .unwrap()
            .unwrap()
            .data
            .get("studyNote")
            .is_none());
        let mut data = old.clone();
        data["studyNote"] = json!({"nextTerm":"民法・意思表示","memo":"判例を確認\n次は錯誤"});
        db::commit(&mut conn, 1, "note", data.clone()).unwrap();
        let file = parse(&packet(&conn).unwrap().to_string()).unwrap();
        assert_eq!(file["data"], data);
        let mut invalid = data.clone();
        invalid["studyNote"]["nextTerm"] = json!("a".repeat(201));
        assert!(db::commit(&mut conn, 2, "invalid", invalid).is_err());
        let mut boundary = data.clone();
        boundary["studyNote"] = json!({"nextTerm":"a".repeat(200),"memo":"あ".repeat(4000)});
        assert!(check_data(&boundary).is_ok());
        boundary["studyNote"]["memo"] = json!("あ".repeat(4001));
        assert!(check_data(&boundary).is_err());
        let mut cleared = data.clone();
        cleared["studyNote"] = json!({"nextTerm":"","memo":""});
        db::commit(&mut conn, 2, "clear", cleared).unwrap();
        db::restore(&mut conn, 3, "restore-note", file["data"].clone()).unwrap();
        drop(conn);
        let reopened = db::open(&path).unwrap();
        assert_eq!(db::load(&reopened).unwrap().unwrap().data, data);
        assert!(check_data(&old).is_ok());
    }
    #[test]
    fn class_cancellations_and_balance_intent_survive_save_backup_restore_and_reopen() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("cancellations.sqlite3");
        let mut conn = db::open(&path).unwrap();
        let mut data = consumed_state();
        data["settings"]["classCancellations"] = json!([
            {"id":"all","from":"2026-10-02","to":"2026-10-08"},
            {"id":"selected","from":"2026-10-02","to":"2026-10-02","classIds":["deleted-class"]}
        ]);
        data["plan"]["settingsSnapshot"] = data["settings"].clone();
        data["plan"]["dailyBalanceMaterialIds"] = json!(["m"]);
        data["history"] = json!([data["plan"].clone()]);
        data["proposal"] = json!({"plan":data["plan"].clone(),"basedOn":"p","reason":"平準化","unreported":[],"basis":{
            "kind":"remaining-adjustment","purpose":"balance-future","date":"2026-10-02","from":"2026-10-03","sourceFingerprint":"synthetic",
            "balanceMaterialIds":["m"],"allowLowerPriorityReduction":true,
            "targets":[{"kind":"shortfall","materialId":"m","round":0}],"summary":[],"affectedSessionIds":[]
        }});
        data["draft"]["classCancellation"] =
            json!({"id":"","from":"","to":"","range":true,"scope":"selected","classIds":[]});
        db::commit(&mut conn, 0, "class-cancellation", data.clone()).unwrap();
        let exported = packet(&conn).unwrap();
        let restored = parse(&exported.to_string()).unwrap();
        assert_eq!(restored["data"], data);
        db::restore(&mut conn, 1, "restore", restored["data"].clone()).unwrap();
        drop(conn);
        let reopened = db::open(&path).unwrap();
        assert_eq!(db::load(&reopened).unwrap().unwrap().data, data);
    }
    #[test]
    fn invalid_class_cancellations_fail_atomically_in_current_and_historical_settings() {
        let mut conn = db::open(Path::new(":memory:")).unwrap();
        db::commit(&mut conn, 0, "initial", state()).unwrap();
        for invalid in [
            json!([{"id":"off","from":"2026-10-03","to":"2026-10-02"}]),
            json!([{"id":"off","from":"2026-02-30","to":"2026-10-02"}]),
            json!([{"id":"off","from":"2026-10-02","to":"2026-10-02","classIds":[]}]),
            json!([{"id":"off","from":"2026-10-02","to":"2026-10-02","classIds":["c","c"]}]),
        ] {
            for historical in [false, true] {
                let mut data = consumed_state();
                if historical {
                    data["plan"]["settingsSnapshot"] = data["settings"].clone();
                    data["plan"]["settingsSnapshot"]["classCancellations"] = invalid.clone();
                    data["history"] = json!([data["plan"].clone()]);
                    data["plan"] = Value::Null;
                } else {
                    data["settings"]["classCancellations"] = invalid.clone();
                }
                assert!(db::commit(&mut conn, 1, "invalid", data.clone()).is_err());
                assert!(db::restore(&mut conn, 1, "invalid-restore", data).is_err());
                assert_eq!(db::load(&conn).unwrap().unwrap().data, state());
            }
        }
    }
    #[test]
    fn unfinished_revision_and_proposal_settings_keep_legacy_relationships() {
        let mut data = consumed_state();
        let mut unfinished = data["settings"].clone();
        unfinished["exams"] = json!([]);
        data["draft"]["revision"] = json!({"id":"revision","base":unfinished,"settings":unfinished,"stage":"item","topic":"material","itemId":"m","index":0});
        data["proposal"] = json!({"plan":data["plan"].clone(),"basedOn":"p","reason":"draft","unreported":[],"settingsBase":unfinished});
        assert!(check_data(&data).is_ok());
        for path in [
            ["draft", "revision", "base"],
            ["draft", "revision", "settings"],
        ] {
            let mut invalid = data.clone();
            invalid[path[0]][path[1]][path[2]]["classCancellations"] =
                json!([{"id":"off","from":"2026-10-03","to":"2026-10-02"}]);
            assert!(check_data(&invalid).is_err());
        }
        data["proposal"]["settingsBase"]["classCancellations"] =
            json!([{"id":"off","from":"2026-10-03","to":"2026-10-02"}]);
        assert!(check_data(&data).is_err());
    }
    #[test]
    fn consumed_zero_duration_sessions_survive_save_export_restore_and_reopen() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("legacy.sqlite3");
        let mut conn = db::open(&path).unwrap();
        let mut data = consumed_state();
        data["history"] = json!([data["plan"].clone()]);
        data["proposal"] =
            json!({"plan":data["plan"].clone(),"basedOn":"p","reason":"比較用","unreported":[]});
        data["resetBackup"] = consumed_state();
        // Seed an old persisted state without exercising the new commit validator.
        conn.execute(
            "INSERT INTO state(id,revision,data) VALUES(1,1,?1)",
            [data.to_string()],
        )
        .unwrap();
        let exported = packet(&conn).expect("旧消化済み予定のバックアップを拒否しない");
        assert_eq!(exported["data"], data);
        data["records"] = json!([{"id":"r","materialId":"m","round":0,"count":2,"cancelled":false,"date":"2026-09-20","createdAt":"2026-09-20T00:00:00Z","updatedAt":"2026-09-20T00:00:00Z"}]);
        db::commit(&mut conn, 1, "record", data.clone()).unwrap();
        let output = folder.path().join("kept.studyplan.json");
        write_file(&output, &packet(&conn).unwrap()).unwrap();
        let restored = parse(&std::fs::read_to_string(output).unwrap()).unwrap();
        db::restore(&mut conn, 2, "restore", restored["data"].clone()).unwrap();
        drop(conn);
        let reopened = db::open(&path).unwrap();
        assert_eq!(db::load(&reopened).unwrap().unwrap().data, data);
    }
    #[test]
    fn real_session_time_errors_still_fail_without_changing_the_database() {
        for (kind, count, end) in [
            ("study", 1, 540),
            ("study", 0, 539),
            ("review", 0, 540),
            ("review", 0, 539),
        ] {
            let mut data = consumed_state();
            data["plan"]["sessions"][0]["kind"] = kind.into();
            data["plan"]["sessions"][0]["count"] = count.into();
            data["plan"]["sessions"][0]["end"] = end.into();
            let mut conn = db::open(Path::new(":memory:")).unwrap();
            db::commit(&mut conn, 0, "initial", state()).unwrap();
            assert!(db::commit(&mut conn, 1, "invalid", data.clone()).is_err());
            assert!(db::restore(&mut conn, 1, "invalid-restore", data).is_err());
            assert_eq!(db::load(&conn).unwrap().unwrap().data, state());
        }
    }
    #[test]
    fn restart_boundary_survives_later_replanning_and_rejects_bad_date() {
        let mut data = consumed_state();
        // A later ordinary proposal advances `from` while retaining the earlier
        // explicit lower bound. Both dates are valid and intentionally ordered.
        data["plan"]["from"] = "2026-09-24".into();
        data["plan"]["allocationStart"] = "2026-09-22".into();
        data["proposal"] = json!({
            "plan": data["plan"].clone(),
            "basedOn": "p",
            "reason": "仕切り直し",
            "unreported": [],
            "basis": {"date":"2026-09-21","sourceFingerprint":"1:abc:def","kind":"restart"}
        });
        let mut conn = db::open(Path::new(":memory:")).unwrap();
        db::commit(&mut conn, 0, "replan", data.clone()).unwrap();
        let exported = packet(&conn).unwrap();
        assert_eq!(parse(&exported.to_string()).unwrap()["data"], data);
        db::restore(&mut conn, 1, "restore", exported["data"].clone()).unwrap();
        assert_eq!(db::load(&conn).unwrap().unwrap().data, data);
        let mut invalid = file();
        invalid["data"] = data;
        invalid["data"]["plan"]["allocationStart"] = "not-a-date".into();
        assert!(check(&invalid).is_err());
    }
    #[test]
    fn file_roundtrip_and_atomic_replacement() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("学習.studyplan.json");
        let mut data = file();
        write_file(&path, &data).unwrap();
        assert_eq!(
            parse(&std::fs::read_to_string(&path).unwrap()).unwrap(),
            data
        );
        data["data"]["theme"] = "sky".into();
        write_file(&path, &data).unwrap();
        assert_eq!(
            parse(&std::fs::read_to_string(&path).unwrap()).unwrap(),
            data
        );
        let mut broken = data.clone();
        broken["data"]["plan"] = "broken".into();
        assert!(write_file(&path, &broken).is_err());
        assert_eq!(
            parse(&std::fs::read_to_string(&path).unwrap()).unwrap(),
            data
        );
    }
    #[test]
    fn reject_broken_version_dates_and_references() {
        assert!(parse("{").is_err());
        let mut data = file();
        data["version"] = 2.into();
        assert!(check(&data).is_err());
        let mut data = file();
        data["createdAt"] = "wrong".into();
        assert!(check(&data).is_err());
        let mut data = file();
        data["data"]["settings"]["materials"] = json!([{"id":"m","examId":"missing","name":"教材","total":7,"order":1,"rounds":[{"completed":0,"minutes":2}]}]);
        assert!(check(&data).is_err());
    }
    #[test]
    fn first_restore_can_return_to_the_empty_app() {
        let mut conn = db::open(Path::new(":memory:")).unwrap();
        db::restore(&mut conn, 0, "first-import", state()).unwrap();
        let empty: Value =
            serde_json::from_str(include_str!("../../src/domain/initialState.json")).unwrap();
        assert_eq!(recovery(&conn).unwrap().unwrap()["data"], empty);
        let mut file = file();
        file["data"] = empty.clone();
        check(&file).unwrap();
        db::restore(&mut conn, 1, "undo-first-import", empty.clone()).unwrap();
        assert_eq!(db::load(&conn).unwrap().unwrap().data, empty);
    }
    #[test]
    fn restore_is_atomic_undoable_idempotent_and_persistent() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("study.db");
        let mut conn = db::open(&path).unwrap();
        db::commit(&mut conn, 0, "initial", state()).unwrap();
        let mut imported = state();
        imported["theme"] = "sky".into();
        db::restore(&mut conn, 1, "restore", imported.clone()).unwrap();
        assert_eq!(recovery(&conn).unwrap().unwrap()["data"], state());
        db::restore(&mut conn, 1, "restore", imported.clone()).unwrap();
        assert_eq!(db::load(&conn).unwrap().unwrap().revision, 2);
        assert!(db::restore(&mut conn, 1, "stale", state()).is_err());
        assert_eq!(recovery(&conn).unwrap().unwrap()["data"], state());
        drop(conn);
        let mut conn = db::open(&path).unwrap();
        assert_eq!(db::load(&conn).unwrap().unwrap().data, imported);
        let before = recovery(&conn).unwrap().unwrap()["data"].clone();
        db::restore(&mut conn, 2, "undo", before).unwrap();
        assert_eq!(db::load(&conn).unwrap().unwrap().data, state());
        assert_eq!(recovery(&conn).unwrap().unwrap()["data"], imported);
    }
}
