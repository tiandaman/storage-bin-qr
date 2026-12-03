import type { Store } from "./store";
import { createLocalStore } from "./localStore";

export type { Store } from "./store";

export async function createStore(): Promise<Store> {
  if (import.meta.env.MODE === "demo") {
    return (await import("./memoryStore")).createMemoryStore();
  }
  return createLocalStore();
}
