// How a queued change is sent, and what happens when another device got there first.
//
// The rules, in plain words (README "When two devices clash" has the same list):
//
//  1. Different fields of the same box or item, changed on two devices: both kept.
//  2. The same field changed on two devices: the change made LATEST wins, whichever
//     device syncs first. The other device is told what it lost.
//  3. Item counts changed on two devices: the changes are combined
//     (4 → 3 on one phone and 4 → 2 on the other gives 1).
//  4. Two devices create a box with the same code:
//       - same name, or created by scanning the same printed label: it's the same
//         box, so the two are combined into one;
//       - otherwise they're different boxes: the one synced second gets the next
//         free code and its device is told to reprint the label.
//  5. The same item (same name) added to the same box on two devices: combined into
//     one, keeping the larger count.
//  6. Deleted on one device, changed on another: the action made latest wins. A change
//     made after the delete brings the thing back; one made before is dropped.
//  7. Deleting a box removes only what the deleting device saw in it. If another
//     device added or moved something into it, the box stays with just those things.
//     The same goes for adding to a box another device has already deleted: the box
//     comes back, holding only the new things.
//  8. Both devices delete the same thing: nothing to settle.
//
// An online device simply syncs first; the rules above don't depend on sync order.

import { nextCode } from "../lib";
import type { Photo } from "../types";
import { type Backend, BackendError, type Row, type Table } from "./backend";
import type { Op } from "./ops";

export interface Outcome {
  notices: string[];
  /** Ids in later queued changes that now mean another row (two boxes or items were combined). */
  remap?: [from: string, to: string];
}

interface Ctx {
  b: Backend;
  op: Op;
  notices: string[];
  image: (path: string) => Promise<Blob | undefined>;
}

const TRIES = 6;
const busy = () => new BackendError("Someone else was saving at the same moment.", true);
const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);
const sameText = (a: unknown, b: unknown) =>
  String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();
const changedAfter = (row: Row, at: string) => Object.values(row.edited ?? {}).some((t) => t > at);
const stamp = (keys: string[], at: string) => Object.fromEntries(keys.map((k) => [k, at]));
const FIELD: Record<string, string> = { name: "name", location: "place", notes: "notes", quantity: "count" };
const show = (v: unknown) => (v === null || v === undefined || v === "" ? "empty" : `"${v}"`);

export async function send(b: Backend, op: Op, image: Ctx["image"]): Promise<Outcome> {
  const ctx: Ctx = { b, op, notices: [], image };
  let remap: Outcome["remap"];
  switch (op.kind) {
    case "createBox": remap = await createBox(ctx, op); break;
    case "updateBox": await updateFields(ctx, "boxes", op.id, op.code, op.patch, op.base); break;
    case "deleteBox": await deleteBox(ctx, op); break;
    case "addItem": remap = await addItem(ctx, op); break;
    case "updateItem": await updateFields(ctx, "items", op.id, `"${op.name}"`, op.patch, op.base); break;
    case "deleteItem": await deleteItem(ctx, op.id, op.name); break;
    case "addPhoto": await addPhoto(ctx, op.photo); break;
    case "deletePhoto": await deletePhoto(ctx, op.photo); break;
  }
  return { notices: ctx.notices, remap };
}

/* ---------- boxes ---------- */

async function freeCode(b: Backend) {
  return nextCode(await b.allCodes());
}

async function createBox(ctx: Ctx, op: Extract<Op, { kind: "createBox" }>): Promise<Outcome["remap"]> {
  const { b } = ctx;
  let box = { ...op.box };
  for (let i = 0; i < TRIES; i++) {
    const other = (await b.find("boxes", { code: box.code }))[0];
    if (other?.id === box.id) return; // sent before; the reply just got lost
    if (!other) {
      const r = await b.insert("boxes", { ...box, rev: 0, edited: {} });
      if (r === "ok" || r === "duplicate-id") {
        if (box.code !== op.box.code) {
          ctx.notices.push(`"${box.name}" is now ${box.code}: another device used ${op.box.code} first. Reprint its label.`);
        }
        return;
      }
      continue; // someone took the code a moment ago: look again
    }
    if (op.fromLabel || sameText(other.name, box.name)) {
      // The same physical box, set up on two devices: combine. Fill in anything theirs left blank.
      const fill: Record<string, unknown> = {};
      for (const k of ["location", "notes"] as const) if (!other[k] && box[k]) fill[k] = box[k];
      if (Object.keys(fill).length) {
        const edited = { ...other.edited, ...stamp(Object.keys(fill), op.at) };
        if (!(await b.update("boxes", other.id, other.rev ?? 0, { ...fill, edited }))) continue;
      }
      const called = sameText(other.name, box.name) ? "" : ` It's called "${other.name}".`;
      ctx.notices.push(`${box.code} was also set up on another device, so the two were combined into one box.${called}`);
      return [box.id, other.id];
    }
    // A different box that happens to have the same code: give ours the next free one.
    box = { ...box, code: await freeCode(b) };
  }
  throw busy();
}

/** Makes sure a box exists, bringing it back if it was deleted. Returns it, or null if it's gone for good. */
async function ensureBox(ctx: Ctx, boxId: string, because: string): Promise<Row | null> {
  const found = await ctx.b.get("boxes", boxId);
  if (found) return found;
  const t = await ctx.b.getTombstone(boxId);
  if (!t) return null;
  return restore(ctx, t.row, "boxes", `${t.row.code} was deleted on another device, but it was brought back because you ${because}.`);
}

/** Puts a deleted row back. Boxes whose code was taken meanwhile get a new one. */
async function restore(ctx: Ctx, row: Row, table: Table, notice: string): Promise<Row> {
  const { b } = ctx;
  const back: Row = { ...row, rev: 0 };
  delete back.created_at;
  for (let i = 0; i < TRIES; i++) {
    const r = await b.insert(table, back);
    if (r === "ok" || r === "duplicate-id") {
      if (table === "boxes" && back.code !== row.code) {
        notice += ` Its code ${row.code} was taken meanwhile, so it's now ${back.code}. Reprint its label.`;
      }
      await b.dropTombstone(row.id);
      ctx.notices.push(notice);
      return back;
    }
    if (r === "duplicate-code") back.code = await freeCode(b);
    else if (r === "missing-box") {
      if (!(await ensureBox(ctx, back.box_id, `changed something in it`))) throw new BackendError("its box no longer exists", false);
    }
  }
  throw busy();
}

async function deleteBox(ctx: Ctx, op: Extract<Op, { kind: "deleteBox" }>) {
  const { b } = ctx;
  // Only what this device saw in the box. Something moved out since stays where it is now.
  for (const id of op.items) await removeItem(ctx, id, op.at, op.id);
  for (const photo of op.photos) await deletePhoto(ctx, photo);

  for (let i = 0; i < TRIES; i++) {
    const box = await b.get("boxes", op.id);
    if (!box) return;
    const items = await b.find("items", { box_id: op.id });
    const photos = await b.find("photos", { box_id: op.id });
    if (items.length || photos.length) {
      const things = [...items.map((it) => `"${it.name}"`), ...(photos.length ? [photos.length === 1 ? "a photo" : `${photos.length} photos`] : [])];
      ctx.notices.push(`${op.code} wasn't deleted because another device added or changed ${things.join(", ")} in it. The rest of what you removed is gone.`);
      return;
    }
    if (changedAfter(box, op.at)) {
      ctx.notices.push(`${op.code} wasn't deleted because another device changed it after you deleted it.`);
      return;
    }
    await b.putTombstone({ id: box.id, tbl: "boxes", row: box, deleted_at: op.at });
    const r = await b.remove("boxes", box.id, box.rev);
    if (r === "ok") return;
  }
  throw busy();
}

/* ---------- items ---------- */

/** Deletes an item unless someone changed it after `at`. With `inBox`, leaves it alone if it was moved out. */
async function removeItem(ctx: Ctx, id: string, at: string, inBox?: string): Promise<"deleted" | "kept" | "gone"> {
  const { b } = ctx;
  for (let i = 0; i < TRIES; i++) {
    const row = await b.get("items", id);
    if (!row) return "gone";
    if (inBox && row.box_id !== inBox) return "kept";
    if (changedAfter(row, at)) return "kept";
    await b.putTombstone({ id, tbl: "items", row, deleted_at: at });
    if ((await b.remove("items", id, row.rev)) === "ok") return "deleted";
  }
  throw busy();
}

async function deleteItem(ctx: Ctx, id: string, name: string) {
  if ((await removeItem(ctx, id, ctx.op.at)) === "kept") {
    ctx.notices.push(`"${name}" wasn't deleted because another device changed it after you deleted it.`);
  }
}

async function addItem(ctx: Ctx, op: Extract<Op, { kind: "addItem" }>): Promise<Outcome["remap"]> {
  const { b } = ctx;
  const item = op.item;
  for (let i = 0; i < TRIES; i++) {
    if (await b.get("items", item.id)) return; // sent before
    const box = await ensureBox(ctx, item.box_id, `added "${item.name}" to it`);
    if (!box) {
      ctx.notices.push(`"${item.name}" couldn't be added because its box no longer exists.`);
      return;
    }
    // The same thing added to this box on another device, which this one hadn't seen?
    const twin = (await b.find("items", { box_id: item.box_id })).find(
      (r) => r.id !== item.id && !op.siblings.includes(r.id) && sameText(r.name, item.name),
    );
    if (twin) {
      const values: Record<string, unknown> = {};
      if (item.quantity > twin.quantity) values.quantity = item.quantity;
      if (item.notes && !sameText(item.notes, twin.notes)) values.notes = twin.notes ? `${twin.notes} / ${item.notes}` : item.notes;
      if (Object.keys(values).length) {
        const edited = { ...twin.edited, ...stamp(Object.keys(values), op.at) };
        if (!(await b.update("items", twin.id, twin.rev ?? 0, { ...values, edited }))) continue;
      }
      ctx.notices.push(`"${item.name}" was also added to ${box.code} on another device, so the two were combined.`);
      return [item.id, twin.id];
    }
    const r = await b.insert("items", { ...item, rev: 0, edited: {} });
    if (r === "ok" || r === "duplicate-id") return;
    // "missing-box": the box was deleted a moment ago; loop round and bring it back.
  }
  throw busy();
}

/* ---------- edits to boxes and items ---------- */

async function updateFields(
  ctx: Ctx,
  table: "boxes" | "items",
  id: string,
  label: string,
  patch: Record<string, any>,
  base: Record<string, any>,
) {
  const { b, op } = ctx;
  for (let i = 0; i < TRIES; i++) {
    const notices: string[] = [];
    const row = await b.get(table, id);
    if (!row) {
      const t = await b.getTombstone(id);
      if (t && op.at > t.deleted_at) {
        // Changed after it was deleted elsewhere: bring it back, with the change.
        const back: Row = { ...t.row, ...patch, edited: { ...t.row.edited, ...stamp(Object.keys(patch), op.at) } };
        if (table === "items" && !(await ensureBox(ctx, back.box_id, `changed ${label} in it`))) {
          ctx.notices.push(`Your change to ${label} was dropped because its box was deleted on another device.`);
          return;
        }
        await restore(ctx, back, table, `${label} was deleted on another device, but your later change brought it back.`);
      } else {
        ctx.notices.push(`Your change to ${label} was dropped because it was deleted on another device.`);
      }
      return;
    }

    const values: Record<string, unknown> = {};
    const edited = { ...row.edited };
    for (const k of Object.keys(patch)) {
      const mine = patch[k];
      const theirs = row[k];
      if (same(theirs, mine)) continue;
      const untouched = k in base && same(theirs, base[k]);
      if (untouched || (k === "quantity" && typeof base[k] === "number")) {
        // Nobody else changed it, or it's a count: counts combine (both sets of +/- apply).
        values[k] = untouched ? mine : Math.max(1, theirs + (mine - base[k]));
        if (!untouched) notices.push(`The count of ${label} was changed on two devices, so the changes were combined: it's now ${values[k]}.`);
      } else if (!edited[k] || edited[k] <= op.at) {
        values[k] = mine; // ours is the later change
      } else if (k === "box_id") {
        notices.push(`${label} was moved on another device after you moved it, so it stays where they put it.`);
        continue;
      } else {
        notices.push(`Another device changed the ${FIELD[k] ?? k} of ${label} to ${show(theirs)} after you changed it to ${show(mine)}, so theirs was kept.`);
        continue;
      }
      edited[k] = op.at;
    }
    if (typeof values.box_id === "string") {
      const target = await ensureBox(ctx, values.box_id, `moved ${label} into it`);
      if (!target) {
        delete values.box_id;
        notices.push(`${label} couldn't be moved because the box no longer exists.`);
      }
    }
    if (!Object.keys(values).length || (await b.update(table, id, row.rev ?? 0, { ...values, edited }))) {
      ctx.notices.push(...notices);
      return;
    }
  }
  throw busy();
}

/* ---------- photos ---------- */

async function addPhoto(ctx: Ctx, photo: Photo) {
  const { b } = ctx;
  const image = await ctx.image(photo.path);
  if (!image) throw new Error("The photo is no longer on this device.");
  for (let i = 0; i < TRIES; i++) {
    if (!(await ensureBox(ctx, photo.box_id, "added a photo to it"))) {
      ctx.notices.push("A photo couldn't be added because its box no longer exists.");
      return;
    }
    await b.uploadPhoto(photo.path, image);
    const r = await b.insert("photos", { ...photo });
    if (r === "ok" || r === "duplicate-id") return;
  }
  throw busy();
}

async function deletePhoto(ctx: Ctx, photo: Photo) {
  await ctx.b.removeFiles([photo.path]);
  await ctx.b.remove("photos", photo.id);
}
