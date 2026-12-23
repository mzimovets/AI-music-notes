"use client";

import { useLayoutEffect, useState } from "react";
import { useSession } from "next-auth/react";

export type CategoryView = "pages" | "list";

// Один выбор для всех разделов, отдельный для каждого логина на этом устройстве.
// Настройка не зависит от версии сборки и от обновления каталога через SW.
function viewKey(name: string) {
  return "category-view-v1:" + encodeURIComponent(name);
}

export function useCategoryView() {
  const { data: session, status } = useSession();
  const account = session?.user?.name;
  const key = status === "loading" ? null : viewKey(account || "");
  const [preference, setPreference] = useState<{ key: string | null; mode: CategoryView }>();
  const [small, setSmall] = useState(false);

  useLayoutEffect(() => {
    const media = window.matchMedia("(max-width: 767px)");
    const resize = () => setSmall(media.matches);
    resize();
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);

  useLayoutEffect(() => {
    if (status === "loading") return;
    function load() {
      try {
        const mode = key && localStorage.getItem(key);
        setPreference(mode === "pages" || mode === "list" ? { key, mode } : undefined);
      } catch { /* Частный режим: переключение остаётся доступным в памяти. */ }
    }
    const changed = (event: StorageEvent) => {
      if (event.key === key || event.key === null) load();
    };
    load();
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [key, status]);

  const mode = preference?.key === key ? preference.mode : small ? "list" : "pages";
  function select(next: CategoryView) {
    setPreference({ key, mode: next });
    try { if (key) localStorage.setItem(key, next); } catch {}
  }
  return { mode, select, loading: status === "loading" };
}
