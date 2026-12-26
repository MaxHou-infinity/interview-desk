import {createHash} from "node:crypto";
import {constants,lstatSync,readFileSync} from "node:fs";
import {join,posix} from "node:path";
import {gzipSync} from "node:zlib";

const types={
  html:"text/html; charset=utf-8",css:"text/css; charset=utf-8",
  js:"text/javascript; charset=utf-8",svg:"image/svg+xml",
};
const styleTag=/<link rel="stylesheet" href="\/([a-zA-Z0-9_-]+\.css)"\s*\/?>/g;
const entryTag='<script type="module" src="/app.js"></script>';
const script=/^(?:app|js\/(?:views\/)?[a-zA-Z0-9_-]+)\.js$/;

const dependency=/^[ \t]*(?:import|export)\b\s*(?:[^"';\n{}]*?(?:\{[^{}'"`;]*\}\s*)?\bfrom\s*)?["'](\.{1,2}\/[-\w./]+\.js)["']/gm;

function sources(root){
  const files=new Map();
  const dirs=new Set();
  function read(name){
    const dir=posix.dirname(name);
    for(const p of [".",...(dir==="."?[]:dir==="js"?["js"]:["js","js/views"])]){
      if(dirs.has(p))continue;
      if(!lstatSync(join(root,p)).isDirectory())throw Error("静态目录不可用");
      dirs.add(p);
    }
    const filename=join(root,name);
    const stat=lstatSync(filename);
    if(!stat.isFile()||stat.nlink!==1)throw Error("静态资源必须是独立常规文件");
    const text=readFileSync(filename,{encoding:"utf8",flag:constants.O_RDONLY|constants.O_NOFOLLOW});
    if(!text.trim()||text.includes("\0"))throw Error("静态资源不是有效文本");
    files.set(name,text);
    return text;
  }
  function visit(name){
    if(!script.test(name))throw Error("模块须位于公开脚本目录");
    if(files.has(name))return;
    const text=read(name);
    for(const [,spec] of text.matchAll(dependency))visit(posix.join(posix.dirname(name),spec));
  }
  const html=read("index.html");
  if(!html.includes(entryTag))throw Error("页面缺少应用入口");
  const styles=[];
  for(const [,name] of html.matchAll(styleTag))styles.push(read(name));
  if(!styles.length||styles.length!==(html.match(/rel="stylesheet"/g)||[]).length)
    throw Error("样式须通过页面中的相对根路径声明");
  visit("app.js");
  read("interview.svg");

  const bundled=styles.join("\n");
  const hash=createHash("sha256").update("desktop-assets-1");
  for(const [path,body] of files)hash.update("\0"+path+"\0"+body);
  return {html,files,bundled,prefix:"/assets/"+hash.digest("hex")+"/"};
}

function asset(name,contents,versioned=false){
  const bytes=Buffer.from(contents);
  const gzip=versioned&&bytes.length>=1024?gzipSync(bytes,{level:4}):null;
  return {type:types[posix.extname(name).slice(1)],bytes,gzip,versioned};
}

function snapshot({html,files,bundled,prefix}){
  const paths=new Map();
  let seen=false;
  const page=html.replace(styleTag,()=>{
    if(seen)return "";
    seen=true;
    return '<link rel="stylesheet" href="'+prefix+'styles.css" />';
  }).replace(entryTag,entryTag.replace("/app.js",prefix+"app.js"));
  const head=asset("index.html",page);
  paths.set("/",head);
  paths.set("/index.html",head);
  paths.set(prefix+"styles.css",asset("styles.css",bundled,true));
  for(const [name,body] of files){
    if(name==="index.html")continue;
    if(script.test(name)){
      paths.set(prefix+name,asset(name,body,true));

      paths.set("/"+name,asset(name,'export * from "'+prefix+name+'";\n'));
    }else paths.set("/"+name,asset(name,body));
  }
  return {prefix,paths};
}

export function bootAssets(root,{live=false}={}){
  let current=snapshot(sources(root));
  return (path,encoding="")=>{
    if(live&&(path==="/"||path==="/index.html")){
      const next=sources(root);
      if(next.prefix!==current.prefix)current=snapshot(next);
    }
    const found=current.paths.get(path);
    if(!found)return null;
    const {type,bytes,gzip,versioned}=found;
    const compressed=gzip&&/(?:^|,)\s*gzip\s*(?:,|$)/i.test(encoding);
    const body=compressed?gzip:bytes;
    const headers={"Content-Type":type,"Content-Length":body.length};
    if(versioned)headers["Cache-Control"]="private, max-age=2592000, immutable";
    if(gzip)headers.Vary="Accept-Encoding";
    if(compressed)headers["Content-Encoding"]="gzip";
    return {body,headers};
  };
}
