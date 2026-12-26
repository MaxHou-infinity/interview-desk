import fs from "node:fs";
import path from "node:path";
import {tmpdir} from "node:os";
import {randomUUID} from "node:crypto";
import {getConfig} from "./config.js";
import {getAgyStatus,parseResolvedModel,runAgyProcess} from "./agy.js";

const failure=(error,message)=>({ok:false,error,message});
const unavailable=()=>failure("unsafe_output","任务文件被替换或无法安全读取，本次结果未采用。");
const identity=(a,b)=>a&&b&&a.dev===b.dev&&a.ino===b.ino;
const stat=file=>fs.lstatSync(file,{throwIfNoEntry:false});
const blank=()=>({inputPath:null,promptPath:null,logFile:null,outputPath:null});

function readFile(file,maxBytes){
  const before=stat(file);
  if(!before)return null;
  if(!before.isFile()||before.nlink!==1||before.size>maxBytes)throw new Error("unsafe_file");
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
    const current=fs.fstatSync(fd);
    if(!identity(before,current)||!current.isFile()||current.nlink!==1||current.size!==before.size)throw new Error("unsafe_file");
    const content=fs.readFileSync(fd);
    const after=fs.fstatSync(fd);
    if(content.length!==current.size||after.nlink!==1||after.mtimeMs!==current.mtimeMs)throw new Error("changed");
    return content.toString("utf8");
  }finally{fs.closeSync(fd);}
}

function archive(cfg,kind,targets,contents){
  const paths=blank(),created=[];
  try{
    for(const [key,content] of Object.entries(contents)){
      const target=targets[key];
      if(content==null||!target)continue;
      const dir=key==="logFile"?cfg.logsDir:path.join(cfg.filesDir,kind==="insights"?"insights":
        key==="promptPath"?"prompts":"analyses");
      const parent=path.join(fs.realpathSync(cfg.dataDir),path.relative(cfg.dataDir,dir));
      if(path.dirname(target)!==dir||fs.realpathSync(dir)!==parent)throw new Error("archive_path");
      let dest=target,fd;
      try{fd=fs.openSync(dest,"wx",0o600);}
      catch(e){
        if(e.code!=="EEXIST")throw e;
        const {name,ext}=path.parse(dest);
        dest=path.join(dir,name+"-"+randomUUID()+ext);
        fd=fs.openSync(dest,"wx",0o600);
      }
      try{
        created.push([dest,fs.fstatSync(fd)]);
        fs.writeFileSync(fd,content,"utf8");
      }finally{fs.closeSync(fd);}
      paths[key]=dest;
    }
    return paths;
  }catch(e){
    for(const [file,initial] of created){
      try{if(identity(initial,stat(file)))fs.unlinkSync(file);}catch{}
    }
    throw e;
  }
}

function cleanup(dir,initial,names){
  try{
    if(!identity(initial,stat(dir)))return;

    for(const name of names)try{fs.unlinkSync(path.join(dir,name));}catch{}
    fs.rmdirSync(dir);
  }catch{}
}

export async function runModelTask({kind,sourceText,renderPrompt,archives={},beforeDispatch,timeoutMs}={}){
  const names={inputPath:"input.txt",outputPath:kind==="insights"?"output.json":"output.md"};
  const result={...blank(),ok:false};
  let dir,initial;
  try{
    const cfg=getConfig();
    if(!["analysis","insights"].includes(kind)||typeof sourceText!=="string"||!sourceText.trim())
      return {...result,...failure("invalid_input","请核对本次授权材料。")};
    if(!getAgyStatus(cfg).configured)return {...result,...failure("agy_not_configured","本地 agy 尚未配置。")};
    const prompt=renderPrompt({...names});
    if(typeof prompt!=="string"||!prompt.trim())throw new Error("empty_prompt");
    dir=fs.mkdtempSync(path.join(tmpdir(),"cdd-task-"));
    initial=stat(dir);
    fs.chmodSync(dir,0o700);
    const file=name=>path.join(dir,name);
    const files=[[names.inputPath,sourceText],["task.md",prompt]];
    for(const [name,text] of files)fs.writeFileSync(file(name),text,{flag:"wx",mode:0o600});
    if(beforeDispatch){
      let ready=false;
      try{ready=beforeDispatch()===true;}catch{}
      if(!ready)return {...result,...failure("stale_evidence","分析前材料已变化，请重新核对。")};
    }
    const run=await runAgyProcess({cfg,workDir:dir,outputName:names.outputPath,timeoutMs});
    Object.assign(result,{code:run.code,argv:run.argv});
    let log,output;
    try{
      if(!identity(initial,stat(dir)))throw new Error("changed_directory");
      for(const [name,text] of files)if(readFile(file(name),Buffer.byteLength(text))!==text)throw new Error("changed_source");
      log=readFile(file("run.log"),16*1024*1024);
      if(run.ok)output=readFile(file(names.outputPath),32*1024*1024);
    }catch{return {...result,...unavailable()};}
    result.resolved=parseResolvedModel([log,run.stderr,run.stdout].join("\n"));
    let problem;
    if(!run.ok)problem=failure(run.error,run.message);
    else if(result.resolved.ok===false)problem=failure("model_mismatch","模型标识与预期不符，本次结果未采用。");
    else if(!output?.trim()||(kind==="analysis"&&output.trim().length<40))
      problem=failure("incomplete_output","本次没有生成完整的新文件，未采用任何旧结果。");
    try{
      Object.assign(result,archive(cfg,kind,archives,{logFile:log,promptPath:prompt,
        inputPath:kind==="insights"?sourceText:null,outputPath:problem?null:output}));
    }catch{return {...result,...failure("archive_failed","无法安全保存本次任务，请核对本机存储空间与目录权限。")};}
    return problem?{...result,...problem}:{...result,ok:true,output};
  }catch{return {...result,...failure("task_failed","本地任务未能完成，请核对目录权限、模板及程序配置。")};}
  finally{if(dir)cleanup(dir,initial,["task.md",names.inputPath,names.outputPath,"run.log"]);}
}
