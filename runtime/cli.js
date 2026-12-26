#!/usr/bin/env node

import { ensureDataDirs } from "./config.js";
import { openDb } from "./db.js";
import * as svc from "./services.js";
import * as an from "./analytics.js";
import * as adm from "./admin.js";

ensureDataDirs();
openDb();

const CLI_WRITE_BLOCKED = new Set([
  "import",
  "analyze",
  "commit",
  "pending-resolve",
  "roster-import",
  "temp-history",
  "promote",
  "demote",
  "archive",
  "delete",
  "backup",
  "settings",
]);

function usage() {
  console.log(`用法: node runtime/cli.js <命令> [参数]

读取:
  status
  overview [--sandbox]
  sessions [--q 关键词] [--status 状态] [--rollup 1|0] [--archived]
  session <id>
  original <id>
  analysis <id> [version]
  views <dept|person|max> [--sandbox]
  items [--q 关键词] [--type fact|judgment|action|promise] [--speaker 说话人] [--dept 部门键] [--tag 标记] [--sandbox] [--limit N]
  actions [--status open|done|dropped] [--sandbox]
  person <姓名或ID> [--sandbox]
  departments [--sandbox]
  dept <部门键> [--sandbox]
  search <关键词>
  pending
  unmatched-speakers [--sandbox]
  versions [--session <id>] [--date YYYY-MM-DD] [--after <iso>] [--before <iso>]
  roster
  history-catalog
  health
  settings
  export <sessionId> [--format md|json]

写入（调整事实或判断，不修改评分）:
  fact-update <factId> --content "..." [--by cli:local]
  judgment-update <judgmentId> --content "..." [--by cli:local]

不对 CLI 开放（请用看板界面）:
  import / analyze / commit / pending-resolve / roster-import / temp-history / promote / demote / archive / delete / backup / settings

说明:
  - 分数不可改
  - --sandbox：把历史临时查看场次按旧稿解析后临时并入计算（试算），不写库
`);
}

function argValue(args, name) {
  const i = args.indexOf(name);
  if (i >= 0 && args[i + 1]) return args[i + 1];
  return null;
}
const hasFlag = (args, name) => args.includes(name);

function out(v) {
  console.log(JSON.stringify(v, null, 2));
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (!cmd || cmd === "-h" || cmd === "--help") {
    usage();
    process.exit(0);
  }

  if (CLI_WRITE_BLOCKED.has(cmd)) {
    console.log(JSON.stringify({
      ok: false,
      error: "cli_write_not_open",
      message: "CLI 暂不开放「" + cmd + "」写入。请使用看板界面完成导入/分析/保存/花名册/待确认/历史材料。保留的 CLI 写入仅 fact-update / judgment-update。",
      command: cmd,
    }, null, 2));
    process.exit(3);
  }

  const sandbox = hasFlag(args, "--sandbox");

  switch (cmd) {
    case "status":
      out(svc.dashboardStatus());
      break;
    case "overview":
      out(an.getOverview({ sandbox }));
      break;
    case "sessions":
      out(svc.listSessions({
        q: argValue(args, "--q") || "",
        status: argValue(args, "--status") || "",
        rollup: argValue(args, "--rollup") || "",
        archived: hasFlag(args, "--archived"),
      }));
      break;
    case "session": {
      const row = svc.getSession(args[0]);
      if (!row) { console.error("not_found"); process.exit(1); }
      out(row);
      break;
    }
    case "original": {
      const text = svc.getOriginalText(args[0]);
      if (text == null) { console.error("not_found"); process.exit(1); }
      process.stdout.write(text);
      break;
    }
    case "analysis": {
      const row = svc.getAnalysisContent(args[0], args[1] ? Number(args[1]) : null);
      if (!row) { console.error("not_found"); process.exit(1); }
      if (row.content_md) process.stdout.write(row.content_md);
      else out({ id: row.id, status: row.status, error_reason: row.error_reason });
      break;
    }
    case "views": {
      const kind = args[0] || "max";
      if (!["dept", "person", "max"].includes(kind)) {
        console.error("views 需要 dept|person|max");
        process.exit(1);
      }
      if (sandbox) {
        const computed = svc.getComputedViews({ sandbox: true });
        out({ meta: computed.meta, views: computed[kind] });
      } else {
        out(svc.getRollup(kind));
      }
      break;
    }
    case "items":
      out(an.listItems({
        query: argValue(args, "--q") || "",
        type: argValue(args, "--type") || "",
        speaker: argValue(args, "--speaker") || "",
        sessionId: argValue(args, "--session") || "",
        dept: argValue(args, "--dept") || "",
        tag: argValue(args, "--tag") || "",
        sandbox,
        limit: Number(argValue(args, "--limit")) || 50,
      }));
      break;
    case "actions":
      out(an.listActions({ status: argValue(args, "--status") || "", sandbox }));
      break;
    case "person": {
      if (!args[0]) { console.error("需要姓名或人员 ID"); process.exit(1); }
      out(an.getPersonDetail(args[0], { sandbox }));
      break;
    }
    case "departments":
      out(an.listDepartments({ sandbox }));
      break;
    case "dept": {
      if (!args[0]) { console.error("需要部门键（如 产品设计/示例组）"); process.exit(1); }
      out(an.getDeptDetail(args[0], { sandbox }));
      break;
    }
    case "search":
      out(an.searchAll(args[0] || "", { sandbox: true }));
      break;
    case "pending":
      out(svc.listPending());
      break;
    case "unmatched-speakers":
      out(an.listUnmatchedSpeakers({ sandbox }));
      break;
    case "versions":
      out(svc.listVersions({
        sessionId: argValue(args, "--session") || undefined,
        date: argValue(args, "--date") || undefined,
        createdAfter: argValue(args, "--after") || undefined,
        createdBefore: argValue(args, "--before") || undefined,
      }));
      break;
    case "roster":
      out({ people: svc.listPeople(), departments: svc.listDepartments() });
      break;
    case "history-catalog":
      out(svc.listKnownHistoryCatalog());
      break;
    case "health":
      out(an.getHealth());
      break;
    case "settings":
      out(adm.getSettings());
      break;
    case "export": {
      if (!args[0]) { console.error("需要 sessionId"); process.exit(1); }
      const r = adm.exportSession(args[0], argValue(args, "--format") === "json" ? "json" : "md");
      if (!r) { console.error("not_found"); process.exit(1); }
      process.stdout.write(r.body);
      break;
    }
    case "fact-update": {
      const id = args[0];
      const content = argValue(args, "--content");
      const by = argValue(args, "--by") || "cli:local";
      if (!id || content == null) { console.error("需要 factId 与 --content"); process.exit(1); }
      const result = svc.updateFact(id, { content }, by);
      out(result);
      process.exit(result.ok ? 0 : 2);
      break;
    }
    case "judgment-update": {
      const id = args[0];
      const content = argValue(args, "--content");
      const by = argValue(args, "--by") || "cli:local";
      if (!id || content == null) { console.error("需要 judgmentId 与 --content"); process.exit(1); }
      const result = svc.updateJudgment(id, { content }, by);
      out(result);
      process.exit(result.ok ? 0 : 2);
      break;
    }
    default:
      console.error("未知命令:", cmd);
      usage();
      process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
