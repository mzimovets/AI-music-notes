const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const {parseHTML} = require("linkedom");

function compile(file, imports) {
  const script=ts.transpileModule(fs.readFileSync(path.join(__dirname,"..",file),"utf8"), {
    fileName:file, compilerOptions:{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS}
  }).outputText;
  const exports={};
  new Function("exports","require",script)(exports,id=>imports[id]??require(id));
  return exports;
}

test("При быстрой смене песни запоздавший ответ не подменяет карточку", async t=>{
  const {window}=parseHTML("<html><body><main></main></body></html>");
  global.window=window;global.document=window.document;
  global.localStorage={getItem:()=>null};
  global.IS_REACT_ACT_ENVIRONMENT=true;
  const redirects=[];
  window.location={protocol:"https:",replace:url=>redirects.push(url)};
  const React=require("react");
  const {createRoot}=require("react-dom/client");
  const root=createRoot(document.querySelector("main"));
  t.after(()=>React.act(()=>root.unmount()));
  let id="first",finish;
  const doc=key=>({_id:key,name:key,file:{filename:key+".pdf"}});
  const slow=new Promise(resolve=>{finish=resolve});
  const shell=compile("lib/song-shell.ts",{});
  const router={replace:url=>redirects.push(url)};
  const {LocalSong}=compile("app/song-local/LocalSong.tsx",{
    "next/navigation":{useRouter:()=>router,useSearchParams:()=>new URLSearchParams({id})},
    "../song/[id]/SongContextProvider":{SongContextProvider:({songResponse})=>songResponse.doc.name},
    "@/lib/score-vault":{localSong:key=>key==="first"?slow:key==="missing"?null:doc(key)},
    "@/lib/song-shell":shell,
  });
  const render=async reading=>React.act(async()=>root.render(React.createElement(LocalSong,{reading})));
  await render(false);
  assert.equal(document.querySelector("main").textContent,"");
  id="second";await render(false);
  assert.equal(document.querySelector("main").textContent,"second");
  await React.act(async()=>finish(doc("first")));
  assert.equal(document.querySelector("main").textContent,"second");
  id="missing";await render(true);
  assert.deepEqual(redirects,["/songRead/missing"]);
  assert.equal(shell.songLink("x y",true),"/songRead-local?id=x%20y");
});
