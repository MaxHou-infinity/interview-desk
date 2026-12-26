import {priorPassageGaps} from "./studies.js";

export function installSourceRevisions(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS source_revisions (
      session_id TEXT PRIMARY KEY, transcript TEXT, feedback TEXT, action_source TEXT
    );
    CREATE TABLE IF NOT EXISTS passage_revisions (
      study_id TEXT NOT NULL REFERENCES studies(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL, segment INTEGER NOT NULL,
      revision TEXT NOT NULL, detached INTEGER NOT NULL DEFAULT 0, held INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(study_id,session_id,segment)
    );
    CREATE INDEX IF NOT EXISTS passages_by_source ON study_passages(session_id);
    CREATE INDEX IF NOT EXISTS revision_people_links ON session_people(person_id,session_id);
  `);
  if(!db.prepare("PRAGMA table_info(source_revisions)").all().some(r=>r.name==="action_source"))
    db.exec("ALTER TABLE source_revisions ADD COLUMN action_source TEXT");
  if(!db.prepare("PRAGMA table_info(passage_revisions)").all().some(r=>r.name==="held"))
    db.exec("ALTER TABLE passage_revisions ADD COLUMN held INTEGER NOT NULL DEFAULT 0");

  if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='passage_source_change'").get()){
    const mark=db.prepare(`INSERT INTO passage_revisions(study_id,session_id,segment,revision,held)
      VALUES(?,?,?,lower(hex(randomblob(16))),1) ON CONFLICT(study_id,session_id,segment) DO UPDATE SET held=1`);
    for(const row of priorPassageGaps(db))mark.run(row.study_id,row.session_id,row.segment);
  }
  const pause=`INSERT INTO passage_revisions(study_id,session_id,segment,revision,held)
    SELECT study_id,session_id,segment,lower(hex(randomblob(16))),1 FROM study_passages WHERE session_id=NEW.session_id
    ON CONFLICT(study_id,session_id,segment) DO UPDATE SET held=1;`;
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS passage_source_new AFTER INSERT ON source_revisions WHEN NEW.transcript IS NOT NULL BEGIN ${pause} END;
    CREATE TRIGGER IF NOT EXISTS passage_source_change AFTER UPDATE OF transcript ON source_revisions
      WHEN NEW.transcript IS NOT OLD.transcript BEGIN ${pause} END;
  `);
  const rotate=ref=>`INSERT INTO source_revisions(session_id,transcript,feedback)
    VALUES(${ref}.id,lower(hex(randomblob(16))),lower(hex(randomblob(16))))
    ON CONFLICT(session_id) DO UPDATE SET transcript=excluded.transcript,feedback=excluded.feedback;
    UPDATE feedback_threads SET held=1 WHERE session_id=${ref}.id AND held=0;`;
  const replace=`INSERT INTO passage_revisions(study_id,session_id,segment,revision)
    VALUES(NEW.study_id,NEW.session_id,NEW.segment,lower(hex(randomblob(16))))
    ON CONFLICT(study_id,session_id,segment) DO UPDATE SET revision=excluded.revision,detached=0;`;
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS source_revision_new AFTER INSERT ON sessions BEGIN ${rotate("NEW")} END;
    CREATE TRIGGER IF NOT EXISTS feedback_source_action AFTER UPDATE OF current_analysis_id ON sessions
      WHEN OLD.current_analysis_id IS NOT NEW.current_analysis_id BEGIN
      INSERT INTO source_revisions(session_id,action_source) VALUES(NEW.id,lower(hex(randomblob(16))))
        ON CONFLICT(session_id) DO UPDATE SET action_source=excluded.action_source;
      UPDATE feedback_threads SET held=1 WHERE session_id=NEW.id AND action_id IS NOT NULL AND held=0;
    END;
    CREATE TRIGGER IF NOT EXISTS source_revision_changed
      AFTER UPDATE OF original_text,date,archived_at,temporary_view,in_rollup ON sessions
      WHEN OLD.original_text IS NOT NEW.original_text OR OLD.date IS NOT NEW.date
        OR OLD.archived_at IS NOT NEW.archived_at OR OLD.temporary_view IS NOT NEW.temporary_view
        OR (OLD.in_rollup=1 AND NEW.in_rollup IS NOT 1)
      BEGIN ${rotate("NEW")} END;
    CREATE TRIGGER IF NOT EXISTS source_revision_rekey AFTER UPDATE OF id ON sessions
      WHEN OLD.id IS NOT NEW.id BEGIN ${rotate("OLD")} ${rotate("NEW")} END;
    CREATE TRIGGER IF NOT EXISTS source_revision_removed BEFORE DELETE ON sessions BEGIN
      ${rotate("OLD")}
      INSERT INTO passage_revisions(study_id,session_id,segment,revision,detached)
        SELECT study_id,session_id,segment,lower(hex(randomblob(16))),1
        FROM study_passages WHERE session_id=OLD.id
        ON CONFLICT(study_id,session_id,segment) DO UPDATE SET revision=excluded.revision,detached=1;
    END;
    CREATE TRIGGER IF NOT EXISTS passage_revision_added AFTER INSERT ON study_passages BEGIN ${replace} END;
    CREATE TRIGGER IF NOT EXISTS passage_revision_changed AFTER UPDATE ON study_passages
      WHEN OLD.role IS NOT NEW.role OR OLD.fingerprint IS NOT NEW.fingerprint
      BEGIN ${replace} END;
    CREATE TRIGGER IF NOT EXISTS passage_revision_removed AFTER DELETE ON study_passages BEGIN
      DELETE FROM passage_revisions WHERE study_id=OLD.study_id AND session_id=OLD.session_id AND segment=OLD.segment AND detached=0;
    END;
  `);

  const touch=query=>`
    INSERT INTO source_revisions(session_id,feedback) SELECT session_id,lower(hex(randomblob(16))) FROM (${query}) WHERE 1
      ON CONFLICT(session_id) DO UPDATE SET feedback=excluded.feedback;
    UPDATE feedback_threads SET held=1 WHERE held=0 AND session_id IN (${query});`;
  const linked=ref=>"SELECT "+ref+".session_id AS session_id";
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS sample_owner_add AFTER INSERT ON speaker_owners BEGIN
      UPDATE sample_slots SET held=1,revision=revision+1 WHERE state='heard' AND session_id=NEW.session_id
        AND speaker=NEW.label AND person_id IS NOT NEW.person_id;
    END;
    CREATE TRIGGER IF NOT EXISTS sample_owner_change AFTER UPDATE ON speaker_owners
      WHEN OLD.session_id IS NOT NEW.session_id OR OLD.label IS NOT NEW.label OR OLD.person_id IS NOT NEW.person_id BEGIN
      UPDATE sample_slots SET held=1,revision=revision+1 WHERE state='heard' AND
        ((session_id=OLD.session_id AND speaker=OLD.label) OR (session_id=NEW.session_id AND speaker=NEW.label));
    END;
    CREATE TRIGGER IF NOT EXISTS sample_owner_remove AFTER DELETE ON speaker_owners BEGIN
      UPDATE sample_slots SET held=1,revision=revision+1 WHERE state='heard' AND session_id=OLD.session_id AND speaker=OLD.label;
    END;
    CREATE TRIGGER IF NOT EXISTS feedback_version_title AFTER UPDATE OF title ON sessions
      WHEN OLD.title IS NOT NEW.title BEGIN ${touch("SELECT NEW.id AS session_id")} END;
    CREATE TRIGGER IF NOT EXISTS feedback_version_new_link AFTER INSERT ON session_people BEGIN ${touch(linked("NEW"))} END;
    CREATE TRIGGER IF NOT EXISTS feedback_version_lost_link AFTER DELETE ON session_people BEGIN ${touch(linked("OLD"))} END;
    CREATE TRIGGER IF NOT EXISTS feedback_version_changed_link AFTER UPDATE OF role,session_id,person_id ON session_people
      WHEN OLD.role IS NOT NEW.role OR OLD.person_id IS NOT NEW.person_id OR OLD.session_id IS NOT NEW.session_id
      BEGIN ${touch(linked("OLD")+" UNION "+linked("NEW"))} END;
    CREATE TRIGGER IF NOT EXISTS feedback_version_person AFTER UPDATE OF name,employee_id,dept_l1,dept_l2,roster_active ON people
      WHEN OLD.name IS NOT NEW.name OR OLD.employee_id IS NOT NEW.employee_id OR OLD.dept_l1 IS NOT NEW.dept_l1
        OR OLD.dept_l2 IS NOT NEW.dept_l2 OR OLD.roster_active IS NOT NEW.roster_active
      BEGIN ${touch("SELECT session_id FROM session_people WHERE person_id=NEW.id")} END;
  `);
}
