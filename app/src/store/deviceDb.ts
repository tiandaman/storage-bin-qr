import type { Op, QueuedOp } from "./ops";

/** Durable storage on this device for the latest data and changes waiting to sync. */
export interface DeviceDb {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  ops(): Promise<QueuedOp[]>;
  addOp(op: Op): Promise<QueuedOp>;
  removeOp(seq: number): Promise<void>;
  putOp(op: QueuedOp): Promise<void>;
  clear(): Promise<void>;
}

const NAME = "storage-bins";
const KV = "kv";
const OUTBOX = "outbox";

const done = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const committed = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });

function openIndexedDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(KV);
      request.result.createObjectStore(OUTBOX, { keyPath: "seq", autoIncrement: true });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Device storage is busy."));
  });
}

/** Used only where the browser blocks storage, such as private browsing. */
function memoryDb(): DeviceDb {
  const values = new Map<string, unknown>();
  let queue: QueuedOp[] = [];
  let next = 1;
  return {
    get: async <T>(key: string) => values.get(key) as T | undefined,
    set: async (key, value) => void values.set(key, value),
    ops: async () => [...queue],
    addOp: async (op) => {
      const queued = { ...op, seq: next++ } as QueuedOp;
      queue.push(queued);
      return queued;
    },
    removeOp: async (seq) => {
      queue = queue.filter((op) => op.seq !== seq);
    },
    putOp: async (op) => {
      queue = queue.map((q) => (q.seq === op.seq ? op : q));
    },
    clear: async () => {
      values.clear();
      queue = [];
    },
  };
}

export async function openDeviceDb(): Promise<DeviceDb> {
  let db: IDBDatabase;
  try {
    db = await openIndexedDb();
  } catch {
    return memoryDb();
  }
  return {
    get: <T>(key: string) => done(db.transaction(KV).objectStore(KV).get(key)) as Promise<T | undefined>,
    async set(key, value) {
      const tx = db.transaction(KV, "readwrite");
      tx.objectStore(KV).put(value, key);
      await committed(tx);
    },
    ops: () => done(db.transaction(OUTBOX).objectStore(OUTBOX).getAll()) as Promise<QueuedOp[]>,
    async addOp(op) {
      const tx = db.transaction(OUTBOX, "readwrite");
      const seq = await done(tx.objectStore(OUTBOX).add(op));
      await committed(tx);
      return { ...op, seq: seq as number } as QueuedOp;
    },
    async removeOp(seq) {
      const tx = db.transaction(OUTBOX, "readwrite");
      tx.objectStore(OUTBOX).delete(seq);
      await committed(tx);
    },
    async putOp(op) {
      const tx = db.transaction(OUTBOX, "readwrite");
      tx.objectStore(OUTBOX).put(op);
      await committed(tx);
    },
    async clear() {
      const tx = db.transaction([KV, OUTBOX], "readwrite");
      tx.objectStore(KV).clear();
      tx.objectStore(OUTBOX).clear();
      await committed(tx);
    },
  };
}
