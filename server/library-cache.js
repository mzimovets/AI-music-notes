import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL("./uploads/", import.meta.url));
const fingerprints = new Map();

// Один проход по байтам на версию файла, в том числе при одновременном
// подключении всего хора. Изменение карточки не инвалидирует хеш PDF.
export async function fileDigest(filename, root = dir) {
  if (!filename || path.basename(filename) !== filename) return null;
  const file = path.join(root, filename);
  try {
    const s = await stat(file, { bigint: true });
    if (!s.isFile()) return null;
    const key = [s.ino, s.size, s.ctimeNs, s.mtimeNs].join("-");
    const known = fingerprints.get(file);
    if (known?.key === key) return await known.promise;
    const promise = (async () => {
      const digest = createHash("sha256");
      for await (const chunk of createReadStream(file)) digest.update(chunk);
      return digest.digest("hex");
    })();
    fingerprints.set(file, { key, promise });
    return await promise;
  } catch {
    fingerprints.delete(file);
    return null;
  }
}

export async function withFileDigests(docs) {
  const songs = docs.slice();
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, docs.length) }, async () => {
    while (next < docs.length) {
      const i = next++;
      songs[i] = { ...docs[i], fileHash: await fileDigest(docs[i].file?.filename) };
    }
  }));
  return songs;
}

// В старых программах остаются вложенные копии удалённых нот. Фильтруем
// только подтверждённые удаления, сохраняя исходную программу в базе.
export function visibleStacks(database, stacks, callback) {
  const ids = [...new Set(stacks.flatMap(s => s.songs?.map(entry => entry?._id) || []).filter(Boolean))];
  if (!ids.length) return callback(null, stacks);
  database.find({ docType: "song", _id: { $in: ids }, deletedAt: { $exists: true } }, (err, deleted) => {
    if (err) return callback(err);
    const hidden = new Set(deleted.map(s => s._id));
    callback(null, stacks.map(s => Array.isArray(s.songs)
      ? { ...s, songs: s.songs.filter(entry => !hidden.has(entry?._id)) } : s));
  });
}

// Активные записи и подтверждения удаления считываем одним запросом.
// Пустой список, даже с HTTP 200, никогда не является командой очистки.
export function libraryList(database, docType) {
  return (req, res) => {
    const offline = req.query.offline === "1";
    const query = offline ? { docType } : { docType, deletedAt: { $exists: false } };
    database.find(query, (err, rows) => {
      if (err) return res.sendStatus(503);
      if (docType === "stack") return visibleStacks(database, rows, send);
      send(null, rows);
    });
    async function send(err, rows) {
      if (err) return res.sendStatus(503);
      res.set("Cache-Control", "no-store");
      if (!offline) return res.json({ status: "ok", docs: rows });
      const live = rows.filter(row => !row.deletedAt);
      const deleted = rows.filter(row => row.deletedAt)
        .map(row => ({ id: row._id, deletedAt: row.deletedAt }));
      const source = docType === "song" ? await withFileDigests(live) : live;
      const docs = source.map(doc => ({
        ...doc, cacheRevision: createHash("sha256").update(JSON.stringify(doc)).digest("hex"),
      }));
      res.json({ status: "ok", docs, deleted, local: process.env.IS_LOCAL_SERVER === "true" });
    }
  };
}
