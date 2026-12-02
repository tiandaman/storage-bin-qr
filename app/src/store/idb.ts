// A tiny IndexedDB wrapper: the phone's own copy of the boxes, the changes waiting
// to be sent, and photos. Falls back to memory if IndexedDB isn't available
// (some private-browsing modes), in which case nothing survives a reload.

type StoreName = "kv" | "outbox" | "blobs";

export interface Table<T> {
  get(key: IDBValidKey): Promise<T | undefined>;
  all(): Promise<T[]>;
  keys(): Promise<IDBValidKey[]>;
  put(value: T, key?: IDBValidKey): Promise<IDBValidKey>;
  delete(key: IDBValidKey): Promise<void>;
  clear(): Promise<void>;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("storage-bins", 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore("kv");
      db.createObjectStore("outbox", { keyPath: "seq", autoIncrement: true });
      db.createObjectStore("blobs");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const wrap = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

function idbTable<T>(db: IDBDatabase, name: StoreName): Table<T> {
  const run = <R>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<R>) =>
    wrap(fn(db.transaction(name, mode).objectStore(name)));
  return {
    get: (key) => run("readonly", (s) => s.get(key)),
    all: () => run("readonly", (s) => s.getAll()),
    keys: () => run("readonly", (s) => s.getAllKeys()),
    put: (value, key) => run("readwrite", (s) => s.put(value, key)),
    delete: (key) => run("readwrite", (s) => s.delete(key)).then(() => {}),
    clear: () => run("readwrite", (s) => s.clear()).then(() => {}),
  };
}

function memoryTable<T>(autoKey?: string): Table<T> {
  const rows = new Map<IDBValidKey, T>();
  let seq = 0;
  return {
    get: async (key) => rows.get(key),
    all: async () => [...rows.values()],
    keys: async () => [...rows.keys()],
    async put(value, key) {
      if (autoKey) {
        const row = value as Record<string, unknown>;
        row[autoKey] ??= ++seq;
        key = row[autoKey] as number;
      }
      rows.set(key!, value);
      return key!;
    },
    delete: async (key) => void rows.delete(key),
    clear: async () => rows.clear(),
  };
}

export interface Db {
  kv: Table<unknown>;
  outbox: Table<unknown>;
  blobs: Table<Blob>;
}

export async function openLocalDb(): Promise<Db> {
  try {
    const db = await openDb();
    return { kv: idbTable(db, "kv"), outbox: idbTable(db, "outbox"), blobs: idbTable(db, "blobs") };
  } catch {
    return { kv: memoryTable(), outbox: memoryTable("seq"), blobs: memoryTable() };
  }
}
