import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";

const src = fileURLToPath(new URL("../server/", import.meta.url));
const require = createRequire(import.meta.url);
const express = require("../server/node_modules/express");

// Две независимые базы в памяти. Запускаем настоящие маршруты обмена
// и клиент платы без драйверов устройств, сертификатов и рабочих баз.
test("Сайт и плата синхронизируют файлы в обе стороны и не восстанавливают удалённое", async t => {
  const root = fs.mkdtempSync(path.join(tmpdir(), "choir-replica-"));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  fs.symlinkSync(path.join(src,"../node_modules"), path.join(root,"node_modules"), "dir");
  const load = name => import(pathToFileURL(path.join(root, name)).href);
  for (const site of ["web", "pi"]) {
    const dir = path.join(root, site);
    fs.mkdirSync(path.join(dir, "uploads"), {recursive:true});
    fs.mkdirSync(path.join(dir, "routes"));
    fs.symlinkSync(path.join(src,"node_modules"),path.join(dir,"node_modules"),"dir");
    fs.writeFileSync(path.join(dir,"package.json"), '{"type":"module"}');
    for (const file of ["library-cache.js","nedb-compat.js","sync-client.js","push-remote.js","routes/sync.js"]) {
      fs.copyFileSync(path.join(src,file), path.join(dir,file));
    }
    fs.writeFileSync(path.join(dir,"index.js"), `
      import "./nedb-compat.js";
      import Datastore from "nedb";
      export const database = new Datastore({inMemoryOnly:true});
      export const io = {emit(){}};
    `);
    fs.writeFileSync(path.join(dir,"metrics-db.js"), "export const metricsDb = {insert(){}};");
    fs.writeFileSync(path.join(dir,"cert-sync.js"), "export function syncCertificate(){} export function syncCertificateIfDue(){}");
    fs.writeFileSync(path.join(dir,"clock-offset.js"), "export const correctedNow=Date.now; export function recordClockOffset(){}");
  }
  const web = (await load("web/index.js")).database;
  const pi = (await load("pi/index.js")).database;
  const find = (db,id) => new Promise((resolve,reject) =>
    db.findOne({_id:id}, (err,row) => err ? reject(err) : resolve(row)));
  const save = doc => new Promise((resolve,reject) =>
    web.update({_id:doc._id}, doc, {upsert:true}, err => err ? reject(err) : resolve()));
  const app = express();
  app.use(express.json());
  const webPdf = path.join(root, "web/uploads/a.pdf");
  const piPdf = path.join(root, "pi/uploads/a.pdf");
  let downloads = 0, broken = false;
  app.get("/uploads/a.pdf", (req,res) => {
    downloads++;
    if (broken) return res.send("обрыв");
    res.sendFile(webPdf);
  });
  app.get("/uploads/cover.jpg", (req,res) => res.sendFile(path.join(root,"web/uploads/cover.jpg")));
  (await load("web/routes/sync.js")).syncRoutes(app);
  const listener = await new Promise(resolve => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  t.after(() => listener.close());
  process.env.SYNC_MASTER_URL = "http://127.0.0.1:" + listener.address().port;
  process.env.SYNC_API_KEY = randomUUID();
  const origin = process.env.SYNC_MASTER_URL;
  fs.writeFileSync(path.join(root,"pi/.env.local"),"SYNC_MASTER_URL="+origin+" #https://sync.invalid\n");
  process.env.SYNC_MASTER_URL = origin+" #https://sync.invalid";
  const {syncFromInternet,fullReconciliation} = await load("pi/sync-client.js");
  const {pushSongToRemote, pushStackToRemote} = await load("pi/push-remote.js");
  const song = {_id:"a", name:"A", docType:"song", file:{filename:"a.pdf"}, updatedAt:Date.now()};
  const stack = {_id:"s", docType:"stack", songs:[song], updatedAt:Date.now()};
  fs.writeFileSync(webPdf,"%PDF-1.7 A");
  await save({_id:"categories",docType:"categories",updatedAt:Date.now(),items:[{image:"/uploads/cover.jpg"}]});
  fs.writeFileSync(path.join(root,"web/uploads/cover.jpg"),"cover bytes");
  await save(song);
  await save(stack);
  const queue = path.join(root,"pi/push-outbox.json");
  fs.writeFileSync(queue,JSON.stringify([{...song,updatedAt:1,name:"старое"},{...stack,updatedAt:1}]));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url,...args) => String(url).includes("/api/sync/export")
    ? new Response("",{status:503}) : originalFetch(url,...args);
  try { await syncFromInternet(); } finally { globalThis.fetch = originalFetch; }
  assert.equal(JSON.parse(fs.readFileSync(queue)).length,2);
  await syncFromInternet();
  assert.equal(fs.readFileSync(piPdf,"utf8"), "%PDF-1.7 A");
  assert.equal(JSON.parse(fs.readFileSync(queue)).length,0);
  assert.equal(fs.readFileSync(queue+".superseded","utf8").trim().split("\n").length,2);
  assert.equal(fs.readFileSync(path.join(root,"pi/uploads/cover.jpg"),"utf8"),"cover bytes");
  const review = path.join(root,"pi/backups/sync-review");
  fs.mkdirSync(review,{recursive:true});
  const held = [{...stack, _id:"onlyPi"}, {...stack, updatedAt:Date.now()+10000, name:"Новая"}];
  fs.writeFileSync(path.join(review,"before.json"), JSON.stringify(held));
  fs.writeFileSync(queue,JSON.stringify(held));
  await syncFromInternet();
  assert.equal(await find(web,"onlyPi"),null);
  assert.equal((await find(web,"s")).name,undefined);
  assert.equal(fs.readFileSync(path.join(review,"pending.jsonl"),"utf8").trim().split("\n").length,2);
  assert.equal(JSON.parse(fs.readFileSync(queue)).length,0);
  await pushSongToRemote({...song,deletedAt:1,updatedAt:1});
  await pushStackToRemote({...stack,updatedAt:1,name:"старое"});
  assert.equal((await find(web,"a")).deletedAt,undefined);
  assert.equal((await find(web,"s")).name,undefined);
  await save({...song, name:"Б", updatedAt:Date.now()});
  await syncFromInternet();
  assert.equal(downloads, 1);
  assert.equal((await find(pi,"a")).name, "Б");
  fs.writeFileSync(webPdf+".tmp","%PDF-1.7 B");
  fs.renameSync(webPdf+".tmp",webPdf);
  await save({...song, name:"В", updatedAt:Date.now()});
  broken = true;
  await syncFromInternet();
  assert.equal(fs.readFileSync(piPdf,"utf8"), "%PDF-1.7 A");
  assert.equal((await find(pi,"a")).name, "Б");
  broken = false;
  await syncFromInternet();
  assert.equal(fs.readFileSync(piPdf,"utf8"), "%PDF-1.7 B");
  assert.equal((await find(pi,"a")).name, "В");
  fs.writeFileSync(piPdf,"%PDF-1.7 C");
  await pushSongToRemote({...song,updatedAt:Date.now()});
  assert.equal(fs.readFileSync(webPdf,"utf8"), "%PDF-1.7 C");
  const deletedAt = Date.now();
  for (const doc of [song,stack]) await save({...doc,deletedAt,updatedAt:deletedAt});
  await fullReconciliation();
  await pushSongToRemote(song);
  await pushStackToRemote(stack);
  await syncFromInternet();
  for (const id of ["a","s"]) {
    assert.equal((await find(web,id)).deletedAt,deletedAt);
    assert.equal((await find(pi,id)).deletedAt,deletedAt);
  }
});
