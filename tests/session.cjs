const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { indexedDB } = require("fake-indexeddb");
const ts = require("typescript");
const { encode, decode } = require("next-auth/jwt");
const { AuthHandler } = require("../node_modules/next-auth/core/index.js");
const root = path.join(__dirname, "..");
const secret = crypto.randomUUID();
process.env.NEXTAUTH_SECRET = secret;
process.env.NEXTAUTH_URL = "https://choir.test";
global.indexedDB = indexedDB;
global.location = new URL(process.env.NEXTAUTH_URL);
function load(file, mocks={}, runtime=process) {
  const script = ts.transpileModule(fs.readFileSync(path.join(root,file),"utf8"),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}
  }).outputText;
  const exports = {};
  new Function("exports","require","process",script)(exports,id=>mocks[id]??require(id),runtime);
  return exports;
}
const policy=load("lib/session-policy.ts");
const vault=load("lib/score-vault.ts");
const day = 86400000;
const year = 365*day;

test("NextAuth продлевает полученный при входе сеанс через год",async t=>{
  let options;
  load("app/api/auth/[...nextauth]/route.ts",{
    "@/lib/session-policy":policy, "next-auth":o=>{options=o}
  });
  const start = Date.now();
  t.mock.timers.enable({apis:["Date"],now:start});
  const token=await encode({secret,token:{name:"Тест",role:"певчий"},maxAge:options.jwt.maxAge});
  t.mock.timers.tick(year);
  const result=await AuthHandler({options,req:{action:"session",method:"GET",headers:{host:"choir.test"},
    cookies:{"__Secure-next-auth.session-token":token},query:{}}});
  assert.equal(result.body.user.name,"Тест");
  assert(Date.parse(result.body.expires)>Date.now()+year);
  const cookie=result.cookies.find(c=>c.name==="__Secure-next-auth.session-token");
  assert(cookie.options.httpOnly && cookie.options.secure && cookie.options.expires.getTime()>Date.now()+year);
  assert.equal((await decode({secret,token:cookie.value})).role,"певчий");
});

test("Старая ссылка платы не выдаёт сессию, сайт отклоняет её",async t=>{
  const prior=process.env.IS_LOCAL_SERVER;
  t.after(()=>{if(prior===undefined)delete process.env.IS_LOCAL_SERVER;else process.env.IS_LOCAL_SERVER=prior});
  const route=load("app/api/auth/local-signin/route.ts");
  const url=new Request("https://choir.test/api/auth/local-signin?username=Test&redirect=https://other.test");
  process.env.IS_LOCAL_SERVER="false";
  assert.equal((await route.GET(url)).status,403);
  process.env.IS_LOCAL_SERVER="true";
  const result=await route.GET(url);
  assert.equal(result.status,303);
  assert.equal(result.headers.get("location"),"https://choir.test/");
  assert.equal(result.headers.get("set-cookie"),null);
});

test("Режим хранения подтверждается на устройстве", async()=>{
  const {deviceStorage}=load("lib/device-storage.ts");
  let persistent=false;
  const store={persisted:async()=>persistent,persist:async()=>{persistent=true;return true}};
  assert.equal(await deviceStorage(store),"standard");
  assert.equal(await deviceStorage(store,true),"persistent");
  assert.equal(await deviceStorage({persisted:async()=>false,persist:async()=>false},true),"standard");
  assert.equal(await deviceStorage(undefined),"unknown");
  assert.equal(await deviceStorage({persisted:async()=>{throw Error()}}),"unknown");
});

test("Открытие без сети через пять лет, смена роли, выход и отказ сервера",async t=>{
  t.mock.timers.enable({apis:["Date"],now:Date.now()});
  const session=role=>Response.json({user:{name:"Хор",role},expires:new Date(Date.now()+day).toISOString()});
  const pdf=new TextEncoder().encode("%PDF-1.6 test").buffer;
  const hash=await vault.digestScore(pdf);
  const url="/uploads/test.pdf";
  await vault.saveScore(url,hash,pdf);
  await vault.publishBook({categories:[],songs:[{id:"s",name:"Кант",doc:{_id:"s",name:"Кант",file:{filename:"test.pdf"}},path:url,author:"",category:"Хор"}],
    stacks:[{id:"d",name:"Черновик",published:false,entries:[]}]},new Map([[url,hash]]));
  await vault.rememberReaderSession(session("регент"));
  t.mock.timers.tick(5*year);
  await vault.rememberReaderSession(Response.json({}));
  await vault.rememberReaderSession(new Response(null,{status:503}));
  assert.equal((await vault.localSong("s")).name,"Кант");
  await vault.rememberReaderSession(session("певчий"));
  assert.equal((await vault.localSong("s")).name,"Кант");
  await vault.revokeReader();
  assert.equal(await vault.offlineAccess(),false);
  assert.equal(await vault.localSong("s"),null);
  assert.deepEqual(await vault.readScore(url),pdf);
  for (const status of [401,403]) {
    await vault.rememberReaderSession(session("певчий"));
    await vault.rememberReaderSession(new Response(null,{status}));
    assert.equal(await vault.offlineAccess(),false);
  }
});

test("Обновление платы различает отставание, локальное исправление и расхождение", async () => {
  const sha="a".repeat(40), other="b".repeat(40);
  let counts="2\t0", changed="", built=other;
  const route=load("app/api/git-update/route.ts",{
    "node:util":{promisify:()=>async (_,args)=>({stdout:{
      fetch:"", "rev-parse":args[1]==="HEAD" ? sha : counts==="0\t0" ? sha : other,
      "rev-list":counts,log:"bbbbbbb|2026-12-23|Версия",diff:changed,
    }[args[0]]})},
    "node:fs":{
      existsSync:()=>true,
      statSync:()=>({mtimeMs:Date.now()}),
      readFileSync:file=>file.endsWith(".log")?"FAILED\nerror: Ветка расходится":file.endsWith("BUILD_ID")?"123":built,
    },
    "next/server":{NextResponse:{json:value=>value}},
  },{...process,cwd:()=>"/mnt/ssd/AI-music-notes",env:{IS_LOCAL_SERVER:"true",NEXT_PUBLIC_BUILD_ID:"123"}});
  const check=()=>route.GET({nextUrl:new URL("https://choir.test/api/git-update")});
  assert.equal((await check()).hasUpdate,false);
  assert.match((await check()).note,/новее/);
  counts="0\t0";
  assert.equal((await check()).hasUpdate,false);
  assert.equal((await check()).updateError,"");
  changed="app/page.tsx";
  assert.equal((await check()).hasUpdate,true);
  built=sha;
  assert.equal((await check()).hasUpdate,false);
  counts="0\t1";
  assert.equal((await check()).hasUpdate,true);
  counts="1\t1";
  assert.equal((await check()).hasUpdate,false);
  assert.match((await check()).error,/разные изменения/);
});
