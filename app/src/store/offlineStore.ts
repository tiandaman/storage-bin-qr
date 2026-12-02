// Offline-first layer between the screens and the server.
//
// - The last copy downloaded from the server is kept on the device (IndexedDB).
// - Every change is applied to that copy at once and queued in an outbox.
// - The outbox is sent, oldest first, whenever the server can be reached: right after
//   a change, when the phone comes back online, when the app is reopened, and on a
//   retry timer. Then a fresh copy is downloaded.
// - Clashes with changes from other devices are settled by the rules in ./resolve.ts.

import type { AuthState, Data } from "../types";
import { type Backend, BackendError, isRetryable, OFFLINE_MESSAGE } from "./backend";
import { openLocalDb } from "./idb";
import { apply, diff, type Op, remapOp } from "./ops";
import { send } from "./resolve";
import type { Store, SyncState } from "./store";

const SNAPSHOT = "snapshot";

export function newId(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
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
    case "updateBox": return `Editing ${op.code}`;
    case "deleteBox": return `Deleting ${op.code}`;
    case "addItem": return `Adding "${op.item.name}"`;
    case "updateItem": return `Editing "${op.name}"`;
    case "deleteItem": return `Deleting "${op.name}"`;
    case "addPhoto": return "Adding a photo";
    case "deletePhoto": return "Removing a photo";
  }
}

export interface Options {
  /** The clock, for tests. */
  now?: () => number;
}

export async function createOfflineStore(backend: Backend, options: Options = {}): Promise<Store> {
  const now = options.now ?? Date.now;
  const at = () => new Date(now()).toISOString();
  const db = await openLocalDb();
  let snapshot = ((await db.kv.get(SNAPSHOT).catch(() => undefined)) as Data | undefined) ?? null;
  let ops = ((await db.outbox.all().catch(() => [])) as Op[]);
  let view: Data | null = null;
  let auth: AuthState = "loading";

  const sync: SyncState = { online: navigator.onLine, pending: ops.length, syncing: false, notices: [], blocked: null };
  const changeListeners = new Set<() => void>();
  const syncListeners = new Set<(s: SyncState) => void>();
  const objectUrls = new Map<string, string>();

  // Changes already sent stay applied on top of the old copy until a fresh one arrives,
  // so nothing blinks out of view mid-sync.
  let sent: Op[] = [];
  const rebuild = () => {
    view = snapshot ? sorted([...sent, ...ops].reduce(apply, snapshot)) : null;
  };
  rebuild();
  const emitChange = () => changeListeners.forEach((l) => l());
  const emitSync = (patch: Partial<SyncState>) => {
    Object.assign(sync, patch, { pending: ops.length });
    const copy = { ...sync, notices: [...sync.notices] };
    syncListeners.forEach((l) => l(copy));
  };

  /* ---------- sending the outbox ---------- */

  /** Rewrites an id in every change still queued (after two boxes or items were combined). */
  async function remapQueued(from: string, to: string) {
    ops = await Promise.all(
      ops.map(async (op) => {
        const next = remapOp(op, from, to);
        if (JSON.stringify(next) === JSON.stringify(op)) return op;
        if (op.kind === "addPhoto" && next.kind === "addPhoto" && op.photo.path !== next.photo.path) {
          const blob = await db.blobs.get(op.photo.path);
          if (blob) await db.blobs.put(blob, next.photo.path);
        }
        await db.outbox.put(next).catch(() => {});
        return next;
      }),
    );
  }

  async function cleanUpAfter(op: Op) {
    const paths = op.kind === "deleteBox" ? op.photos.map((p) => p.path) : op.kind === "deletePhoto" ? [op.photo.path] : [];
    await Promise.all(paths.map((p) => db.blobs.delete(p).catch(() => {})));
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
          const outcome = await send(backend, op, (path) => db.blobs.get(path));
          sync.notices.push(...outcome.notices);
          if (outcome.remap) await remapQueued(...outcome.remap);
          await cleanUpAfter(op);
          sent.push(op);
          sync.blocked = null;
        } catch (e) {
          if (e instanceof BackendError && e.setup) sync.blocked = e.message;
          if (isRetryable(e)) {
            reachable = false;
            break;
          }
          sync.notices.push(`${describe(op)} didn't work: ${(e as Error).message}`);
        }
        await db.outbox.delete(op.seq!).catch(() => {});
        ops = ops.slice(1);
        rebuild();
        emitSync({});
      }
      if (reachable) {
        try {
          snapshot = await backend.load();
          sent = [];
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

  type NewOp = Op extends infer T ? (T extends Op ? Omit<T, "at" | "seq"> : never) : never;
  async function enqueue(change: NewOp) {
    if (!view) throw new Error("Your boxes haven't loaded yet.");
    const op = { ...change, at: at() } as Op;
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
      sent = [];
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
      l({ ...sync, notices: [...sync.notices] });
      return () => void syncListeners.delete(l);
    },
    syncNow: () => runSync(),
    dismissNotices() {
      sync.notices = [];
      emitSync({});
    },

    createBox: (code, input, fromLabel = false) =>
      enqueue({ kind: "createBox", box: { id: newId(), code, ...input }, fromLabel }),
    async updateBox(id, input) {
      const box = view?.boxes.find((b) => b.id === id);
      if (!box) throw new Error("That box no longer exists.");
      const { patch, base, changed } = diff(box, input);
      if (changed) await enqueue({ kind: "updateBox", id, code: box.code, patch, base });
    },
    deleteBox: (box, photos) =>
      enqueue({
        kind: "deleteBox",
        id: box.id,
        code: box.code,
        items: view!.items.filter((i) => i.box_id === box.id).map((i) => i.id),
        photos,
      }),

    addItem: (boxId, name, quantity) =>
      enqueue({
        kind: "addItem",
        item: { id: newId(), box_id: boxId, name, quantity, notes: null },
        siblings: view!.items.filter((i) => i.box_id === boxId).map((i) => i.id),
      }),
    async updateItem(id, input) {
      const item = view?.items.find((i) => i.id === id);
      if (!item) throw new Error("That item no longer exists.");
      const { patch, base, changed } = diff(item, input);
      if (changed) await enqueue({ kind: "updateItem", id, name: item.name, patch, base });
    },
    async deleteItem(id) {
      const item = view?.items.find((i) => i.id === id);
      await enqueue({ kind: "deleteItem", id, name: item?.name ?? "An item" });
    },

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
