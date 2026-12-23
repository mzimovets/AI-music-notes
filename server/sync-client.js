// Сервис синхронизации для ЛОКАЛЬНОГО сервера.
// Запускается только когда IS_LOCAL_SERVER=true в .env.local.
// Каждые 5 минут тянет изменения с интернет-сервера через /api/sync/export.

import fs from "fs";
import { networkInterfaces } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { fileDigest } from "./library-cache.js";
import path from "path";
import { syncCertificate, syncCertificateIfDue } from "./cert-sync.js";
import { fileURLToPath } from "url";
import { database, io } from "./index.js";
import { metricsDb } from "./metrics-db.js";
import dotenv from "dotenv";
const __envDir2 = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__envDir2, ".env.local"), override: true });
import {
  pushSongToRemote,
  pushFileToRemote,
  pushStackToRemote,
  flushOutbox, hasQueuedChanges, heldVersions, INTERNET_URL,
} from "./push-remote.js";
import { recordClockOffset } from "./clock-offset.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const SYNC_API_KEY = process.env.SYNC_API_KEY;
const SYNC_INTERVAL_MS = 5 * 60 * 1000; // 5 минут
const STATE_FILE = path.join(__dirname, "sync-state.json");
const HISTORY_FILE = path.join(__dirname, "sync-history.json");
const HISTORY_MAX = 10;

function loadHistory() {
  try { return JSON.parse(fs.readFileSync(HISTORY_FILE, "utf8")); } catch { return []; }
}

function saveHistory(entry) {
  const history = loadHistory();
  history.unshift(entry);
  if (history.length > HISTORY_MAX) history.splice(HISTORY_MAX);
  try { fs.writeFileSync(HISTORY_FILE, JSON.stringify(history), "utf8"); } catch {}
}

function getLastSyncTimestamp() {
  try {
    const state = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    return state.verifiedCovers ? state.timestamp || 0 : 0;
  } catch {
    return 0;
  }
}

function saveLastSyncTimestamp(ts) {
  fs.writeFileSync(STATE_FILE, JSON.stringify({ timestamp: ts, verifiedCovers: true }), "utf8");
}

async function downloadFile(filename, expected) {
  if (path.basename(filename) !== filename || expected === null) return false;
  const dest = path.join(__dirname, "uploads", filename);
  const tmp = dest + "." + randomUUID() + ".part";
  const url = `${INTERNET_URL}/uploads/${encodeURIComponent(filename)}`;
  try {
    if (expected && await fileDigest(filename) === expected) return true;
    const res = await fetch(url, { signal: AbortSignal.timeout(120_000), cache: "no-store" });
    if (res.status !== 200 || res.redirected) return false;
    const buffer = Buffer.from(await res.arrayBuffer());
    if (!buffer.length || (expected && createHash("sha256").update(buffer).digest("hex") !== expected)) return false;
    await fs.promises.writeFile(tmp, buffer);
    await fs.promises.rename(tmp, dest);
    return true;
  } catch (e) {
    console.warn("[sync] Оставляем старый файл:", filename, e.message);
    return false;
  } finally {
    await fs.promises.unlink(tmp).catch(() => {});
  }
}

function dbUpdate(query, update) {
  return new Promise(resolve =>
    database.update(query, update, { upsert: true }, err => resolve(!err)),
  );
}

function dbFind(query) {
  return new Promise((resolve) =>
    database.find(query, (err, docs) => resolve(err ? [] : docs)),
  );
}

function dbFindOne(query) {
  return new Promise((resolve) =>
    database.findOne(query, (err, doc) => resolve(err ? null : doc)),
  );
}

function dbCount(query) {
  return new Promise((resolve) =>
    database.count(query, (err, n) => resolve(err ? 0 : n)),
  );
}

// ---------------------------------------------------------------------
// Метрики синхронизации
// ---------------------------------------------------------------------

/**
 * Вычисляет статистику по массиву числовых значений.
 * Возвращает count / avg / median / p95 / min / max (все в мс).
 */
function calcStats(values) {
  if (!values.length) {
    return { count: 0, avgMs: 0, medianMs: 0, p95Ms: 0, minMs: 0, maxMs: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    count: sorted.length,
    avgMs: Math.round(sum / sorted.length),
    medianMs: sorted[Math.floor(sorted.length / 2)],
    p95Ms: sorted[Math.floor(sorted.length * 0.95)],
    minMs: sorted[0],
    maxMs: sorted[sorted.length - 1],
  };
}

/**
 * Сохраняет запись метрики в sync_metrics.db.
 * Не блокирует основной поток — ошибки только логируются.
 */
function saveMetric(doc) {
  const record = {
    ...doc,
    _id: `${doc.type}_${Date.now()}`,
    createdAt: Date.now(),
  };
  metricsDb.insert(record, (err) => {
    if (err) console.warn("[metrics] Не удалось сохранить метрику:", err.message);
    else console.log(`[metrics] Сохранена метрика: ${record.type} @ ${new Date(record.timestamp).toISOString()}`);
  });
}

// Полная сверка: находит локальные записи, которых нет на мастере, и пушит их.
// Запускается раз в сутки — закрывает случаи hard-delete на мастере
// и записей, созданных напрямую на локальном сервере.
export async function fullReconciliation() {
  if (!INTERNET_URL || !SYNC_API_KEY || !getLastSyncTimestamp() || running) return;

  console.log("[sync/reconcile] Запуск полной сверки с мастером...");

  let remoteIds;
  try {
    const res = await fetch(`${INTERNET_URL}/api/sync/ids`, {
      headers: { Authorization: `Bearer ${SYNC_API_KEY}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    remoteIds = await res.json();
  } catch (e) {
    console.error(
      "[sync/reconcile] Не удалось получить ID с мастера:",
      e.message,
    );
    return;
  }

  const held = heldVersions();
  const remoteSongSet = new Set(remoteIds.songIds);
  const remoteStackSet = new Set(remoteIds.stackIds);
  const songsWithMissingFiles = remoteIds.songsWithMissingFiles || [];

  // --- Songs: push missing records ---
  const localSongs = await dbFind({
    docType: "song",
    deletedAt: { $exists: false },
  });
  let pushedSongs = 0;
  for (const doc of localSongs) {
    if (!held.has(doc._id) && !remoteSongSet.has(doc._id)) {
      try {
        await pushSongToRemote(doc);
        pushedSongs++;
      } catch (e) {
        console.warn(
          `[sync/reconcile] Не удалось запушить песню ${doc._id}:`,
          e.message,
        );
      }
    }
  }

  // --- Songs: restore files missing on remote disk ---
  let restoredFiles = 0;
  if (songsWithMissingFiles.length) {
    console.log(
      `[sync/reconcile] На мастере отсутствует ${songsWithMissingFiles.length} файл(ов), восстанавливаю...`,
    );
    for (const { _id, filename, mimetype } of songsWithMissingFiles) {
      if (held.has(_id)) continue;
      try {
        await pushFileToRemote(filename, mimetype);
        restoredFiles++;
      } catch (e) {
        console.warn(
          `[sync/reconcile] Не удалось восстановить файл ${filename} (${_id}):`,
          e.message,
        );
      }
    }
  }

  // --- Stacks: push missing records ---
  const localStacks = await dbFind({
    docType: "stack",
    deletedAt: { $exists: false },
  });
  let pushedStacks = 0;
  for (const doc of localStacks) {
    if (!held.has(doc._id) && !remoteStackSet.has(doc._id)) {
      try {
        await pushStackToRemote(doc);
        pushedStacks++;
      } catch (e) {
        console.warn(
          `[sync/reconcile] Не удалось запушить стопку ${doc._id}:`,
          e.message,
        );
      }
    }
  }

  console.log(
    `[sync/reconcile] Готово: запушено ${pushedSongs} песен, ${pushedStacks} стопок,` +
      ` восстановлено файлов: ${restoredFiles}`,
  );
}

// ---------------------------------------------------------------------

let running;
export function syncFromInternet() {
  return running ??= pullChanges().finally(() => { running = undefined; });
}

async function pullChanges() {
  console.log(
    "[sync] Проверяю обновления на интернет-сервере...",
    INTERNET_URL,
  );
  if (!INTERNET_URL || !SYNC_API_KEY) {
    console.warn(
      "[sync] SYNC_MASTER_URL или SYNC_API_KEY не заданы, пропускаю",
    );
    return;
  }

  const since = hasQueuedChanges() ? 0 : getLastSyncTimestamp();
  console.log(
    `[sync] Старт синхронизации (since: ${new Date(since).toISOString()})`,
  );

  // Читаем ответ как текст, чтобы измерить реальный размер дельты в байтах
  // (Метрика №3 — Bandwidth Efficiency)
  let data;
  let deltaBytes = 0;
  const syncStartTs = Date.now();

  try {
    const res = await fetch(`${INTERNET_URL}/api/sync/export?since=${since}`, {
      headers: { Authorization: `Bearer ${SYNC_API_KEY}` },
      redirect: "error",
      signal: AbortSignal.timeout(300_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const headersMs = Date.now() - syncStartTs;
    const responseText = await res.text();
    deltaBytes = Buffer.byteLength(responseText, "utf8");
    data = JSON.parse(responseText);
    console.log("[sync] Каталог получен", {headersMs, totalMs:Date.now()-syncStartTs,
      bytes:deltaBytes, encoding:res.headers.get("content-encoding") || "identity"});
  } catch (e) {
    console.error("[sync] Не удалось получить данные с мастера:", e.message);
    return;
  }

  const {
    timestamp,
    songs = [],
    stacks = [],
    categories = null,
    deletedSongIds = [],
    deletedStackIds = [],
  } = data;

  if (!Number.isFinite(timestamp) || !Array.isArray(data.songs) || !Array.isArray(data.stacks)
      || !Array.isArray(data.deleted)) {
    console.warn("[sync] Неполный ответ мастера, очередь сохранена");
    return false;
  }
  // Перед отправкой старой очереди учитываем версии, уже имеющиеся на сайте.
  await flushOutbox(new Map([...songs, ...stacks, ...data.deleted].map(d => [d._id, d])));

  // ----- Метрика №2: Sync Lag -----
  // lag = время между updatedAt записи на мастере и моментом получения её репликой
  const receiveTs = Date.now();
  const lagValues = [...songs, ...stacks]
    .filter((d) => d.updatedAt && d.updatedAt > 0)
    .map((d) => receiveTs - d.updatedAt)
    .filter((lag) => lag >= 0); // отрицательные — аномалия расхождения часов

  const lagStats = calcStats(lagValues);

  // Track changes for history
  const changeAdded = [];
  const changeUpdated = [];
  const changeDeleted = [];

  let complete = !hasQueuedChanges();
  // Upsert songs — determine added vs updated
  for (const song of songs) {
    const existing = await dbFindOne({ _id: song._id });
    if ((existing?.updatedAt || 0) > (song.updatedAt || 0) || existing?.deletedAt >= (song.updatedAt || 0)) continue;
    if (song.file?.filename && !(await downloadFile(song.file.filename, song.fileHash))) {
      complete = false;
      continue;
    }
    delete song.fileHash;
    if (!(await dbUpdate({ _id: song._id }, song))) complete = false;
    const title = song.title || song.name || song._id;
    // Та же метка времени — значит запись пришла повторно, а содержимое
    // прежнее. В журнал такое писать нельзя: человек видит «изменились
    // песни», которых никто не трогал, и перестаёт журналу верить.
    // Повторы случаются, когда отметка последней синхронизации сбилась
    // назад, и мастер заново присылает всё, что менялось с той поры
    if (!existing) changeAdded.push({ title, type: "song" });
    else if (existing.updatedAt !== song.updatedAt) changeUpdated.push({ title, type: "song" });
  }

  // Upsert stacks
  for (const stack of stacks) {
    const existing = await dbFindOne({ _id: stack._id });
    if ((existing?.updatedAt || 0) > (stack.updatedAt || 0) || existing?.deletedAt >= (stack.updatedAt || 0)) continue;
    if (!(await dbUpdate({ _id: stack._id }, stack))) complete = false;
    const title = stack.title || stack.name || stack._id;
    if (!existing) changeAdded.push({ title, type: "stack" });
    else if (existing.updatedAt !== stack.updatedAt) changeUpdated.push({ title, type: "stack" });
  }

  if (categories?._id) {
    const current = await dbFindOne({ _id: categories._id });
    if (!current || (current.updatedAt || 0) <= (categories.updatedAt || 0)) {
      let ready = true;
      for (const {image} of categories.items || []) {
        if (!image?.startsWith("/uploads/")) continue;
        const hash = data.coverHashes?.[image];
        if (!hash || !(await downloadFile(image.slice(9), hash))) ready = false;
      }
      if (!ready || !(await dbUpdate({ _id: categories._id }, categories))) complete = false;
      else if (current?.updatedAt !== categories.updatedAt) io.emit("library-changed");
    }
  }

  // Даже если на плате самой записи уже нет, подтверждение нужно iPad.
  const markers = new Map((data.deleted ?? []).map(d => [d._id, d.deletedAt]));
  for (const [docType, ids] of [["song", deletedSongIds], ["stack", deletedStackIds]]) {
    for (const id of ids) {
      const doc = await dbFindOne({ _id: id });
      const deletedAt = markers.get(id) || timestamp;
      if (doc?.deletedAt === deletedAt || doc?.updatedAt > deletedAt) continue;
      const marker = { _id: id, docType, deletedAt, updatedAt: deletedAt, compacted: true };
      if (!(await dbUpdate({ _id: id }, marker))) { complete = false; continue; }
      changeDeleted.push({ title: doc?.name || id, type: docType });
    }
  }

  // Повторить дельту, если данные или файлы не удалось записать.
  if (complete) saveLastSyncTimestamp(timestamp);
  // Мастер только что прислал точное время — заодно узнаём, насколько
  // разошлись часы платы, чтобы честно датировать местные события (см.
  // логику ниже и logPushToHistory в push-remote.js)
  recordClockOffset(timestamp);

  // Save history entry if anything changed
  if (changeAdded.length || changeUpdated.length || changeDeleted.length) {
    saveHistory({
      // Метка мастера, а не своя: часы платы без батарейки отстают (см.
      // TODO.md, пункт 3) — список в приложении показывал бы неверные даты
      timestamp,
      direction: "site→local",
      added: changeAdded,
      updated: changeUpdated,
      deleted: changeDeleted,
      duration: Date.now() - syncStartTs,
    });

    // Уведомляем все подключённые браузеры: нужно обновить SW-кеш
    try {
      io.emit("db-synced", {
        added: changeAdded.length,
        updated: changeUpdated.length,
        deleted: changeDeleted.length,
      });
      console.log(`[sync] Socket db-synced отправлен клиентам`);
    } catch (e) {
      console.warn("[sync] Не удалось отправить db-synced:", e.message);
    }
  }

  // ----- Метрика №3: Bandwidth Efficiency -----
  // Сравниваем размер дельты с гипотетическим полным экспортом.
  // totalLocalRecords — количество живых записей после применения дельты.
  const totalLocalRecords = await dbCount({
    docType: { $in: ["song", "stack"] },
    deletedAt: { $exists: false },
  });
  const deltaRecords =
    songs.length + stacks.length + deletedSongIds.length + deletedStackIds.length;

  // reductionRatio: 1.0 = нет изменений, 0.0 = изменилось всё
  const reductionRatio =
    totalLocalRecords > 0
      ? Math.max(0, 1 - deltaRecords / totalLocalRecords)
      : 0;

  // ----- Сохраняем метрики в sync_metrics.db -----
  saveMetric({
    type: "delta_sync",
    timestamp: syncStartTs,
    since,
    durationMs: Date.now() - syncStartTs,

    // Метрика №2 — задержка распространения изменений
    lag: lagStats,

    // Метрика №3 — эффективность полосы пропускания
    bandwidth: {
      deltaBytes,
      deltaRecords,
      totalLocalRecords,
      reductionRatio: parseFloat(reductionRatio.toFixed(4)),
    },
  });

  const lagInfo =
    lagStats.count > 0
      ? `lag avg=${lagStats.avgMs}ms median=${lagStats.medianMs}ms p95=${lagStats.p95Ms}ms`
      : "lag=n/a (нет изменений)";

  console.log(
    `[sync] ${complete ? "Сверка завершена" : "Сверка неполная"}: +${songs.length} песен, +${stacks.length} стопок,` +
      ` удалено: ${deletedSongIds.length + deletedStackIds.length}` +
      ` | ${deltaBytes} байт (reduction=${(reductionRatio * 100).toFixed(1)}%)` +
      ` | ${lagInfo}`,
  );

  // Синхронизация удалась — значит интернет есть прямо сейчас. Лучшего повода
  // проверить сертификат не будет: плата почти всё время без сети, и проверка
  // по расписанию легко приходится на глухое время
  syncCertificateIfDue();
  return complete;
}

// Внешний адаптер обслуживается wpa_supplicant. Не трогаем работающую
// связь, точку доступа wlan0 и проводную сеть планшетов.
function watchUplink() {
  const run = promisify(execFile);
  const wpa = async command => (await run("sudo", ["-n", "wpa_cli", "-i", "wlan1", command],
    { timeout: 5000 })).stdout;
  let missed = 0;
  let warned = false;
  setInterval(async () => {
    const online = networkInterfaces().wlan1?.some(a => a.family === "IPv4" && !a.address.startsWith("169.254."));
    if (online) {
      if (missed) syncFromInternet().catch(e => console.warn("[sync]", e.message));
      missed = 0;
      return;
    }
    if (++missed % 4 || !fs.existsSync("/sys/class/net/wlan1")) return;
    try {
      if (/^wpa_state=(SCANNING|INACTIVE|DISCONNECTED)$/m.test(await wpa("status"))) {
        await wpa("reassociate");
      }
    } catch {
      if (!warned) console.warn("[sync] Недоступно автоматическое переподключение wlan1");
      warned = true;
    }
  }, 15000);
}

export function startSyncScheduler() {
  if (process.env.IS_LOCAL_SERVER !== "true") return;
  if (process.platform === "linux") watchUplink();

  console.log("[sync] Локальный сервер: запускаю планировщик синхронизации");

  // Гарантируем что папка uploads существует
  const uploadsDir = path.join(__dirname, "uploads");
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
    console.log("[sync] Создана папка uploads");
  }

  // Первый запуск — после небольшой задержки, чтобы БД успела подняться
  setTimeout(async () => {
    // Проверяем нужна ли полная синхронизация:
    // 1. Меньше 10 песен — база пустая после восстановления
    // 2. Есть песни в БД, но папка uploads пустая — файлы не скачались
    // docType, а не type: песни хранятся с полем docType (см. routes/songs.js).
    // По несуществующему полю счёт всегда выходил нулевым, и плата при каждом
    // запуске считала базу пустой — сбрасывала метку и качала с сервера всё
    // заново, хотя всё уже было на месте
    const localCount = await dbCount({
      docType: "song",
      deletedAt: { $exists: false },
    });
    const uploadsEmpty = fs.readdirSync(uploadsDir).length === 0;
    if (localCount < 10 || (localCount > 0 && uploadsEmpty)) {
      console.log(
        `[sync] Обнаружено неполное состояние (песен: ${localCount}, файлов: ${fs.readdirSync(uploadsDir).length}) — сбрасываю таймстамп для полной синхронизации`
      );
      saveLastSyncTimestamp(0);
    }

    syncFromInternet();
    setInterval(syncFromInternet, SYNC_INTERVAL_MS);

    /**
     * Сертификат тянем тем же чередом, что и данные: раз в час, и только
     * когда интернет есть. Без интернета попытка просто ничего не найдёт и
     * запишет это в состояние — на работу платы в соборе это не влияет.
     */
    syncCertificate();
    setInterval(syncCertificate, 60 * 60 * 1000);

    // Полная сверка (Local wins) — раз в час
    // Первый прогон через 1 мин после старта, далее каждый час
    setTimeout(() => {
      fullReconciliation();
      setInterval(fullReconciliation, 60 * 60 * 1000);
    }, 60_000);
  }, 3000);
}
