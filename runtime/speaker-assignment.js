import {createHash} from "node:crypto";
import {parseTranscript} from "./transcript.js";
import {primarySpeaker} from "./speaker-match.js";

export const assignmentHash=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function installSpeakerAssignments(db){
  const bump=(prefix,id)=>`INSERT INTO meta(key,value) VALUES('speaker_${prefix}:'||${id},lower(hex(randomblob(16))))
    ON CONFLICT(key) DO UPDATE SET value=excluded.value;`;

  db.exec(`CREATE TRIGGER IF NOT EXISTS speaker_work_change AFTER UPDATE OF current_analysis_id ON sessions
    WHEN OLD.current_analysis_id IS NOT NEW.current_analysis_id
    BEGIN ${bump("work","NEW.id")} END;
    CREATE TRIGGER IF NOT EXISTS speaker_form_change AFTER UPDATE ON pending_confirmations
    WHEN OLD.type='speaker_assign' OR NEW.type='speaker_assign'
    BEGIN ${bump("form","OLD.id")} END;
    CREATE TRIGGER IF NOT EXISTS speaker_form_delete AFTER DELETE ON pending_confirmations
    WHEN OLD.type='speaker_assign' BEGIN ${bump("form","OLD.id")} END;`);
  for(const op of ["DELETE","UPDATE"])db.exec(`CREATE TRIGGER IF NOT EXISTS speaker_report_${op}
    AFTER ${op} ON analyses WHEN OLD.status='committed' ${op==="DELETE"?"":`AND (OLD.status IS NOT NEW.status OR
      OLD.version IS NOT NEW.version OR OLD.content_md IS NOT NEW.content_md OR OLD.session_id IS NOT NEW.session_id)`}
    BEGIN ${bump("work","OLD.session_id")} END;`);
}

export function currentSpeakers(db,{sessionId=null,label=null}={}){
  const filter=(sessionId?" AND t.session_id=$sid":"")+(label?" AND trim(t.speaker)=$label":"");
  const parts=["facts","judgments"].map(table=>`SELECT t.session_id,trim(t.speaker) AS label,t.analysis_id
     FROM ${table} t WHERE t.speaker IS NOT NULL AND t.speaker!='' AND t.origin!='clarification'
      AND coalesce(t.draft_state,'') NOT IN ('superseded','kept_previous') ${filter}`);
  const query=db.prepare(`WITH labels AS (${parts.join(" UNION ")})
    SELECT s.id,s.date,s.title,s.original_text,a.id AS analysisId,a.version AS analysisVersion,
      v.transcript AS source,m.value AS edition,json_group_array(labels.label) AS labels
    FROM labels JOIN sessions s ON s.id=labels.session_id AND s.current_analysis_id=labels.analysis_id
    JOIN analyses a ON a.id=s.current_analysis_id AND a.session_id=s.id
    LEFT JOIN source_revisions v ON v.session_id=s.id LEFT JOIN meta m ON m.key='speaker_work:'||s.id
    WHERE s.archived_at IS NULL AND s.temporary_view=0 AND s.in_rollup=1 AND a.status='committed'
      AND length(trim(a.content_md))>0 AND length(s.original_text)>0
    GROUP BY s.id ORDER BY s.date DESC,s.id`);
  const out=[];
  for(const row of query.iterate({...sessionId&&{$sid:sessionId},...label&&{$label:label}})){
    const {id,title,date,analysisId,analysisVersion,source,edition}=row;
    let segments;
    for(const name of JSON.parse(row.labels)){
      if(!name||name.length>80||!primarySpeaker(name))continue;
      segments??=parseTranscript(row.original_text).segments.filter(s=>s.speaker&&s.text.trim());
      const turns=segments.filter(s=>s.speaker===name||primarySpeaker(s.speaker)===name);
      const start=turns[0];
      if(!start)continue;
      const basis=assignmentHash([id,name,analysisId,analysisVersion,source,edition,row.original_text]);
      const mixed=new Set(turns.map(t=>t.speakerRaw||t.speaker)).size>1;
      out.push({id,date,title,analysisId,analysisVersion,label:name,rawLabel:start.speakerRaw||start.speaker,mixed,count:turns.length,
        segment:start.index,timecode:start.timecode||"",snippet:start.text.slice(0,140),basis});
    }
  }
  return out;
}
