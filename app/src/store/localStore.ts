import type { AuthState, Data, SyncEntry, SyncState } from "../types";
import { openDeviceDb } from "./deviceDb";
import { applyOp, describeOp, diff, newOp, remapBox, tidy, type ItemChanges, type Op, type QueuedOp } from "./ops";
import type { Store } from "./store";

const SNAPSHOT = "snapshot";
const LEGACY_DATA_KEY = "storage-bins-data-v1";
const PHOTO_CACHE = "bins-photos-v1";
const READ_TIMEOUT = 8_000;
const WRITE_TIMEOUT = 15_000;
const UPLOAD_TIMEOUT = 60_000;
const RETRY_EVERY = 15_000;
const UNREACHABLE = "Can't reach your PC. Check that it's on and Tailscale is connected.";

interface OpResult {
  notices?: string[];
  code?: string;
  remap?: { from: string; to: string };
}

class ApiError extends Error {
  constructor(message: string, readonly status: number | null) {
    super(message);
  }
  /** The PC understood the change and will never accept it, so retrying can't help. */
  get rejected() {
    return this.status !== null && [400, 404, 409, 413, 415].includes(this.status);
  }
}

async function request<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const isBlob = body instanceof Blob;
  const timeout = isBlob ? UPLOAD_TIMEOUT : method === "GET" ? READ_TIMEOUT : WRITE_TIMEOUT;
  let res: Response;
  try {
    res = await fetch(`api/${path}`, {
      method,
      credentials: "same-origin",
      signal: AbortSignal.timeout(timeout),
      headers: {
        "x-storage-bins": "1",
        "x-app-build": __BUILD__,
        ...(body === undefined ? {} : { "content-type": isBlob ? "image/jpeg" : "application/json" }),
      },
      body: body === undefined ? undefined : isBlob ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(UNREACHABLE, null);
  }
  const result = await res.json().catch(() => null);
  if (!res.ok) {
    if (!result?.error || res.status === 502 || res.status === 504) throw new ApiError(UNREACHABLE, null);
    throw new ApiError(result.error, res.status);
  }
  return result as T;
}

/** Sends one saved change. The PC remembers each change's id, so a resend is harmless. */
function send(op: Op): Promise<OpResult> {
  if (op.type === "photo.create") {
    const query = new URLSearchParams({ id: op.photo.id, op: op.opId, at: String(op.at) });
    return request("POST", `photos/${op.photo.box_id}?${query}`, new Blob([op.image], { type: "image/jpeg" }));
  }
  return request("POST", "ops", op);
}

/** Changes saved by an earlier version of the app get an id and time so they can still sync. */
function upgrade(op: QueuedOp): QueuedOp {
  if (op.opId) return op;
  const old = op as unknown as Record<string, unknown>;
  const changes = (patch: unknown) =>
    Object.fromEntries(Object.entries((patch ?? {}) as Record<string, unknown>).map(([k, v]) => [k, { to: v }]));
  const upgraded = { ...old, opId: crypto.randomUUID(), at: Date.now() } as Record<string, unknown>;
  if (old.type === "box.update") upgraded.changes = changes(old.input);
  if (old.type === "item.update") upgraded.changes = changes(old.patch);
  return upgraded as unknown as QueuedOp;
}

function readLegacySnapshot(): { data: Data; syncedAt: number } | null {
  try {
    const raw = localStorage.getItem(LEGACY_DATA_KEY);
    localStorage.removeItem(LEGACY_DATA_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export async function createLocalStore(): Promise<Store> {
  // Take the token out of the address bar and history right away.
  let token = /^#reset=([\w-]+)$/.exec(location.hash)?.[1] ?? null;
  if (token) history.replaceState(null, "", location.pathname + location.search + "#/");

  const db = await openDeviceDb();
  const saved = (await db.get<{ data: Data; syncedAt: number }>(SNAPSHOT)) ?? readLegacySnapshot();
  const outbox: QueuedOp[] = (await db.ops()).map(upgrade);
  let base: Data | null = saved?.data ?? null;
  let syncedAt = saved?.syncedAt ?? null;
  let online = true;
  let lastError: string | null = null;
  let authed = false;
  let auth: AuthState = "loading";
  let running: Promise<void> | null = null;
  let runAgain = false;

  const authListeners = new Set<(s: AuthState) => void>();
  const syncListeners = new Set<(s: SyncState) => void>();
  const dataListeners = new Set<(d: Data) => void>();
  const noticeListeners = new Set<(m: string) => void>();
  const pendingPhotoUrls = new Map<string, string>();

  const view = () => (base ? tidy(outbox.reduce<Data>(applyOp, base)) : null);
  const syncState = (): SyncState => ({ online, syncedAt, pending: outbox.length, lastError });
  const notice = (message: string) => noticeListeners.forEach((l) => l(message));
  const emitAuth = (next: AuthState) => {
    auth = next;
    authListeners.forEach((l) => l(next));
  };
  const publish = () => {
    syncListeners.forEach((l) => l(syncState()));
    const current = view();
    if (current) dataListeners.forEach((l) => l(current));
  };

  async function forgetDevice() {
    base = null;
    syncedAt = null;
    outbox.length = 0;
    pendingPhotoUrls.clear();
    await db.clear();
    if ("caches" in window) await caches.delete(PHOTO_CACHE);
  }

  /** Unsynced changes are kept through a sign-in prompt so they can still be sent. */
  async function sessionEnded() {
    authed = false;
    if (!outbox.length) await forgetDevice();
    syncListeners.forEach((l) => l(syncState()));
    emitAuth("signedOut");
  }

  /** After two devices' copies of a box merge, later waiting changes must point at the kept box. */
  async function remap(from: string, to: string) {
    for (let i = 0; i < outbox.length; i++) {
      const moved = remapBox(outbox[i], from, to);
      if (moved) {
        outbox[i] = moved;
        await db.putOp(moved);
      }
    }
  }

  async function syncOnce() {
    if (!authed) return;
    try {
      while (outbox.length) {
        const op = outbox[0];
        try {
          const result = await send(op);
          result.notices?.forEach(notice);
          if (result.remap) await remap(result.remap.from, result.remap.to);
          if (base) base = applyOp(base, op);
        } catch (err) {
          if (!(err instanceof ApiError) || !err.rejected) throw err;
          notice(`A change couldn't sync: ${err.message}`);
        }
        await db.removeOp(op.seq);
        outbox.shift();
        publish();
      }
      base = await request<Data>("GET", "data");
      syncedAt = Date.now();
      online = true;
      lastError = null;
      await db.set(SNAPSHOT, { data: base, syncedAt });
      void cachePhotos();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return sessionEnded();
      online = false;
      lastError = (err as Error).message;
    }
    publish();
  }

  /** Runs one sync at a time. A request made during a sync triggers one more pass. */
  function sync(): Promise<void> {
    if (running) {
      runAgain = true;
      return running;
    }
    running = (async () => {
      do {
        runAgain = false;
        await syncOnce();
      } while (runAgain);
    })().finally(() => {
      running = null;
    });
    return running;
  }

  async function save(op: Op) {
    outbox.push(await db.addOp(op));
    publish();
    void sync();
  }
  /** A change stamped with this person's name, so the device shows who made it before it syncs. */
  const change = (body: Parameters<typeof newOp>[0]) => newOp(body, base?.me?.name);

  let caching = false;
  /** Keeps every box photo on the device so photos show offline too. */
  async function cachePhotos() {
    if (caching || !base || !("caches" in window)) return;
    caching = true;
    try {
      const cache = await caches.open(PHOTO_CACHE);
      const wanted = new Set(base.photos.map((p) => new URL(`api/photo-file/${encodeURIComponent(p.path)}`, location.href).href));
      const have = new Set((await cache.keys()).map((r) => r.url));
      await Promise.all([...have].filter((url) => !wanted.has(url)).map((url) => cache.delete(url)));
      for (const url of wanted) {
        if (have.has(url)) continue;
        const res = await fetch(url, { credentials: "same-origin", signal: AbortSignal.timeout(UPLOAD_TIMEOUT) });
        if (res.ok) await cache.put(url, res);
      }
    } catch {
      /* The PC went away mid-way; the rest are fetched after the next sync. */
    } finally {
      caching = false;
    }
  }

  if (token) {
    emitAuth("recovery");
  } else if (base || outbox.length) {
    // Open from the device right away and catch up in the background.
    authed = true;
    emitAuth("signedIn");
    void sync();
  } else {
    request<{ email: string | null }>("GET", "auth/me").then(
      (me) => {
        authed = Boolean(me.email);
        emitAuth(me.email ? "signedIn" : "signedOut");
      },
      () => emitAuth("signedOut"),
    );
  }

  return {
    linkError: null,

    onAuth(listener) {
      authListeners.add(listener);
      listener(auth);
      return () => void authListeners.delete(listener);
    },
    onSync(listener) {
      syncListeners.add(listener);
      listener(syncState());
      return () => void syncListeners.delete(listener);
    },
    onData(listener) {
      dataListeners.add(listener);
      return () => void dataListeners.delete(listener);
    },
    onNotice(listener) {
      noticeListeners.add(listener);
      return () => void noticeListeners.delete(listener);
    },
    onRemoteChange(listener) {
      let source: EventSource | null = null;
      let dropped = false;
      const connect = () => {
        source?.close();
        source = new EventSource("api/events");
        source.addEventListener("changed", listener);
        source.onerror = () => {
          dropped = true;
        };
        source.onopen = () => {
          if (dropped) listener();
          dropped = false;
        };
      };
      // iPhones suspend background apps, so reconnect and refresh on return.
      const refresh = () => {
        if (document.visibilityState !== "visible") return;
        connect();
        listener();
      };
      // A server restart can close the live connection for good, so keep checking.
      const retry = window.setInterval(() => {
        if (document.visibilityState !== "visible") return;
        if (!online || outbox.length) void sync().then(() => {
          if (online && source?.readyState === EventSource.CLOSED) connect();
        });
        else if (source?.readyState === EventSource.CLOSED) connect();
      }, RETRY_EVERY);
      connect();
      document.addEventListener("visibilitychange", refresh);
      window.addEventListener("online", refresh);
      return () => {
        source?.close();
        clearInterval(retry);
        document.removeEventListener("visibilitychange", refresh);
        window.removeEventListener("online", refresh);
      };
    },
    syncNow: () => sync(),
    pendingChanges: () => outbox.map((op) => describeOp(op, view())),
    async history(): Promise<SyncEntry[]> {
      return (await request<{ entries: SyncEntry[] }>("GET", "sync-log")).entries;
    },

    async signIn(email, password) {
      await request("POST", "auth/login", { email, password });
      authed = true;
      emitAuth("signedIn");
    },
    async signOut() {
      if (outbox.length) await sync();
      if (outbox.length) {
        throw new Error(`${outbox.length} ${outbox.length === 1 ? "change hasn't" : "changes haven't"} synced yet. Turn on your PC, then sign out.`);
      }
      await request("POST", "auth/logout").catch(() => {});
      authed = false;
      online = true;
      await forgetDevice();
      syncListeners.forEach((l) => l(syncState()));
      emitAuth("signedOut");
    },
    async sendPasswordReset(email) {
      await request("POST", "auth/forgot", { email });
    },
    async setPassword(password) {
      await request("POST", "auth/reset", { token, password });
      token = null;
      authed = true;
      emitAuth("signedIn");
    },

    async load() {
      if (base) void sync();
      else await sync();
      const current = view();
      if (!current) throw new Error(UNREACHABLE);
      return current;
    },

    async createBox(code, input) {
      if (view()?.boxes.some((b) => b.code.toLowerCase() === code.toLowerCase())) {
        throw new Error(`${code} is already used. Pick another code.`);
      }
      const id = crypto.randomUUID();
      await save(change({ type: "box.create", box: { id, code, ...input } }));
      return id;
    },
    async updateBox(id, input) {
      const box = view()?.boxes.find((b) => b.id === id);
      if (!box) throw new Error("That box no longer exists.");
      const changes = diff(box, input);
      if (Object.keys(changes).length) await save(change({ type: "box.update", id, changes }));
    },
    deleteBox: (box) => save(change({ type: "box.delete", id: box.id })),
    restoreBox: (box, items, photos) => save(change({ type: "box.restore", id: box.id, box, items, photos })),

    async addItem(boxId, name, quantity) {
      const id = crypto.randomUUID();
      await save(change({ type: "item.create", item: { id, box_id: boxId, name, quantity, notes: null } }));
      return id;
    },
    async updateItem(id, patch) {
      const item = view()?.items.find((i) => i.id === id);
      if (!item) throw new Error("That item no longer exists.");
      const changes = diff(item, patch) as ItemChanges;
      if (Object.keys(changes).length) await save(change({ type: "item.update", id, changes }));
    },
    deleteItem: (id) => save(change({ type: "item.delete", id })),
    restoreItem: (item) => save(change({ type: "item.restore", id: item.id, item })),

    async addPhoto(boxId, image) {
      const id = crypto.randomUUID();
      const path = `${id}.jpg`;
      pendingPhotoUrls.set(path, URL.createObjectURL(image));
      await save(change({ type: "photo.create", photo: { id, box_id: boxId, path }, image: await image.arrayBuffer() }));
    },
    deletePhoto: (photo) => save(change({ type: "photo.delete", id: photo.id })),
    restorePhoto: (photo) => save(change({ type: "photo.restore", id: photo.id, photo })),

    async photoUrls(paths) {
      for (const op of outbox) {
        if (op.type === "photo.create" && !pendingPhotoUrls.has(op.photo.path)) {
          pendingPhotoUrls.set(op.photo.path, URL.createObjectURL(new Blob([op.image], { type: "image/jpeg" })));
        }
      }
      return Object.fromEntries(paths.map((p) => [p, pendingPhotoUrls.get(p) ?? `api/photo-file/${encodeURIComponent(p)}`]));
    },
  };
}
