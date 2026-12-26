import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getConfig } from "./config.js";

export function getAgyStatus(cfg = getConfig()) {
  const configured = cfg.agyConfigured && Boolean(cfg.agyPath);
  const exists = configured ? fs.existsSync(cfg.agyPath) : false;
  return {
    configured: Boolean(configured && exists),
    path: cfg.agyPath || null,
    model: cfg.agyModel || "gemini-4-neon-high",
    reason: !cfg.agyPath
      ? "agy_path_empty"
      : !cfg.agyConfigured
        ? "agy_not_marked_configured"
        : !exists
          ? "agy_binary_missing"
          : "ok",
    message: !cfg.agyPath || !cfg.agyConfigured
      ? "尚未配置本地 agy。可先导入和回看文字稿，配置方法见 README。"
      : !exists
        ? `配置的 agy 路径不存在：${cfg.agyPath}`
        : "已找到本机 agy。请在调用前确认登录和使用权限。",
  };
}

export function buildAgyArgv({ model, printTimeout = "0", outputFormat = "text" }) {
  return [
    "--model", model, "--print-timeout", String(printTimeout),
    "--output-format", outputFormat, "--log-file", "run.log",
    "--print=请完整读取并执行当前目录的 task.md。所有文件名均相对当前目录。只读取本次指定的材料，只写本次指定的结果文件。标准输出仅写一句完成摘要。",
  ];
}

export function parseResolvedModel(logText = "") {
  const label = logText.match(/label\s*=\s*"([^"]+)"/i) || logText.match(/label=([^\s]+)/i);
  const modelEq = logText.match(/model\s*=\s*"([^"]+)"/i) || logText.match(/model=([^\s]+)/i);
  const notInConfig = /Model ID\s+gemini-4-neon-high\s+not in local config/i.test(logText);
  return {
    label: label?.[1] || null,
    model: modelEq?.[1] || null,
    sawNotInConfigWarning: notInConfig,
    ok: (() => {
      const l = (label?.[1] || "").toLowerCase();
      const m = (modelEq?.[1] || "").toLowerCase();
      if (l.includes("gemini 4 neon") && l.includes("high")) return true;
      if (m.includes("gemini-4-neon-high")) return true;
      if (!label && !modelEq) return null;
      return false;
    })(),
  };
}

function providerEnv(cfg) {
  const env={};
  for(const key of ["HOME","USERPROFILE","APPDATA","LOCALAPPDATA","SystemRoot","WINDIR","PATHEXT",
    "LANG","LANGUAGE","LC_ALL","LC_CTYPE","TZ","XDG_CONFIG_HOME","XDG_DATA_HOME","XDG_CACHE_HOME",
    "SSL_CERT_FILE","SSL_CERT_DIR","NODE_EXTRA_CA_CERTS","HTTP_PROXY","HTTPS_PROXY","ALL_PROXY","NO_PROXY",
    "http_proxy","https_proxy","all_proxy","no_proxy"]){
    if(process.env[key])env[key]=process.env[key];
  }
  if(process.env.PATH)env.PATH=process.env.PATH.split(path.delimiter).filter(p=>path.isAbsolute(p)
    && !p.endsWith(path.join("node_modules",".bin"))
    && ![cfg.dataDir,path.dirname(cfg.publicDir)].some(dir=>p===dir||p.startsWith(dir+path.sep))).join(path.delimiter);
  return env;
}

export async function runAgyProcess({cfg,workDir,outputName,timeoutMs=20*60*1000}) {
  const argv=buildAgyArgv({model:cfg.agyModel});
  return new Promise(resolve=>{
    let child,timeout,stop;
    let done=false,timedOut=false,stdout="",stderr="";
    const finish=result=>{
      if(done)return;
      done=true;
      clearTimeout(timeout);clearTimeout(stop);
      resolve({...result,argv,stdout,stderr});
    };
    const failed=err=>finish({ok:false,error:"spawn_failed",code:err?.code||null,
      message:"无法启动本地 agy，请检查程序位置和运行权限。"});
    try{
      child=spawn(path.resolve(cfg.agyPath),argv,{cwd:workDir,shell:false,env:providerEnv(cfg),stdio:["ignore","pipe","pipe"]});
    }catch(e){failed(e);return;}
    const max=65536;
    child.stdout.setEncoding("utf8");child.stderr.setEncoding("utf8");
    child.stdout.on("data",chunk=>{if(stdout.length<max)stdout+=chunk.slice(0,max-stdout.length);});
    child.stderr.on("data",chunk=>{if(stderr.length<max)stderr+=chunk.slice(0,max-stderr.length);});
    const late=()=>finish({ok:false,error:"timeout",message:"本地 agy 运行超时，本次结果未采用。"});
    timeout=setTimeout(()=>{
      timedOut=true;
      try{child.kill("SIGTERM");}catch{}
      stop=setTimeout(()=>{try{child.kill("SIGKILL");}catch{}late();},1000);
    },timeoutMs);
    child.on("error",err=>timedOut?late():failed(err));
    child.on("close",(code,signal)=>{
      if(timedOut)return late();
      if(code!==0||signal)return finish({ok:false,error:"nonzero_exit",code,
        message:signal?"本地 agy 运行被中断，本次结果未采用。":"本地 agy 非正常退出，本次结果未采用。"});
      finish({ok:true,code});
    });
  });
}

export function renderClarifications(list) {
  const ok = (c) => c.status === "clarified";
  const idn = list.filter((c) => ok(c) && c.category === "identity");
  const biz = list.filter((c) => ok(c) && c.category === "business");

  const lines = ["## 本场已确认的澄清（访谈人 逐条确认；优先级高于下面关于「待确认」的默认规则）", ""];
  if (idn.length) {
    lines.push("### 名称与写法（转写纠错：这些写法在本场都指同一个对象）", "");
    for (const c of idn) lines.push("- " + (c.variants && c.variants.length ? c.variants.map((v) => "`" + v + "`").join("、") : "已核对名称") + " → " + c.canonical_name);
    lines.push("", "正文里凡提到这些写法，一律写成标准名（包括事实、判断、结论、Action 和待核）；不要再把这些写法列进「待核」，也不要再写「确认前不合并」。", "");
  }
  if (biz.length) {
    lines.push("### 业务与组织事实（按这个结论写，不要再列为待核）", "");
    for (const c of biz) lines.push("- " + c.note);
    lines.push("");
  }
  return lines.join("\n");
}

export function buildAnalysisPrompt({ transcriptPath, outputPath, priorSummary = "", clarifications = [] }) {
  const templatePath = path.join(getConfig().promptsDir, "analysis-prompt-template.md");
  const template = fs.readFileSync(templatePath, "utf8");

  const values={
    TRANSCRIPT_PATH:transcriptPath, OUTPUT_PATH:outputPath,
    PRIOR_SUMMARY:priorSummary || "（暂无已进入累计的前序摘要）",
    CLARIFICATIONS:Array.isArray(clarifications) && clarifications.length ? renderClarifications(clarifications) : ""
  };
  return template.replace(/\{\{(TRANSCRIPT_PATH|OUTPUT_PATH|PRIOR_SUMMARY|CLARIFICATIONS)\}\}/g,(_,key)=>values[key]);
}
