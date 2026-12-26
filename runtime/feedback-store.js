export function installFeedback(db){
  db.exec(`
    CREATE TABLE IF NOT EXISTS feedback_threads (
      id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      request_hash TEXT NOT NULL, revision INTEGER NOT NULL, subject TEXT NOT NULL,
      contact TEXT NOT NULL, permission TEXT NOT NULL, next_date TEXT NOT NULL,
      stage TEXT NOT NULL, session_id TEXT, action_id TEXT, anchor TEXT,
      held INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS feedback_session ON feedback_threads(session_id);
    CREATE INDEX IF NOT EXISTS feedback_action ON feedback_threads(action_id);
    CREATE INDEX IF NOT EXISTS feedback_schedule ON feedback_threads(stage,next_date);
    CREATE TABLE IF NOT EXISTS feedback_log (
      thread_id TEXT NOT NULL REFERENCES feedback_threads(id), revision INTEGER NOT NULL,
      event TEXT NOT NULL, note TEXT NOT NULL, next_date TEXT NOT NULL, permission TEXT NOT NULL,
      created_at TEXT NOT NULL, PRIMARY KEY(thread_id,revision)
    );
  `);

  for (const [table,index,source,fields] of [
    ["sessions","session_id","id",["date","title","archived_at","temporary_view","original_text"]],
    ["actions","action_id","id",["revision","content","due","status","in_rollup","analysis_id","session_id","owner","kind","review_note"]],
    ["session_people","session_id","session_id",["role","person_id","session_id"]]
  ]){
    const hold=(version)=>`UPDATE feedback_threads SET held=1 WHERE ${index}=${version}.${source} AND held=0;`;
    db.exec(`CREATE TRIGGER IF NOT EXISTS feedback_${table}_remove AFTER DELETE ON ${table} BEGIN ${hold("OLD")} END;
      CREATE TRIGGER IF NOT EXISTS feedback_${table}_changed AFTER UPDATE OF ${fields.join(",")} ON ${table}
      WHEN ${fields.map(f=>`OLD.${f} IS NOT NEW.${f}`).join(" OR ")}
      BEGIN ${hold("OLD")} ${source!=="id"?hold("NEW"):""} END;`);
    if(source!=="id")db.exec(`CREATE TRIGGER IF NOT EXISTS feedback_${table}_added AFTER INSERT ON ${table} BEGIN ${hold("NEW")} END;`);
  }
  db.exec(`CREATE TRIGGER IF NOT EXISTS feedback_contact_changed AFTER UPDATE OF employee_id,name ON people
    WHEN NEW.employee_id IS NOT OLD.employee_id OR NEW.name IS NOT OLD.name
    BEGIN UPDATE feedback_threads SET held=1 WHERE held=0 AND session_id IN
      (SELECT session_id FROM session_people WHERE person_id=NEW.id); END;`);
}
