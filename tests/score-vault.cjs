// npm --prefix tests run check:vault. Временный профиль, локальный сервер, без рабочей базы.
const { chromium, webkit } = require("playwright");
const { build } = require("esbuild");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
process.chdir(path.join(__dirname, ".."));
const sha = data => crypto.createHash("sha256").update(data).digest("hex");
function score(id) {
  let out = "%PDF-1.6\n%"+id+"\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    ...[1,2].map(()=>"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << >> /Contents 5 0 R >>"),
    "<< /Length 21 >>\nstream\n10 10 100 100 re f\nendstream",
  ];
  const offsets = [];
  objects.forEach((s,i)=>{ offsets.push(out.length); out+=(i+1)+" 0 obj\n"+s+"\nendobj\n"; });
  const start = out.length;
  out+="xref\n0 6\n0000000000 65535 f \n";
  for(const x of offsets) out+=String(x).padStart(10,"0")+" 00000 n \n";
  return Buffer.from(out+"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n"+start+"\n%%EOF");
}
const song = i => ({_id:"s"+i,docType:"song",name:"Песня "+i,updatedAt:1,category:"other",
  file:{filename:i+".pdf"},fileHash:sha(score(i))});
let songs=Array.from({length:166},(_,i)=>song(i));
let stacks=[{_id:"program",docType:"stack",updatedAt:1,isPublished:true,name:"Служба",
  songs:[songs[1],{...songs[2],isReserve:true}]},{_id:"draft",docType:"stack",name:"Черновик",songs:[]}];
let deleted=[], local=false, fail="", version=1, session=true, sw, reader, workerVersion=1;
const requests=[], clients={};
const production = process.env.TEST_BUILT_SW === "1";
const server=http.createServer((req,res)=>{
  const p=req.url.split("?")[0];
  const send=(type,body,code=200)=>{res.writeHead(code,{"Content-Type":type,"Cache-Control":"no-store"});res.end(body)};
  const json=value=>send("application/json",JSON.stringify(value));
  requests.push(p);
  if(p===fail)return send("text/plain","failed",503);
  if(p==="/sw.js")return send("text/javascript",Buffer.concat([sw,Buffer.from("\n//"+workerVersion)]));
  if(production && (p.startsWith("/_next/static/") || p.startsWith("/icons/") || p.startsWith("/fonts/"))) {
    const file=path.resolve(p.startsWith("/_next/")?".next/"+decodeURIComponent(p.slice(7)):"public"+decodeURIComponent(p));
    if((file.startsWith(path.resolve(".next/static")+"/")||file.startsWith(path.resolve("public")+"/")) && fs.existsSync(file) && fs.statSync(file).isFile())
      return send(file.endsWith(".js")?"text/javascript":"application/octet-stream",fs.readFileSync(file));
  }
  if(p==="/fixture")return send("text/html",'<script src="/fixture.js?v='+version+'"></script>');
  if(p==="/fixture.js")return send("text/javascript",clients[version]);
  if(p==="/api/notes-reader")return send("text/html",reader);
  if(p==="/api/auth/session")return json(session?{user:{name:"Тест",role:"певчий"},expires:new Date(Date.now()+3600000).toISOString()}:{});
  if(p==="/categories")return json({status:"ok",items:[{key:"other",name:"Другое",image:"/songs/other.jpg"}]});
  if(p==="/songs"||p==="/stacks")return json({status:"ok",docs:p==="/songs"?songs:stacks,local,deleted:p==="/songs"?deleted:[]});
  if(p.startsWith("/uploads/"))return send("application/pdf",score(path.basename(p,".pdf")));
  if(p.startsWith("/api/pdf")||p.startsWith("/songs/"))return send("application/octet-stream","binary");
  return send(req.headers.rsc?"text/x-component":"text/html","page "+p);
});
const profile=fs.mkdtempSync(path.join(os.tmpdir(),"notes-vault-"));
let ctx;
(async()=>{
  const {makeReader}=await import("../config/reader.mjs");
  reader=makeReader();
  if(production) assert.equal(sha(reader),sha(fs.readFileSync(".next/server/app/api/notes-reader.body")));
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const origin="http://127.0.0.1:"+server.address().port;
  const opts={bundle:true,write:false,define:{"self.__SW_MANIFEST":"[]","process.env.NODE_ENV":'"production"'}};
  sw=production?fs.readFileSync("public/sw.js"):Buffer.from((await build({...opts,entryPoints:["app/sw.ts"]})).outputFiles[0].contents);
  for(const id of [1,2,3]){
    clients[id]=(await build({...opts,stdin:{contents:'import * as lib from "./lib/library-cache";import * as vault from "./lib/score-vault";window.lib=lib;window.vault=vault;',resolveDir:process.cwd()},
      define:{...opts.define,"process.env":"{}","process.env.NEXT_PUBLIC_BUILD_ID":JSON.stringify("build"+id),
        "process.env.NEXT_PUBLIC_BROWSER_BACK_URL":JSON.stringify(origin),
        "process.env.NEXT_PUBLIC_READER_SHA":JSON.stringify(id===3?sha("new"):sha(reader))},
      alias:{"pdfjs-dist/build/pdf":"pdfjs-dist/build/pdf.mjs"},
    })).outputFiles[0].contents;
  }
  async function launch(){
    const custom=process.env.CHROMIUM_PATH;
    const useWebkit = process.env.TEST_WEBKIT === "1";
    ctx=await (useWebkit ? webkit : chromium).launchPersistentContext(profile,{headless:true,
      ...(useWebkit ? {executablePath:webkit.executablePath(),viewport:{width:1024,height:1366},hasTouch:true}:{}),
      ...(custom && !useWebkit?{executablePath:custom,args:["--no-sandbox","--disable-gpu","--disable-dev-shm-usage"]}:{})});
    ctx.setDefaultTimeout(45000);
    ctx.on("page",page=>{
      page.on("pageerror",e=>console.log(e.message.slice(0,200)));
      page.on("console",m=>{if(["warning","error"].includes(m.type()))console.log(m.text().slice(0,180))});
    });
    return ctx.newPage();
  }
  let p=await launch();
  const run=async()=>{requests.length=0;return p.evaluate(()=>lib.syncLibrary())};
  const uploads=()=>requests.filter(u=>u.startsWith("/uploads/"));
  await p.goto(origin+"/fixture");
  await p.evaluate(async()=>{await navigator.serviceWorker.register("/sw.js");await navigator.serviceWorker.ready});
  await p.waitForFunction(()=>navigator.serviceWorker.controller!==null);
  await p.evaluate(async()=>{
    const res=await fetch("/uploads/0.pdf");
    await (await caches.open("uploads-cache")).put("/uploads/0.pdf",res);
  });
  assert(await run());assert.equal(uploads().length,165);
  assert.equal(await p.evaluate(async()=>(await vault.activeBook()).songs.length),166);
  console.log("OK migration 1 + 165, offline catalog");
  version=2;workerVersion++;
  await p.evaluate(async()=>{const r=await navigator.serviceWorker.ready;const ready=new Promise(resolve=>navigator.serviceWorker.addEventListener("controllerchange",resolve,{once:true}));await r.update();await ready});
  await p.goto(origin+"/fixture?v="+version);fail="/songRead-local";assert(!await run());assert.equal(uploads().length,0);
  assert(!requests.includes("/api/notes-reader"));
  console.log("OK new app build + SW, page failure, zero PDF transfers");
  fail="";assert(await run());songs[1].name="Свет";songs[1].updatedAt++;
  assert(await run());assert.equal(uploads().length,0);
  await p.evaluate(async()=>{
    const old = await vault.readScore("/uploads/0.pdf");
    const bytes = new TextEncoder().encode("%PDF-1.6 broken").buffer;
    await vault.saveScore("/uploads/0.pdf","invalid",bytes).then(()=>{throw Error("bad digest")},()=>{});
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(...args){
      if(this.name==="revisions")throw new DOMException("full","QuotaExceededError");
      return put.apply(this,args);
    };
    try {
      await vault.saveScore("/uploads/0.pdf",await vault.digestScore(bytes),bytes).then(()=>{throw Error("missing quota error")},e=>{if(e.name!=="QuotaExceededError")throw e});
    } finally {IDBObjectStore.prototype.put=put}
    if(await vault.digestScore(old)!==await vault.digestScore(await vault.readScore("/uploads/0.pdf")))throw Error("rollback failed");
  });
  console.log("OK corrupted transfer and transaction rollback after simulated quota failure");
  const old=songs[3];songs[3]={...song(300),_id:old._id,updatedAt:2};
  fail="/uploads/300.pdf";assert(!await run());
  assert.equal(await p.evaluate(async()=>(await vault.activeBook()).songs.find(s=>s.id==="s3").path),"/uploads/3.pdf");
  fail="";assert(await run());assert.deepEqual(uploads(),["/uploads/300.pdf"]);
  assert(await p.evaluate(async()=>!(await vault.readScore("/uploads/3.pdf"))));
  const last=songs.pop();local=true;assert(!await run());assert.equal(uploads().length,0);
  assert.equal(await p.evaluate(async()=>(await vault.activeBook()).songs.length),166);
  local=false;deleted=[{id:last._id,deletedAt:55}];assert(await run());
  assert(await p.evaluate(async()=>!(await vault.readScore("/uploads/165.pdf"))));
  console.log("OK rename, interrupted replacement, partial Pi, confirmed deletion");
  await p.evaluate(()=>caches.delete("uploads-cache"));
  assert(await run());assert.equal(uploads().length,0);
  console.log("OK recovery of 165 PDFs from IndexedDB with zero transfers");
  version=3;await p.goto(origin+"/fixture?v="+version);fail="/api/notes-reader";assert(!await run());fail="";
  await p.evaluate(async()=>{await fetch("/api/auth/session");for(const name of await caches.keys())await caches.delete(name)});
  await ctx.close(); server.close(); server.closeAllConnections(); p=await launch();
  // Сервер уже выключен. Эмуляция Playwright в WebKit блокирует сам переход до SW.
  if(process.env.TEST_WEBKIT!=="1")await ctx.setOffline(true);
  const opened=await p.goto(origin+"/");console.log("cold",opened?.status(),opened?.fromServiceWorker(),(await p.locator("body").innerText()).slice(0,125));
  await p.getByText("Служба",{exact:false}).first().click();
  assert.equal(await p.getByText("Черновик",{exact:false}).count(),0);
  await p.getByText("Резерв",{exact:false}).waitFor();
  await p.getByText("Свет",{exact:true}).click();
  await p.locator("canvas").nth(1).waitFor();
  assert(await p.evaluate(()=>{const c=document.querySelector("canvas");return c.getContext("2d").getImageData(c.width/5,c.height*0.85,1,1).data[0]<50}));
  console.log("OK browser restart, offline, zero Cache Storage, two rendered pages and reserve");
  await p.goto(origin+"/offline-notes");
  await p.getByText("Свет",{exact:true}).waitFor();
  assert.equal(await p.getByText("Черновик",{exact:false}).count(),0);
  await p.evaluate(()=>localStorage.setItem("notes-signed-out","1"));await p.reload();
  await p.getByText("Войти",{exact:true}).waitFor();assert.equal(await p.locator(".row").count(),0);
  console.log("OK hidden drafts, signed-out reader locked");
})().catch(err=>{console.error(err.stack?.slice(0,700));process.exitCode=1}).finally(async()=>{
  await ctx?.close();server.close();server.closeAllConnections();fs.rmSync(profile,{recursive:true,force:true});
});
