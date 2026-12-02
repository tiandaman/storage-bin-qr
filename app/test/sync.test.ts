// Two (or three) phones sharing one server, each able to go offline, to check every
// way their changes can clash. Run with `npm test`.
import "./setup";
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Backend, BackendError } from "../src/store/backend";
import { createMemoryBackend } from "../src/store/memoryStore";
import { createOfflineStore } from "../src/store/offlineStore";
import type { Store, SyncState } from "../src/store/store";

let time = Date.parse("2026-12-01T09:00:00Z");
const clock = () => (time += 1000);

interface Phone {
  store: Store;
  offline: boolean;
  sync: SyncState;
  /** Brings the phone online and syncs. */
  connect(): Promise<void>;
  box(code: string): Promise<{ id: string; code: string; name: string; location: string | null; notes: string | null } | undefined>;
  item(name: string): Promise<{ id: string; box_id: string; name: string; quantity: number; notes: string | null } | undefined>;
  items(code: string): Promise<string[]>;
}

async function phone(server: Backend): Promise<Phone> {
  const p = { offline: false } as Phone;
  const backend = new Proxy(server, {
    get(target, key) {
      const value = (target as any)[key];
      if (typeof value !== "function" || key === "onAuth") return value;
      return (...args: unknown[]) =>
        p.offline ? Promise.reject(new BackendError("Failed to fetch", true)) : value.apply(target, args);
    },
  });
  const real = await createOfflineStore(backend, { now: clock });
  real.onSync((s) => (p.sync = s));
  // Each change waits for its sync attempt, like a phone left alone for a moment.
  const changes = ["createBox", "updateBox", "deleteBox", "addItem", "updateItem", "deleteItem", "addPhoto", "deletePhoto"];
  p.store = new Proxy(real, {
    get(target, key) {
      const value = (target as any)[key];
      if (!changes.includes(key as string)) return value;
      return async (...args: unknown[]) => {
        await value.apply(target, args);
        await target.syncNow();
      };
    },
  });
  p.connect = async () => {
    p.offline = false;
    await p.store.syncNow();
  };
  const data = () => p.store.load();
  p.box = async (code) => (await data()).boxes.find((b) => b.code === code);
  p.item = async (name) => (await data()).items.find((i) => i.name === name);
  p.items = async (code) => {
    const d = await data();
    const box = d.boxes.find((b) => b.code === code);
    return d.items.filter((i) => i.box_id === box?.id).map((i) => i.name).sort();
  };
  await p.store.load();
  return p;
}

/** A server with box B-01 "Tools" (Garage) holding Hammer ×4 and Saw, and two synced phones. */
async function world() {
  const server = createMemoryBackend({ empty: true, latency: 0 });
  const seed = await phone(server);
  await seed.store.createBox("B-01", { name: "Tools", location: "Garage", notes: null });
  const tools = (await seed.box("B-01"))!;
  await seed.store.addItem(tools.id, "Hammer", 4);
  await seed.store.addItem(tools.id, "Saw", 1);
  await seed.store.syncNow();
  const A = await phone(server);
  const B = await phone(server);
  return { server, A, B, tools };
}

const notices = (p: Phone) => p.sync.notices.join("\n");
const boxInput = (b: { name: string; location: string | null; notes: string | null }) =>
  ({ name: b.name, location: b.location, notes: b.notes });

test("different fields of the same box changed on two phones: both kept", async () => {
  const { A, B, tools } = await world();
  A.offline = B.offline = true;
  await A.store.updateBox(tools.id, { ...boxInput(tools), name: "Hand tools" });
  await B.store.updateBox(tools.id, { ...boxInput(tools), location: "Shed" });
  await A.connect();
  await B.connect();
  await A.store.syncNow();
  for (const p of [A, B]) {
    const box = (await p.box("B-01"))!;
    assert.equal(box.name, "Hand tools");
    assert.equal(box.location, "Shed");
  }
  assert.equal(notices(A) + notices(B), "");
});

test("same field: the later change wins even when it syncs first", async () => {
  const { A, B, tools } = await world();
  A.offline = true;
  await A.store.updateBox(tools.id, { ...boxInput(tools), name: "Older name" }); // offline, earlier
  await B.store.updateBox(tools.id, { ...boxInput(tools), name: "Newer name" }); // online, later
  await A.connect();
  assert.equal((await A.box("B-01"))!.name, "Newer name");
  assert.match(notices(A), /changed the name of B-01 to "Newer name" after you changed it to "Older name"/);
});

test("same field: the later change wins when it syncs last", async () => {
  const { A, B, tools } = await world();
  B.offline = true;
  await A.store.updateBox(tools.id, { ...boxInput(tools), name: "Older name" }); // online, earlier
  await B.store.updateBox(tools.id, { ...boxInput(tools), name: "Newer name" }); // offline, later
  await B.connect();
  await A.store.syncNow();
  assert.equal((await A.box("B-01"))!.name, "Newer name");
  assert.equal(notices(B), "");
});

test("counts changed on two phones combine", async () => {
  const { A, B } = await world();
  const hammer = (await A.item("Hammer"))!;
  A.offline = B.offline = true;
  await A.store.updateItem(hammer.id, { quantity: 3 }); // took one
  await B.store.updateItem(hammer.id, { quantity: 2 }); // took two
  await A.connect();
  await B.connect();
  assert.equal((await B.item("Hammer"))!.quantity, 1);
  assert.match(notices(B), /count of "Hammer" was changed on two devices.*now 1/);
});

test("counts set to the same number on both phones aren't doubled", async () => {
  const { A, B } = await world();
  const hammer = (await A.item("Hammer"))!;
  A.offline = B.offline = true;
  await A.store.updateItem(hammer.id, { quantity: 6 });
  await B.store.updateItem(hammer.id, { quantity: 6 });
  await A.connect();
  await B.connect();
  assert.equal((await B.item("Hammer"))!.quantity, 6);
});

test("new boxes with the same code and different names: the second gets the next code", async () => {
  const { A, B } = await world();
  A.offline = B.offline = true;
  await A.store.createBox("B-02", { name: "Paint", location: null, notes: null });
  await B.store.createBox("B-02", { name: "Books", location: null, notes: null });
  const books = (await B.box("B-02"))!;
  await B.store.addItem(books.id, "Atlas", 1);
  await A.connect();
  await B.connect();
  assert.equal((await B.box("B-02"))!.name, "Paint");
  assert.equal((await B.box("B-03"))!.name, "Books");
  assert.deepEqual(await B.items("B-03"), ["Atlas"]);
  assert.match(notices(B), /"Books" is now B-03: another device used B-02 first. Reprint its label./);
});

test("new boxes with the same code and name: combined into one, with everything from both", async () => {
  const { A, B } = await world();
  A.offline = B.offline = true;
  await A.store.createBox("B-02", { name: "Paint", location: null, notes: null });
  await B.store.createBox("B-02", { name: "paint ", location: "Shed", notes: null });
  await A.store.addItem((await A.box("B-02"))!.id, "Brushes", 1);
  await B.store.addItem((await B.box("B-02"))!.id, "Rollers", 2);
  await A.connect();
  await B.connect();
  await A.store.syncNow();
  for (const p of [A, B]) {
    assert.equal((await p.store.load()).boxes.length, 2);
    assert.deepEqual(await p.items("B-02"), ["Brushes", "Rollers"]);
    assert.equal((await p.box("B-02"))!.location, "Shed"); // filled in from B
  }
  assert.match(notices(B), /B-02 was also set up on another device, so the two were combined/);
});

test("the same printed label set up on two phones: combined even with different names", async () => {
  const { A, B } = await world();
  A.offline = B.offline = true;
  await A.store.createBox("B-07", { name: "Paint", location: null, notes: null }, true);
  await B.store.createBox("B-07", { name: "Painting stuff", location: null, notes: null }, true);
  await B.store.addItem((await B.box("B-07"))!.id, "Tape", 1);
  await A.connect();
  await B.connect();
  assert.equal((await B.store.load()).boxes.length, 2);
  assert.equal((await B.box("B-07"))!.name, "Paint");
  assert.deepEqual(await B.items("B-07"), ["Tape"]);
  assert.match(notices(B), /combined into one box. It's called "Paint"/);
});

test("the same item added to the same box on two phones: combined, larger count kept", async () => {
  const { A, B, tools } = await world();
  A.offline = B.offline = true;
  await A.store.addItem(tools.id, "Drill", 1);
  await B.store.addItem(tools.id, "drill", 2);
  await A.connect();
  await B.connect();
  await A.store.syncNow();
  for (const p of [A, B]) {
    assert.deepEqual(await p.items("B-01"), ["Drill", "Hammer", "Saw"]);
    assert.equal((await p.item("Drill"))!.quantity, 2);
  }
});

test("an item already in the box isn't merged with a new one of the same name", async () => {
  const { A, tools } = await world();
  await A.store.addItem(tools.id, "Saw", 1); // the phone saw the first Saw, so this is a second one
  await A.store.syncNow();
  assert.equal((await A.store.load()).items.filter((i) => i.name === "Saw").length, 2);
});

test("deleted on one phone, changed earlier on another: stays deleted", async () => {
  const { A, B } = await world();
  const saw = (await A.item("Saw"))!;
  B.offline = true;
  await B.store.updateItem(saw.id, { notes: "Blunt" }); // earlier, offline
  await A.store.deleteItem(saw.id); // later, online
  await B.connect();
  assert.equal(await B.item("Saw"), undefined);
  assert.match(notices(B), /Your change to "Saw" was dropped because it was deleted on another device/);
});

test("deleted on one phone, changed later on another: comes back with the change", async () => {
  const { A, B } = await world();
  const saw = (await A.item("Saw"))!;
  B.offline = true;
  await A.store.deleteItem(saw.id); // earlier, online
  await B.store.updateItem(saw.id, { notes: "Blunt" }); // later, offline
  await B.connect();
  await A.store.syncNow();
  assert.equal((await A.item("Saw"))!.notes, "Blunt");
  assert.match(notices(B), /"Saw" was deleted on another device, but your later change brought it back/);
});

test("changed on one phone after another phone (offline) deleted it: kept", async () => {
  const { A, B } = await world();
  const saw = (await A.item("Saw"))!;
  A.offline = true;
  await A.store.deleteItem(saw.id); // earlier, offline
  await B.store.updateItem(saw.id, { quantity: 2 }); // later, online
  await A.connect();
  assert.equal((await A.item("Saw"))!.quantity, 2);
  assert.match(notices(A), /"Saw" wasn't deleted because another device changed it after you deleted it/);
});

test("both phones delete the same thing: no fuss", async () => {
  const { A, B } = await world();
  const saw = (await A.item("Saw"))!;
  A.offline = B.offline = true;
  await A.store.deleteItem(saw.id);
  await B.store.deleteItem(saw.id);
  await A.connect();
  await B.connect();
  assert.equal(await B.item("Saw"), undefined);
  assert.equal(notices(A) + notices(B), "");
});

test("box deleted while another phone (offline) added to it: box comes back with only the new item", async () => {
  const { A, B, tools } = await world();
  B.offline = true;
  await B.store.addItem(tools.id, "Pliers", 1);
  await A.store.deleteBox(tools, []); // deletes Hammer and Saw, which A saw
  await B.connect();
  await A.store.syncNow();
  assert.deepEqual(await A.items("B-01"), ["Pliers"]);
  assert.match(notices(B), /B-01 was deleted on another device, but it was brought back because you added "Pliers" to it/);
});

test("box deleted offline after another phone added to it: box kept with only the new item", async () => {
  const { A, B, tools } = await world();
  A.offline = true;
  await A.store.deleteBox(tools, []);
  await B.store.addItem(tools.id, "Pliers", 1);
  await A.connect();
  assert.deepEqual(await A.items("B-01"), ["Pliers"]);
  assert.match(notices(A), /B-01 wasn't deleted because another device added or changed "Pliers" in it/);
});

test("box deleted while an item was moved into it elsewhere: box comes back", async () => {
  const { A, B } = await world();
  await A.store.createBox("B-02", { name: "Spare", location: null, notes: null });
  const spare = (await A.box("B-02"))!;
  await A.store.addItem(spare.id, "Glue", 1);
  await A.store.syncNow();
  await B.store.syncNow();
  const hammer = (await B.item("Hammer"))!;
  B.offline = true;
  await A.store.deleteBox(spare, []);
  await B.store.updateItem(hammer.id, { box_id: spare.id });
  await B.connect();
  assert.deepEqual(await B.items("B-02"), ["Hammer"]);
  assert.match(notices(B), /B-02 was deleted on another device, but it was brought back because you moved "Hammer" into it/);
});

test("item moved to different boxes on two phones: the later move wins", async () => {
  const { A, B } = await world();
  await A.store.createBox("B-02", { name: "Shelf", location: null, notes: null });
  await A.store.createBox("B-03", { name: "Van", location: null, notes: null });
  await A.store.syncNow();
  await B.store.syncNow();
  const hammer = (await A.item("Hammer"))!;
  A.offline = B.offline = true;
  await A.store.updateItem(hammer.id, { box_id: (await A.box("B-02"))!.id }); // earlier
  await B.store.updateItem(hammer.id, { box_id: (await B.box("B-03"))!.id }); // later
  await B.connect();
  await A.connect();
  assert.deepEqual(await A.items("B-03"), ["Hammer"]);
  assert.match(notices(A), /"Hammer" was moved on another device after you moved it/);
});

test("moved on one phone, renamed on another: both kept", async () => {
  const { A, B } = await world();
  await A.store.createBox("B-02", { name: "Shelf", location: null, notes: null });
  await A.store.syncNow();
  await B.store.syncNow();
  const hammer = (await A.item("Hammer"))!;
  A.offline = B.offline = true;
  await A.store.updateItem(hammer.id, { box_id: (await A.box("B-02"))!.id });
  await B.store.updateItem(hammer.id, { name: "Claw hammer" });
  await A.connect();
  await B.connect();
  assert.deepEqual(await B.items("B-02"), ["Claw hammer"]);
});

test("a deleted box brought back after its code was reused gets a new code", async () => {
  const { A, B, tools } = await world();
  B.offline = true;
  await B.store.addItem(tools.id, "Pliers", 1);
  await A.store.deleteBox(tools, []);
  await A.store.createBox("B-01", { name: "Garden", location: null, notes: null });
  await B.connect();
  assert.equal((await B.box("B-01"))!.name, "Garden");
  assert.equal((await B.box("B-02"))!.name, "Tools");
  assert.deepEqual(await B.items("B-02"), ["Pliers"]);
  assert.match(notices(B), /Its code B-01 was taken meanwhile, so it's now B-02. Reprint its label./);
});

test("a photo added to a box that got combined with another follows it", async () => {
  const { A, B } = await world();
  A.offline = B.offline = true;
  await A.store.createBox("B-02", { name: "Paint", location: null, notes: null });
  await B.store.createBox("B-02", { name: "Paint", location: null, notes: null });
  await B.store.addPhoto((await B.box("B-02"))!.id, new Blob(["jpeg"], { type: "image/jpeg" }));
  await A.connect();
  await B.connect();
  const d = await B.store.load();
  const box = d.boxes.find((b) => b.code === "B-02")!;
  assert.equal(d.photos.length, 1);
  assert.equal(d.photos[0].box_id, box.id);
  assert.equal(B.sync.pending, 0);
});

test("three phones editing the same box offline: each field ends with its latest change", async () => {
  const { server, A, B, tools } = await world();
  const C = await phone(server);
  A.offline = B.offline = C.offline = true;
  await A.store.updateBox(tools.id, { ...boxInput(tools), name: "A1", notes: "from A" });
  await B.store.updateBox(tools.id, { ...boxInput(tools), name: "B1" });
  await C.store.updateBox(tools.id, { ...boxInput(tools), location: "Loft" });
  await C.connect();
  await B.connect();
  await A.connect();
  await B.store.syncNow();
  const box = (await B.box("B-01"))!;
  assert.deepEqual([box.name, box.location, box.notes], ["B1", "Loft", "from A"]);
});

test("nothing is lost while a phone stays offline, and it all goes when it reconnects", async () => {
  const { A, B, tools } = await world();
  A.offline = true;
  await A.store.addItem(tools.id, "Level", 1);
  await A.store.syncNow();
  await A.store.syncNow();
  assert.equal(A.sync.pending, 1);
  assert.equal(A.sync.online, false);
  await A.connect();
  await B.store.syncNow();
  assert.deepEqual(await B.items("B-01"), ["Hammer", "Level", "Saw"]);
});

test("two phones syncing at the same moment don't overwrite each other", async () => {
  const { A, B, tools } = await world();
  const hammer = (await A.item("Hammer"))!;
  A.offline = B.offline = true;
  await A.store.updateItem(hammer.id, { quantity: 3, notes: "Red handle" });
  await B.store.updateItem(hammer.id, { quantity: 2, name: "Claw hammer" });
  await A.store.updateBox(tools.id, { ...boxInput(tools), notes: "Heavy" });
  await B.store.updateBox(tools.id, { ...boxInput(tools), location: "Van" });
  await Promise.all([A.connect(), B.connect()]);
  await Promise.all([A.store.syncNow(), B.store.syncNow()]);
  const item = (await A.item("Claw hammer"))!;
  assert.deepEqual([item.quantity, item.notes], [1, "Red handle"]);
  const box = (await B.box("B-01"))!;
  assert.deepEqual([box.notes, box.location], ["Heavy", "Van"]);
});
