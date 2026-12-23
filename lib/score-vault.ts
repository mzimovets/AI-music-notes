// Это хранилище не принадлежит сборке Next или Service Worker.
// В нём только проверенные PDF. Изменение имени песни не меняет ключ.
const DB = "notes-device-pdf";
const files = "files";
const revisions = "revisions";
let opening: Promise<IDBDatabase> | undefined;

function connect(): Promise<IDBDatabase> {
  if (!opening) {
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(files);
        request.result.createObjectStore(revisions);
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); opening = undefined; };
        db.onclose = () => { opening = undefined; };
        resolve(db);
      };
    }).catch(error => { opening = undefined; throw error; });
  }
  return opening;
}

function key(url: string) {
  const u = new URL(url, location.origin);
  if (u.origin !== location.origin || !/^\/uploads\/[^/]+$/.test(u.pathname))
    throw Error("Недопустимый адрес партитуры");
  return u.pathname;
}

async function transaction<T>(mode: IDBTransactionMode, work: (tx: IDBTransaction) => () => T) {
  const db = await connect();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction([files, revisions], mode);
    tx.onabort = () => reject(tx.error || Error("Запись прервана"));
    try {
      const result = work(tx);
      tx.oncomplete = () => resolve(result());
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}

export async function digestScore(bytes: ArrayBuffer) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, b => b.toString(16).padStart(2, "0")).join("");
}

export async function hasScore(url: string, hash: string) {
  const path = key(url);
  return transaction("readonly", tx => {
    const rev = tx.objectStore(revisions).get(path);
    const file = tx.objectStore(files).getKey(path);
    return () => rev.result === hash && file.result === path;
  });
}

// Для миграции из Cache Storage сверяем реальные байты, даже если на ответе
// есть метка. Оба значения заменяются одной транзакцией, включая случай quota.
export async function saveScore(url: string, hash: string, bytes: ArrayBuffer) {
  const path = key(url);
  if (!new TextDecoder().decode(bytes.slice(0, 1024)).includes("%PDF-") ||
      await digestScore(bytes) !== hash) throw Error("Повреждённая партитура");
  await transaction("readwrite", tx => {
    tx.objectStore(files).put(bytes, path);
    tx.objectStore(revisions).put(hash, path);
    return () => undefined;
  });
}

export async function readScore(url: string, hash?: string): Promise<ArrayBuffer | null> {
  const path = key(url);
  const [rev, bytes] = await transaction("readonly", tx => {
    const rev = tx.objectStore(revisions).get(path);
    const file = tx.objectStore(files).get(path);
    return () => [rev.result, file.result] as const;
  });
  if (!rev || (hash && rev !== hash) || !(bytes instanceof ArrayBuffer)) return null;
  return await digestScore(bytes) === rev ? bytes : null;
}

// Вызывается только после проверки, что файл больше не нужен ни одной стопке.
export async function removeScore(url: string) {
  const path = key(url);
  await transaction("readwrite", tx => {
    tx.objectStore(files).delete(path);
    tx.objectStore(revisions).delete(path);
    return () => undefined;
  });
}

// Служебные ключи без /uploads/ не могут совпасть с адресами файлов.
// Снимок заменяется целиком. Старый остаётся читаемым до commit.
export type Book = {
  songs: {id: string; doc?: import("./types").ServerSong; name: string; author: string; category: string; path: string}[];
  stacks: {id: string; name: string; published: boolean; entries: {id: string; reserve: boolean}[]}[];
  categories: {key: string; name: string}[];
};

export async function activeBook(): Promise<Book | undefined> {
  return transaction("readonly", tx => {
    const value = tx.objectStore(files).get("catalog");
    return () => value.result;
  });
}

export async function localSong(id: string) {
  return transaction("readonly", tx => {
    const store = tx.objectStore(files);
    const access = store.get("access");
    const catalog = store.get("catalog");
    return () => {
      if (!access.result?.name) return null;
      const book: Book | undefined = catalog.result;
      const doc = book?.songs.find(song => song.id === id)?.doc;
      return doc?._id === id && doc.file?.filename ? doc : null;
    };
  });
}

export async function publishBook(book: Book, hashes: Map<string, string>) {
  await transaction("readwrite", tx => {
    const store = tx.objectStore(files);
    for (const song of book.songs) {
      const expected = hashes.get(song.path);
      const rev = tx.objectStore(revisions).get(song.path);
      rev.onsuccess = () => {
        if (!rev.result || (expected && rev.result !== expected)) tx.abort();
      };
    }
    store.put(book, "catalog");
    return () => undefined;
  });
}

// Локальное право чтения выдаётся после успешного входа. JWT и пароль
// не копируются. Утрата cookie ({}) не равна явному выходу или отзыву.
// Для старых записей игнорируем until, поэтому повторная загрузка не нужна.
export async function rememberReaderSession(response: Response) {
  if (!response.ok && ![401, 403].includes(response.status)) return;
  const session = response.ok ? await response.json() : null;
  const name = session?.user?.name || session?.user?.username;
  if (response.ok && (typeof name !== "string" || !name.trim())) return;
  if (response.ok && typeof window !== "undefined" && localStorage.getItem("notes-signed-out")) return;
  await transaction("readwrite", tx => {
    const store = tx.objectStore(files);
    if (name) {
      store.put({ name, role: session.user.role }, "access");
      // Удаляем только код прежнего отдельного просмотрщика.
      store.delete("reader");
      tx.objectStore(revisions).delete("reader");
    } else store.delete("access");
    return () => undefined;
  });
}

export async function offlineAccess() {
  return transaction("readonly", tx => {
    const access = tx.objectStore(files).get("access");
    return () => !!access.result?.name;
  });
}

export async function revokeReader() {
  await transaction("readwrite", tx => {
    tx.objectStore(files).delete("access");
    return () => undefined;
  });
}
