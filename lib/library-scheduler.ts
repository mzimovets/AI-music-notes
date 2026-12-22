/** Повторяем неудачные попытки с паузой. События сервера и возврат
 * в приложение прерывают ожидание. Одновременно идёт только одна сверка. */
export function libraryScheduler(
  sync: () => Promise<boolean>,
  completed: (ids: string[]) => void,
  hidden: () => boolean,
  storageFull: () => boolean,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let stopped = false;
  let again = false;
  let misses = 0;
  const ids = new Set<string>();
  const delays = [5000, 15000, 45000, 120000];

  function schedule(delay: number) {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(run, delay);
  }
  async function run() {
    if (stopped || (hidden() && !ids.size)) return;
    clearTimeout(timer);
    if (running) { again = true; return; }
    running = true;
    const batch = Array.from(ids);
    ids.clear();
    let ok = false;
    try {
      ok = await sync();
    } catch (e) {
      console.warn("[Кэш] Повторим синхронизацию", e);
    } finally {
      running = false;
      if (!stopped) {
        const delay = ok || storageFull() ? 120000 : delays[Math.min(misses, delays.length - 1)];
        misses = ok ? 0 : misses + 1;
        schedule(again ? 0 : delay);
        again = false;
        completed(batch);
      }
    }
  }
  return {
    change() {
      misses = 0;
      if (running) again = true;
      else schedule(350);
    },
    resume() {
      if (!hidden() && !running) { misses = 0; schedule(350); }
    },
    recache(id: string) {
      ids.add(id);
      void run();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
