import { getBackendBaseUrl } from "./client-url";

export interface SongCategory {
  key: string;
  name: string;
  image: string;
}

const CACHE_KEY = "offline-categories-v1";

const readCache = (): SongCategory[] | null => {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

// Снимок должен быть стабильной ссылкой — useSyncExternalStore сравнивает по ===
// Сервер не знает обложек конкретного хора. При гидратации используем
// только последний сохранённый каталог, без стартовых иллюстраций.
const empty: SongCategory[] = [];
let current: SongCategory[] = readCache() ?? empty;

const listeners = new Set<() => void>();

const publish = (items: SongCategory[]) => {
  if (readCache() && items.length === current.length && items.every((c, i) =>
    c.key === current[i].key && c.image === current[i].image && c.name === current[i].name)) return;
  current = items;
  if (typeof window !== "undefined") {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(items));
    } catch {}
  }
  listeners.forEach((listener) => listener());
};

export const subscribeToCategories = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Синхронное чтение — для мест, где нельзя вызвать хук. */
export const getCategories = () => current;

export const getServerCategories = () => empty;

const DATE_KEY = CACHE_KEY + "-updated";
function accept(data: {items: SongCategory[]; updatedAt?: number; local?: boolean}, saved = false) {
  let previous = 0;
  try { previous = Number(localStorage.getItem(DATE_KEY)) || 0; } catch {}
  const date = Number(data.updatedAt) || 0;
  // Старый API не указывает источник. Его ответ пригоден только для первого запуска.
  if (!saved && readCache()?.length && (date < previous ||
      (data.local !== false && (!previous || date === previous)))) return;
  publish(data.items);
  try { localStorage.setItem(DATE_KEY, String(date)); } catch {}
}

export const fetchCategories = async () => {
  try {
    const base = getBackendBaseUrl();
    const res = await fetch(`${base}/categories`, {
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    const data = await res.json();
    if (base !== getBackendBaseUrl()) return false;
    if (res.ok && data.status === "ok" && Array.isArray(data.items)) {
      accept(data);
      return true;
    }
  } catch {
    // Офлайн — остаёмся на кэше, он уже загружен при инициализации
  }
};

export const saveCategories = async (items: SongCategory[]) => {
  const res = await fetch(`${getBackendBaseUrl()}/categories`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items }),
  });
  const data = await res.json();
  if (data.status !== "ok") {
    throw new Error(data.message || "Не удалось сохранить категории");
  }
  accept(data, true);
  window.dispatchEvent(new CustomEvent("sw-sync-needed"));
  return data.items as SongCategory[];
};
