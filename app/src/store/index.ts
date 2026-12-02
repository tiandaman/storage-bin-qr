import type { Backend } from "./backend";
import { createOfflineStore } from "./offlineStore";
import type { Store } from "./store";
import { createSupabaseBackend } from "./supabaseStore";

export type { Store, SyncState } from "./store";

export async function createStore(): Promise<Store> {
  const backend: Backend =
    import.meta.env.MODE === "demo"
      ? (await import("./memoryStore")).createMemoryBackend()
      : createSupabaseBackend();
  return createOfflineStore(backend);
}
