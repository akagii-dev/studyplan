use crate::{backup, database::Database, db};
use serde_json::{json, Value};

fn expected(params: &Value) -> Result<i64, String> {
    params["expected"]
        .as_i64()
        .filter(|value| *value >= 0)
        .ok_or_else(|| "保存版数が不正です。".into())
}

fn request_id(params: &Value) -> Result<&str, String> {
    params["requestId"]
        .as_str()
        .filter(|value| !value.is_empty() && value.len() <= 200)
        .ok_or_else(|| "操作IDが不正です。".into())
}

fn text(params: &Value) -> Result<&str, String> {
    params["text"]
        .as_str()
        .ok_or_else(|| "バックアップ本文がありません。".into())
}

pub(crate) fn dispatch(database: &Database, method: &str, params: &Value) -> Result<Value, String> {
    match method {
        "load_state" => database.with(|conn| {
            db::load(conn).and_then(|data| serde_json::to_value(data).map_err(|e| e.to_string()))
        }),
        "revision" => database.with(|conn| Ok(json!(db::revision(conn)?))),
        "commit_state" => {
            let data = params.get("data").ok_or("保存内容がありません。")?.clone();
            let result = database
                .with(|conn| db::commit(conn, expected(params)?, request_id(params)?, data))?;
            serde_json::to_value(result).map_err(|e| e.to_string())
        }
        "export_backup" => database.with(|conn| backup::packet(conn)),
        "validate_backup" => backup::parse(text(params)?).map(|_| Value::Null),
        "load_restore_point" => database
            .with(|conn| backup::recovery(conn))
            .and_then(|value| serde_json::to_value(value).map_err(|e| e.to_string())),
        "restore_backup" => {
            let file = backup::parse(text(params)?)?;
            let result = database.with(|conn| {
                db::restore(
                    conn,
                    expected(params)?,
                    request_id(params)?,
                    file["data"].clone(),
                )
            })?;
            serde_json::to_value(result).map_err(|e| e.to_string())
        }
        "undo_restore" => {
            let result = database.with(|conn| {
                let previous = backup::recovery(conn)?.ok_or("復元前のデータがありません。")?;
                db::restore(
                    conn,
                    expected(params)?,
                    request_id(params)?,
                    previous["data"].clone(),
                )
            })?;
            serde_json::to_value(result).map_err(|e| e.to_string())
        }
        _ => Err("対応していない保存操作です。".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bridge_uses_existing_commit_backup_and_restore_contracts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("studyplan.sqlite3");
        let database = Database::new(Ok(path));
        let state: Value =
            serde_json::from_str(include_str!("../../src/domain/initialState.json")).unwrap();
        let params = json!({"expected":0,"requestId":"seed","data":state});
        let first = dispatch(&database, "commit_state", &params).unwrap();
        assert_eq!(first["revision"], 1);
        assert_eq!(dispatch(&database, "revision", &Value::Null).unwrap(), 1);
        assert_eq!(
            dispatch(&database, "load_state", &Value::Null).unwrap(),
            first
        );
        let packet = dispatch(&database, "export_backup", &Value::Null).unwrap();
        dispatch(
            &database,
            "validate_backup",
            &json!({"text":packet.to_string()}),
        )
        .unwrap();
        let restored = dispatch(
            &database,
            "restore_backup",
            &json!({"expected":1,"requestId":"restore","text":packet.to_string()}),
        )
        .unwrap();
        assert_eq!(restored["revision"], 2);
        assert_eq!(
            dispatch(&database, "load_restore_point", &Value::Null).unwrap()["data"],
            first["data"]
        );
        let undone = dispatch(
            &database,
            "undo_restore",
            &json!({"expected":2,"requestId":"undo"}),
        )
        .unwrap();
        assert_eq!(undone["revision"], 3);
        assert_eq!(undone["data"], first["data"]);
    }
}
