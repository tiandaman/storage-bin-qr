// In-memory stand-in for Supabase, used only by `npm run dev` and the demo build
// so the screens can be tried and tested without touching real data. It refuses
// to answer while the browser is offline, like the real server, so offline mode
// can be tried too (DevTools > Network > Offline).
import type { AuthState, Box, Data, Item, Photo } from "../types";
import { type Backend, BackendError } from "./backend";

let n = 0;
const id = () => `demo-${++n}`;

export function createMemoryBackend(): Backend {
  const boxes: Box[] = [
    { id: id(), code: "B-01", name: "Christmas decorations", location: "Garage, shelf 2", notes: "Fragile. Keep on top." },
    { id: id(), code: "B-02", name: "Camping gear", location: "Garage, shelf 2", notes: null },
    { id: id(), code: "B-03", name: "Winter clothes", location: "Attic", notes: null },
    { id: id(), code: "B-04", name: "Kids' keepsakes", location: "Attic", notes: null },
    { id: id(), code: "B-05", name: "Cables and chargers", location: null, notes: null },
  ];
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
  let items: Item[] = seed.map(([b, name, quantity, notes]) => ({ id: id(), box_id: boxes[b].id, name, quantity, notes }));
  let photos: Photo[] = [];
  const blobs: Record<string, string> = {};

  const signedOut = new URLSearchParams(location.search).has("signedout");
  let state: AuthState = signedOut ? "signedOut" : "signedIn";
  const listeners = new Set<(s: AuthState) => void>();
  const emit = (s: AuthState) => {
    state = s;
    listeners.forEach((l) => l(s));
  };
  const byCode = (a: Box, b: Box) => a.code.localeCompare(b.code);
  const reach = async () => {
    await new Promise((r) => setTimeout(r, 150));
    if (!navigator.onLine) throw new BackendError("Failed to fetch", true);
  };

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
      return structuredClone({
        boxes: [...boxes].sort(byCode),
        items: [...items].sort((a, b) => a.name.localeCompare(b.name)),
        photos: [...photos],
      });
    },
    async insertBox(box) {
      await reach();
      if (boxes.some((b) => b.id === box.id)) return;
      if (boxes.some((b) => b.code === box.code)) throw new BackendError("another box already uses that code", false);
      boxes.push({ ...box });
    },
    async updateBox(boxId, input) {
      await reach();
      const box = boxes.find((b) => b.id === boxId);
      if (box) Object.assign(box, input);
    },
    async deleteBox(boxId) {
      await reach();
      const at = boxes.findIndex((b) => b.id === boxId);
      if (at >= 0) boxes.splice(at, 1);
      items = items.filter((i) => i.box_id !== boxId);
      photos = photos.filter((p) => p.box_id !== boxId);
    },
    async insertItem(item) {
      await reach();
      if (items.some((i) => i.id === item.id)) return;
      if (!boxes.some((b) => b.id === item.box_id)) throw new BackendError("the box it belongs to was deleted", false);
      items.push({ ...item });
    },
    async updateItem(itemId, patch) {
      await reach();
      const item = items.find((i) => i.id === itemId);
      if (item) Object.assign(item, patch);
    },
    async deleteItem(itemId) {
      await reach();
      items = items.filter((i) => i.id !== itemId);
    },
    async insertPhoto(photo, image) {
      await reach();
      blobs[photo.path] = URL.createObjectURL(image);
      if (!photos.some((p) => p.id === photo.id)) photos.push({ ...photo });
    },
    async deletePhoto(photo) {
      await reach();
      photos = photos.filter((p) => p.id !== photo.id);
    },
    async photoUrls(paths) {
      await reach();
      return Object.fromEntries(paths.filter((p) => blobs[p]).map((p) => [p, blobs[p]]));
    },
  };
}
