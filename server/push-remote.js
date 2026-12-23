// push-remote.js — push локальных изменений на мастер + outbox.
// Не импортирует database, поэтому не создаёт циклической зависимости
// с index.js → routes/songs.js → sync-client.js → index.js.

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { correctedNow } from "./clock-offset.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// systemd может передать комментарий из EnvironmentFile как часть URL.
dotenv.config({ path: path.join(__dirname, ".env.local"), override: true });
export const INTERNET_URL = process.env.SYNC_MASTER_URL?.split(/\s+#/, 1)[0].trim().replace(/\/+$/, "");
const SYNC_API_KEY = process.env.SYNC_API_KEY;
const OUTBOX_FILE = path.join(__dirname, "push-outbox.json");
const HISTORY_FILE = path.join(__dirname, "sync-history.json");
const HISTORY_MAX = 10;

function logPushToHistory(doc) {
  let history = [];
  try { history = JSON.parse(fs.readFileSync(HISTORY_FILE, "utf8")); } catch {}
  const entry = {
    // Часы платы без батарейки отстают — поправка на разницу с мастером,
    // если она уже известна (см. clock-offset.js), иначе как есть
    timestamp: correctedNow(),
    direction: "local→site",
    added: doc.deletedAt ? [] : (history.find(e => e.added?.some(c => c._id === doc._id)) ? [] : [{ title: doc.title || doc.name || doc._id, type: doc.docType }]),
    updated: doc.deletedAt ? [] : [{ title: doc.title || doc.name || doc._id, type: doc.docType }],
    deleted: doc.deletedAt ? [{ title: doc.title || doc.name || doc._id, type: doc.docType }] : [],
    duration: 0,
  };
  // Упрощаем: всегда пишем как "обновлено" если не удалено
  if (!doc.deletedAt) { entry.updated = [{ title: doc.title || doc.name || doc._id, type: doc.docType }]; entry.added = []; }
  history.unshift(entry);
  if (history.length > HISTORY_MAX) history.splice(HISTORY_MAX);
  try { fs.writeFileSync(HISTORY_FILE, JSON.stringify(history), "utf8"); } catch {}
}

// ---------------------------------------------------------------------
// Push-функции
// ---------------------------------------------------------------------

export async function pushSongToRemote(doc) {
  const form = new FormData();
  form.append("doc", JSON.stringify(doc));

  const filename = doc.file?.filename;
  if (filename && !doc.deletedAt) {
    const filePath = path.join(__dirname, "uploads", filename);
    if (fs.existsSync(filePath)) {
      const blob = new Blob([fs.readFileSync(filePath)], {
        type: doc.file.mimetype || "application/pdf",
      });
      form.append("file", blob, filename);
    }
  }

  const res = await fetch(`${INTERNET_URL}/api/sync/push-song`, {
    method: "POST",
    headers: { Authorization: `Bearer ${SYNC_API_KEY}` },
    body: form,
    signal: AbortSignal.timeout(60_000),
  });

  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  console.log(`[sync/push] Песня запушена на мастер: ${doc._id}`);
}

export async function pushFileToRemote(filename, mimetype) {
  const filePath = path.join(__dirname, "uploads", filename);
  if (!fs.existsSync(filePath)) {
    console.warn(`[sync/push] Файл не найден локально, пропускаю: ${filename}`);
    return;
  }

  const form = new FormData();
  const blob = new Blob([fs.readFileSync(filePath)], {
    type: mimetype || "application/pdf",
  });
  form.append("file", blob, filename);
  form.append("filename", filename);

  const res = await fetch(`${INTERNET_URL}/api/sync/push-file`, {
    method: "POST",
    headers: { Authorization: `Bearer ${SYNC_API_KEY}` },
    body: form,
    signal: AbortSignal.timeout(60_000),
  });

  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  console.log(`[sync/push] Файл восстановлен на мастере: ${filename}`);
}

export async function pushStackToRemote(doc) {
  const res = await fetch(`${INTERNET_URL}/api/sync/push-stack`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${SYNC_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(doc),
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  console.log(`[sync/push] Стопка запушена на мастер: ${doc._id}`);
}

// ---------------------------------------------------------------------
// Outbox — очередь при отсутствии интернета
// ---------------------------------------------------------------------

function loadOutbox() {
  try { return JSON.parse(fs.readFileSync(OUTBOX_FILE, "utf8")); } catch { return []; }
}

function saveOutbox(entries) {
  try { fs.writeFileSync(OUTBOX_FILE, JSON.stringify(entries), "utf8"); } catch {}
}

function addToOutbox(doc) {
  const entries = loadOutbox();
  const idx = entries.findIndex((e) => e._id === doc._id);
  if (idx !== -1) entries[idx] = doc;
  else entries.push(doc);
  saveOutbox(entries);
  console.log(`[sync/outbox] Сохранено в очередь: ${doc._id} (${doc.docType})`);
}

export function hasQueuedChanges() { return loadOutbox().length > 0; }

function removeFromOutbox(doc) {
  // За время загрузки тот же документ мог измениться повторно.
  saveOutbox(loadOutbox().filter(e => e._id !== doc._id ||
    (e.updatedAt || e.deletedAt || 0) > (doc.updatedAt || doc.deletedAt || 0)));
}

// При переносе долго не работавшей платы отделяем прежнюю очередь от новых правок.
const reviewDir = path.join(__dirname, "backups", "sync-review");
export function heldVersions() {
  const file = path.join(reviewDir, "before.json");
  if (!fs.existsSync(file)) return new Map();
  return new Map(JSON.parse(fs.readFileSync(file, "utf8")).map(doc =>
    [doc._id, doc.deletedAt || doc.updatedAt || 0]));
}

export async function flushOutbox(master = new Map()) {
  const held = heldVersions();
  const entries = loadOutbox();
  if (!entries.length) return;

  console.log(`[sync/outbox] Отправляю ${entries.length} отложенных изменений на мастер...`);
  for (const doc of entries) {
    const remote = master.get(doc._id);
    // Архивируем вытесненные изменения, не подменяем ими данные сайта.
    if (remote && (remote.deletedAt || (remote.updatedAt || 0) >= (doc.deletedAt || doc.updatedAt || 0))) {
      fs.appendFileSync(OUTBOX_FILE + ".superseded", JSON.stringify(doc) + "\n", {mode:0o600});
      removeFromOutbox(doc);
      continue;
    }
    if (held.has(doc._id) && held.get(doc._id) >= (doc.deletedAt || doc.updatedAt || 0)) {
      const row = {reason:remote ? "Плата новее" : "Только на плате",
        type:doc.docType, name:doc.name || doc.title || doc._id, id:doc._id};
      fs.appendFileSync(path.join(reviewDir,"pending.jsonl"), JSON.stringify(row)+"\n", {mode:0o600});
      removeFromOutbox(doc);
      continue;
    }
    try {
      if (doc.docType === "song") await pushSongToRemote(doc);
      else if (doc.docType === "stack") await pushStackToRemote(doc);
      removeFromOutbox(doc);
      console.log(`[sync/outbox] Отправлено: ${doc._id}`);
    } catch (e) {
      console.warn(`[sync/outbox] Не удалось отправить ${doc._id}:`, e.message);
    }
  }
}

/**
 * Мгновенный push локального изменения на мастер.
 * Если нет интернета — сохраняет в outbox, отправит при следующей синхронизации (≤5 мин).
 */
export async function pushLocalChangeToRemote(doc) {
  if (!INTERNET_URL || !SYNC_API_KEY || !["song","stack"].includes(doc.docType)) return;
  try {
    if (doc.docType === "song") await pushSongToRemote(doc);
    else if (doc.docType === "stack") await pushStackToRemote(doc);
    removeFromOutbox(doc);
    logPushToHistory(doc);
  } catch (e) {
    console.warn("[sync/push] Нет связи с мастером, добавляю в очередь:", e.message);
    addToOutbox(doc);
  }
}
