// Offline-first layer between the screens and the server.
//
// - The last copy downloaded from the server is kept on the device (IndexedDB).
// - Every change is applied to that copy at once and queued in an outbox.
// - The outbox is sent, oldest first, whenever the server can be reached: right after
//   a change, when the phone comes back online, when the app is reopened, and on a
//   retry timer. Then a fresh copy is downloaded.
// - If two people change the same thing, the last change to reach the server wins.

import type { AuthState, Box, BoxInput, Data, Item, ItemPatch, Photo } from "../types";
import { type Backend, isRetryable, OFFLINE_MESSAGE } from "./backend";
import { openLocalDb } from "./idb";
import type { Store, SyncState } from "./store";

type Op = { seq?: number } & (
  | { kind: "createBox"; box: Box }
  | { kind: "updateBox"; id: string; input: BoxInput }
  | { kind: "deleteBox"; id: string; code: string; paths: string[] }
  | { kind: "addItem"; item: Item }
  | { kind: "updateItem"; id: string; patch: ItemPatch }
  | { kind: "deleteItem"; id: string }
  | { kind: "addPhoto"; photo: Photo }
  | { kind: "deletePhoto"; photo: Photo }
);

const SNAPSHOT = "snapshot";

export function newId(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Applies one queued change to a copy of the data. Pure. */
function apply(d: Data, op: Op): Data {
  switch (op.kind) {
    case "createBox":
      return { ...d, boxes: [...d.boxes.filter((b) => b.id !== op.box.id), op.box] };
    case "updateBox":
      return { ...d, boxes: d.boxes.map((b) => (b.id === op.id ? { ...b, ...op.input } : b)) };
    case "deleteBox":
      return {
        boxes: d.boxes.filter((b) => b.id !== op.id),
        items: d.items.filter((i) => i.box_id !== op.id),
        photos: d.photos.filter((p) => p.box_id !== op.id),
      };
    case "addItem":
      return { ...d, items: [...d.items.filter((i) => i.id !== op.item.id), op.item] };
    case "updateItem":
      return { ...d, items: d.items.map((i) => (i.id === op.id ? { ...i, ...op.patch } : i)) };
    case "deleteItem":
      return { ...d, items: d.items.filter((i) => i.id !== op.id) };
    case "addPhoto":
      return { ...d, photos: [...d.photos.filter((p) => p.id !== op.photo.id), op.photo] };
    case "deletePhoto":
      return { ...d, photos: d.photos.filter((p) => p.id !== op.photo.id) };
  }
}

function sorted(d: Data): Data {
  return {
    boxes: [...d.boxes].sort((a, b) => a.code.localeCompare(b.code)),
    items: [...d.items].sort((a, b) => a.name.localeCompare(b.name)),
    photos: d.photos,
  };
}

/** What a change was, in words, for when the server refuses it. */
function describe(op: Op): string {
  switch (op.kind) {
    case "createBox": return `Creating box ${op.box.code}`;
    case "updateBox": return "Editing a box";
    case "deleteBox": return `Deleting box ${op.code}`;
    case "addItem": return `Adding "${op.item.name}"`;
    case "updateItem": return "Editing an item";
    case "deleteItem": return "Deleting an item";
    case "addPhoto": return "Adding a photo";
    case "deletePhoto": return "Removing a photo";
  }
}

export async function createOfflineStore(backend: Backend): Promise<Store> {
  const db = await openLocalDb();
  let snapshot = ((await db.kv.get(SNAPSHOT).catch(() => undefined)) as Data | undefined) ?? null;
  let ops = ((await db.outbox.all().catch(() => [])) as Op[]);
  let view: Data | null = null;
  let auth: AuthState = "loading";

  const sync: SyncState = { online: navigator.onLine, pending: ops.length, syncing: false, problems: [] };
  const changeListeners = new Set<() => void>();
  const syncListeners = new Set<(s: SyncState) => void>();
  const objectUrls = new Map<string, string>();

  const rebuild = () => {
    view = snapshot ? sorted(ops.reduce(apply, snapshot)) : null;
  };
  rebuild();
  const emitChange = () => changeListeners.forEach((l) => l());
  const emitSync = (patch: Partial<SyncState>) => {
    Object.assign(sync, patch, { pending: ops.length });
    const copy = { ...sync, problems: [...sync.problems] };
    syncListeners.forEach((l) => l(copy));
  };

  /* ---------- sending the outbox ---------- */

  async function send(op: Op) {
    switch (op.kind) {
      case "createBox": return backend.insertBox(op.box);
      case "updateBox": return backend.updateBox(op.id, op.input);
      case "deleteBox":
        await backend.deleteBox(op.id, op.paths);
        await Promise.all(op.paths.map((p) => db.blobs.delete(p).catch(() => {})));
        return;
      case "addItem": return backend.insertItem(op.item);
      case "updateItem": return backend.updateItem(op.id, op.patch);
      case "deleteItem": return backend.deleteItem(op.id);
      case "addPhoto": {
        const image = await db.blobs.get(op.photo.path);
        if (!image) throw new Error("The photo is no longer on this device.");
        return backend.insertPhoto(op.photo, image);
      }
      case "deletePhoto":
        await backend.deletePhoto(op.photo);
        await db.blobs.delete(op.photo.path).catch(() => {});
        return;
    }
  }

  /** Removes stored photos that no box uses any more. */
  async function prunePhotos() {
    const keep = new Set((view?.photos ?? []).map((p) => p.path));
    for (const op of ops) if (op.kind === "addPhoto") keep.add(op.photo.path);
    const stored = await db.blobs.keys().catch(() => []);
    await Promise.all(stored.filter((k) => !keep.has(String(k))).map((k) => db.blobs.delete(k).catch(() => {})));
  }

  let lastError = "";
  let retryTimer = 0;
  let retryDelay = 5000;
  let running: Promise<void> | null = null;
  let again = false;

  async function syncOnce() {
    if (auth !== "signedIn" && auth !== "recovery") return;
    emitSync({ syncing: true });
    let reachable = true;
    try {
      // Re-read the outbox: another tab may have sent or added changes.
      ops = ((await db.outbox.all().catch(() => ops)) as Op[]);
      while (ops.length) {
        const op = ops[0];
        try {
          await send(op);
        } catch (e) {
          if (isRetryable(e)) {
            reachable = false;
            break;
          }
          sync.problems.push(`${describe(op)} didn't work: ${(e as Error).message}`);
        }
        await db.outbox.delete(op.seq!).catch(() => {});
        ops = ops.slice(1);
        rebuild();
        emitChange();
      }
      if (reachable) {
        try {
          snapshot = await backend.load();
          await db.kv.put(snapshot, SNAPSHOT).catch(() => {});
          rebuild();
          emitChange();
          prunePhotos();
        } catch (e) {
          if (!isRetryable(e)) lastError = (e as Error).message;
          else reachable = false;
        }
      }
    } finally {
      clearTimeout(retryTimer);
      if (reachable) retryDelay = 5000;
      else {
        // Keep trying while there's something to send; the "online" event also wakes us.
        if (ops.length) retryTimer = window.setTimeout(runSync, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 60000);
      }
      emitSync({ syncing: false, online: reachable });
    }
  }

  /** Runs a sync, or queues one more if a sync is already running. Never throws. */
  function runSync(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    const locked = () => syncOnce().catch(() => {});
    running = (navigator.locks ? navigator.locks.request("storage-bins-sync", locked) : locked())
      .then(() => {
        running = null;
        if (again) {
          again = false;
          return runSync();
        }
      });
    return running;
  }

  async function enqueue(op: Op) {
    if (!view) throw new Error("Your boxes haven't loaded yet.");
    op.seq = (await db.outbox.put(op)) as number;
    ops = [...ops, op];
    rebuild();
    emitSync({});
    runSync();
  }

  /* ---------- wiring ---------- */

  backend.onAuth((state) => {
    auth = state;
    if (state === "signedIn") runSync();
  });
  window.addEventListener("online", () => runSync());
  window.addEventListener("offline", () => emitSync({ online: false }));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") runSync();
  });

  const objectUrl = (path: string, blob: Blob) => {
    let url = objectUrls.get(path);
    if (!url) objectUrls.set(path, (url = URL.createObjectURL(blob)));
    return url;
  };

  return {
    linkError: backend.linkError,
    onAuth: (l) => backend.onAuth(l),
    async signIn(email, password) {
      if (!navigator.onLine) throw new Error(`${OFFLINE_MESSAGE} Connect to the internet to sign in.`);
      await backend.signIn(email, password);
    },
    async signOut() {
      // Changes not sent yet stay queued and go out after the next sign-in on this device.
      await backend.signOut();
      snapshot = null;
      rebuild();
      await db.kv.delete(SNAPSHOT).catch(() => {});
      await prunePhotos();
    },
    sendPasswordReset: (email, returnTo) => backend.sendPasswordReset(email, returnTo),
    setPassword: (password) => backend.setPassword(password),

    async load() {
      if (!view) await runSync();
      if (view) return view;
      throw new Error(
        sync.online
          ? lastError || "Please try again."
          : `${OFFLINE_MESSAGE} This device doesn't have a saved copy of your boxes yet. Open the app once with a connection to download them.`,
      );
    },
    onChange(l) {
      changeListeners.add(l);
      return () => void changeListeners.delete(l);
    },
    onSync(l) {
      syncListeners.add(l);
      l({ ...sync, problems: [...sync.problems] });
      return () => void syncListeners.delete(l);
    },
    syncNow: () => void runSync(),
    dismissProblems() {
      sync.problems = [];
      emitSync({});
    },

    createBox: (code, input) => enqueue({ kind: "createBox", box: { id: newId(), code, ...input } }),
    updateBox: (id, input) => enqueue({ kind: "updateBox", id, input }),
    deleteBox: (box, photos) =>
      enqueue({ kind: "deleteBox", id: box.id, code: box.code, paths: photos.map((p) => p.path) }),

    addItem: (boxId, name, quantity) =>
      enqueue({ kind: "addItem", item: { id: newId(), box_id: boxId, name, quantity, notes: null } }),
    updateItem: (id, patch) => enqueue({ kind: "updateItem", id, patch }),
    deleteItem: (id) => enqueue({ kind: "deleteItem", id }),

    async addPhoto(boxId, image) {
      const id = newId();
      const photo = { id, box_id: boxId, path: `${boxId}/${id}.jpg` };
      await db.blobs.put(image, photo.path);
      await enqueue({ kind: "addPhoto", photo });
    },
    deletePhoto: (photo) => enqueue({ kind: "deletePhoto", photo }),

    async photoUrls(paths) {
      const urls: Record<string, string> = {};
      const missing: string[] = [];
      for (const path of paths) {
        const blob = await db.blobs.get(path).catch(() => undefined);
        if (blob) urls[path] = objectUrl(path, blob);
        else missing.push(path);
      }
      if (missing.length) {
        try {
          const remote = await backend.photoUrls(missing);
          Object.assign(urls, remote);
          // Keep a copy on the device so the photo can be seen offline next time.
          for (const [path, url] of Object.entries(remote)) {
            fetch(url)
              .then((r) => (r.ok ? r.blob() : null))
              .then((blob) => blob && db.blobs.put(blob, path))
              .catch(() => {});
          }
        } catch {
          /* offline: those photos show as empty tiles until they can be fetched */
        }
      }
      return urls;
    },
  };
}
