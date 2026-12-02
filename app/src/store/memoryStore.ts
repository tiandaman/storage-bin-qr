// In-memory stand-in for Supabase, used by `npm run dev`, the demo build and the sync
// tests, so the screens can be tried without touching real data. It enforces the
// same rules as the database (unique codes, a box can't be deleted while it has
// things in it, revision checks) and refuses to answer while the browser is offline,
// like the real server (DevTools > Network > Offline).
import type { AuthState, Data } from "../types";
import { type Backend, BackendError, type Row, type Table, type Tombstone } from "./backend";

export interface MemoryOptions {
  /** Start with no boxes (tests). */
  empty?: boolean;
  /** Pretend network delay in ms. */
  latency?: number;
}

let n = 0;
const id = () => `demo-${++n}`;
const copy = <T>(v: T): T => structuredClone(v);

export function createMemoryBackend(options: MemoryOptions = {}): Backend {
  const tables: Record<Table, Row[]> = { boxes: [], items: [], photos: [] };
  const tombstones = new Map<string, Tombstone>();
  const blobs: Record<string, string> = {};

  if (!options.empty) {
    const seedBoxes: [string, string, string | null, string | null][] = [
      ["B-01", "Christmas decorations", "Garage, shelf 2", "Fragile. Keep on top."],
      ["B-02", "Camping gear", "Garage, shelf 2", null],
      ["B-03", "Winter clothes", "Attic", null],
      ["B-04", "Kids' keepsakes", "Attic", null],
      ["B-05", "Cables and chargers", null, null],
    ];
    tables.boxes = seedBoxes.map(([code, name, location, notes]) => ({ id: id(), code, name, location, notes, rev: 0, edited: {} }));
    const seed: [number, string, number, string | null][] = [
      [0, "String lights, warm white", 4, "One strand has a dead bulb"],
      [0, "Tree topper star", 1, null],
      [0, "Glass ornaments", 24, null],
      [0, "Stockings", 5, null],
      [1, "Two-person tent", 1, null],
      [1, "Sleeping bags", 2, null],
      [1, "Camp stove", 1, "Needs a new gas canister"],
      [1, "Headlamps", 3, null],
      [2, "Wool sweaters", 6, null],
      [2, "Ski gloves", 2, null],
      [3, "School artwork, 2021 to 2024", 1, null],
      [4, "HDMI cables", 3, null],
      [4, "USB-C chargers", 2, null],
    ];
    tables.items = seed.map(([b, name, quantity, notes]) => ({
      id: id(), box_id: tables.boxes[b].id, name, quantity, notes, rev: 0, edited: {},
    }));
  }

  const signedOut = typeof location !== "undefined" && new URLSearchParams(location.search).has("signedout");
  let state: AuthState = signedOut ? "signedOut" : "signedIn";
  const listeners = new Set<(s: AuthState) => void>();
  const emit = (s: AuthState) => {
    state = s;
    listeners.forEach((l) => l(s));
  };
  const reach = async () => {
    if (options.latency !== 0) await new Promise((r) => setTimeout(r, options.latency ?? 150));
    if (!navigator.onLine) throw new BackendError("Failed to fetch", true);
  };
  const find = (table: Table, rowId: string) => tables[table].find((r) => r.id === rowId);
  const pick = <K extends string>(row: Row, keys: K[]) => Object.fromEntries(keys.map((k) => [k, row[k] ?? null]));

  return {
    linkError: null,
    onAuth(l) {
      listeners.add(l);
      l(state);
      return () => void listeners.delete(l);
    },
    async signIn(_email, password) {
      await reach();
      if (password === "wrong") throw new Error("Invalid login credentials");
      emit("signedIn");
    },
    async signOut() {
      emit("signedOut");
    },
    async sendPasswordReset() {},
    async setPassword() {
      emit("signedIn");
    },

    async load(): Promise<Data> {
      await reach();
      return copy({
        boxes: [...tables.boxes].sort((a, b) => a.code.localeCompare(b.code)).map((r) => pick(r, ["id", "code", "name", "location", "notes"])),
        items: [...tables.items].sort((a, b) => a.name.localeCompare(b.name)).map((r) => pick(r, ["id", "box_id", "name", "quantity", "notes"])),
        photos: tables.photos.map((r) => pick(r, ["id", "box_id", "path"])),
      }) as unknown as Data;
    },
    async get(table, rowId) {
      await reach();
      const row = find(table, rowId);
      return row ? copy(row) : null;
    },
    async find(table, match) {
      await reach();
      return copy(tables[table].filter((r) => Object.entries(match).every(([k, v]) => r[k] === v)));
    },
    async allCodes() {
      await reach();
      return tables.boxes.map((b) => b.code);
    },
    async insert(table, row) {
      await reach();
      if (find(table, row.id)) return "duplicate-id";
      if (table === "boxes" && tables.boxes.some((b) => b.code === row.code)) return "duplicate-code";
      if (table !== "boxes" && !find("boxes", row.box_id)) return "missing-box";
      tables[table].push({ rev: 0, edited: {}, ...copy(row) });
      return "ok";
    },
    async update(table, rowId, rev, values) {
      await reach();
      const row = find(table, rowId);
      if (!row || (row.rev ?? 0) !== rev) return false;
      if ("box_id" in values && !find("boxes", values.box_id as string)) throw new BackendError("the box no longer exists", false);
      Object.assign(row, copy(values), { rev: rev + 1 });
      return true;
    },
    async remove(table, rowId, rev) {
      await reach();
      const row = find(table, rowId);
      if (!row || (rev !== undefined && (row.rev ?? 0) !== rev)) return "missed";
      if (table === "boxes" && (tables.items.some((i) => i.box_id === rowId) || tables.photos.some((p) => p.box_id === rowId))) {
        return "not-empty";
      }
      tables[table] = tables[table].filter((r) => r.id !== rowId);
      return "ok";
    },
    async putTombstone(t) {
      await reach();
      tombstones.set(t.id, copy(t));
    },
    async getTombstone(rowId) {
      await reach();
      const t = tombstones.get(rowId);
      return t ? copy(t) : null;
    },
    async dropTombstone(rowId) {
      await reach();
      tombstones.delete(rowId);
    },

    async uploadPhoto(path, image) {
      await reach();
      blobs[path] ??= URL.createObjectURL(image);
    },
    async removeFiles(paths) {
      await reach();
      for (const p of paths) delete blobs[p];
    },
    async photoUrls(paths) {
      await reach();
      return Object.fromEntries(paths.filter((p) => blobs[p]).map((p) => [p, blobs[p]]));
    },
  };
}
