// Проверяем фактический режим, а не только наличие API или свободного места.
export type DeviceStorage = "persistent" | "standard" | "unknown";

export async function deviceStorage(storage: StorageManager | undefined, request = false): Promise<DeviceStorage> {
  if (!storage?.persisted) return "unknown";
  try {
    if (await storage.persisted()) return "persistent";
    if (request && storage.persist) {
      await storage.persist();
      return await storage.persisted() ? "persistent" : "standard";
    }
    return "standard";
  } catch {
    return "unknown";
  }
}
