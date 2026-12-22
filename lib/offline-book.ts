import { getUploadPath } from "./client-url";
import { activeBook, publishBook, type Book } from "./score-vault";

type Row = { _id: string; [key: string]: any };

// Недоступность сервера или отставание платы не означают удаление.
// Неполученную замену оставляем со старым адресом и старым заголовком.
export async function reconcileBook(
  songs: Row[], stacks: Row[], categories: Book["categories"], removed: Set<string>,
  unavailable: Set<string>, local: boolean,
) {
  const prior = await activeBook();
  const bySong = new Map(prior?.songs.map(row => [row.id, row]));
  const byStack = new Map(prior?.stacks.map(row => [row.id, row]));
  const byCategory = new Map((local ? prior?.categories : [])?.map(row => [row.key, row]));
  const hashes = new Map<string, string>();
  for (const row of categories) {
    if (!local || !byCategory.has(row.key)) byCategory.set(row.key, {key: row.key, name: row.name});
  }
  for (const row of songs) {
    const file = row.file?.filename;
    if (!file || !row.fileHash || unavailable.has(file)) continue;
    const path = getUploadPath(file);
    hashes.set(path, row.fileHash);
    const { _id, name, author, authorLyrics, authorArrange, category, reprises } = row;
    const doc = { _id, name, author, authorLyrics, authorArrange, category, reprises,
      docType: "song" as const, file: row.file };
    bySong.set(row._id, {id: row._id, doc, name: row.name || row._id,
      author: row.author || "", category: row.category, path});
  }
  for (const row of stacks) {
    const entries = (row.songs || []).map((s: Row) => ({id: s._id, reserve: !!s.isReserve}));
    if (entries.some((s: {id:string}) => !bySong.has(s.id))) {
      const old = byStack.get(row._id);
      if (old && !row.isPublished) old.published = false;
      continue;
    }
    byStack.set(row._id, {id: row._id, name: row.name || row.title || row._id,
      published: row.isPublished === true, entries});
  }
  removed.forEach(key => {
    const [kind, id] = key.split("/");
    if (kind === "song") bySong.delete(id);
    if (kind === "stack") byStack.delete(id);
  });
  const book: Book = {
    categories: Array.from(byCategory.values()),
    songs: Array.from(bySong.values()),
    stacks: Array.from(byStack.values(), row => ({
      ...row, entries: row.entries.filter(s => bySong.has(s.id)),
    })),
  };
  if (JSON.stringify(prior) !== JSON.stringify(book)) await publishBook(book, hashes);
  return book;
}
