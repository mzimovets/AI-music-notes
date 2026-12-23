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
    "@/lib/song-opening":{FirstPage:React.createContext(null),preparedSong:()=>null,consumeOpening:()=>{}},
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

test("Первый лист готов до перехода, используется дважды и заменяется при обновлении файла", async t => {
  const {window}=parseHTML("<html><body></body></html>");
  global.window=window; global.document=window.document;
  global.location={href:"https://choir.test/playlist/test"};
  global.localStorage={getItem:()=>null};
  global.devicePixelRatio=2;
  window.innerWidth=1024; window.innerHeight=1366;
  let renders=0, finish, delay;
  const makePdf=()=>({getPage:async()=>({
    getViewport:({scale})=>({width:700*scale,height:1000*scale}),
    render:()=>{ renders++; return {promise:Promise.resolve()} }
  })});
  let pdf=makePdf();
  document.createElement=()=>({getContext:()=>({})});
  const shell=compile("lib/song-shell.ts",{});
  const opening=compile("lib/song-opening.ts",{
    "./song-shell":shell,
    "./client-url":{getUploadPath:f=>"/uploads/"+f},
    "./score-vault":{localSong:async id=>{
      if(id==="slow")await delay;
      return {_id:id,file:{filename:id+".pdf"}};
    }},
    "./pdf-doc-cache":{getPdfDocument:async()=>pdf,isCurrentPdf:(url,value)=>value===pdf},
    "./pdf-render-queue":{queuePageRender:(key,fn)=>fn(),isBottomDrawn:()=>true},
  });
  const pushes=[];
  const router={prefetch:()=>{},push:path=>pushes.push(path)};
  await opening.openSong(router,"one");
  const frame=opening.preparedSong("one",false);
  assert(frame.frame.canvas.width*frame.frame.canvas.height<4100000);
  assert.equal(opening.preparedSong("other",false),null);
  opening.consumeOpening(frame);
  assert.equal(opening.preparedSong("one",false),null);
  await opening.openSong(router,"one",true);
  assert.equal(opening.preparedSong("one",true).frame,frame.frame);
  assert.equal(renders,1);
  pdf=makePdf();
  assert.equal(opening.preparedSong("one",true),null);
  await opening.openSong(router,"one");
  assert.equal(renders,2);
  delay=new Promise(resolve=>{finish=resolve});
  const slow=opening.openSong(router,"slow");
  await opening.openSong(router,"two");
  finish();await slow;
  assert.equal(pushes.length,4);
  assert.equal(pushes.at(-1),"/song-local?id=two");
  const back=opening.openSong(router,"slow");
  window.dispatchEvent(new window.Event("popstate"));
  await back;
  assert.equal(pushes.length,4);
});
