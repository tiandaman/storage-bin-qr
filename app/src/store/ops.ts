import type { Box, Data, Item, Photo } from "../types";

/** A field edit, with the value this device saw so the PC can merge it with other devices' edits. */
export type Change<T> = { from: T; to: T };
export type BoxChanges = Partial<{ name: Change<string>; location: Change<string | null>; notes: Change<string | null> }>;
export type ItemChanges = Partial<{
  name: Change<string>;
  quantity: Change<number>;
  notes: Change<string | null>;
  box_id: Change<string>;
  checked_out_to: Change<string | null>;
  checked_out_at: Change<number | null>;
}>;

type Body =
  | { type: "box.create"; box: Box }
  | { type: "box.update"; id: string; changes: BoxChanges }
  | { type: "box.delete"; id: string }
  | { type: "box.restore"; id: string; box: Box; items: Item[]; photos: Photo[] }
  | { type: "item.create"; item: Item }
  | { type: "item.update"; id: string; changes: ItemChanges }
  | { type: "item.delete"; id: string }
  | { type: "item.restore"; id: string; item: Item }
  | { type: "photo.create"; photo: Photo; image: ArrayBuffer }
  | { type: "photo.delete"; id: string }
  | { type: "photo.restore"; id: string; photo: Photo };

/** One saved change. Applied on the device first, then sent to the PC in order. */
export type Op = Body & { opId: string; at: number; by?: string };
export type QueuedOp = Op & { seq: number };

export const newOp = (body: Body, by?: string): Op => ({ ...body, opId: crypto.randomUUID(), at: Date.now(), by });

/** The edited fields that actually differ from what's on the device now. */
export function diff<T extends object>(current: T, next: Partial<T>): { [K in keyof T]?: Change<T[K]> } {
  const changes: { [K in keyof T]?: Change<T[K]> } = {};
  for (const key of Object.keys(next) as (keyof T)[]) {
    const to = (next[key] ?? null) as T[typeof key];
    const from = (current[key] ?? null) as T[typeof key];
    if (to !== from) changes[key] = { from, to };
  }
  return changes;
}

const byCode = (a: Box, b: Box) => a.code.localeCompare(b.code, undefined, { numeric: true });
const byName = (a: Item, b: Item) => a.name.localeCompare(b.name, undefined, { numeric: true });
const values = (changes: Record<string, Change<unknown> | undefined>) =>
  Object.fromEntries(Object.entries(changes).map(([k, c]) => [k, c?.to]));

const addMissing = <T extends { id: string }>(list: T[], extra: T[]) => [...list, ...extra.filter((x) => !list.some((y) => y.id === x.id))];

export function applyOp(data: Data, op: Op): Data {
  const stamp = { updated_by: op.by ?? null, updated_at: op.at };
  switch (op.type) {
    case "box.create":
      return data.boxes.some((b) => b.id === op.box.id) ? data : { ...data, boxes: [...data.boxes, { ...op.box, ...stamp }].sort(byCode) };
    case "box.update":
      return { ...data, boxes: data.boxes.map((b) => (b.id === op.id ? { ...b, ...values(op.changes), ...stamp } : b)) };
    case "box.delete":
      return {
        ...data,
        boxes: data.boxes.filter((b) => b.id !== op.id),
        items: data.items.filter((i) => i.box_id !== op.id),
        photos: data.photos.filter((p) => p.box_id !== op.id),
      };
    case "box.restore":
      return {
        ...data,
        boxes: addMissing(data.boxes, [op.box]).sort(byCode),
        items: addMissing(data.items, op.items).sort(byName),
        photos: addMissing(data.photos, op.photos),
      };
    case "item.create":
      return data.items.some((i) => i.id === op.item.id) ? data : { ...data, items: [...data.items, { ...op.item, ...stamp }].sort(byName) };
    case "item.update":
      return { ...data, items: data.items.map((i) => (i.id === op.id ? { ...i, ...values(op.changes), ...stamp } : i)).sort(byName) };
    case "item.delete":
      return { ...data, items: data.items.filter((i) => i.id !== op.id) };
    case "item.restore":
      return { ...data, items: addMissing(data.items, [op.item]).sort(byName) };
    case "photo.create":
      return data.photos.some((p) => p.id === op.photo.id) ? data : { ...data, photos: [...data.photos, op.photo] };
    case "photo.delete":
      return { ...data, photos: data.photos.filter((p) => p.id !== op.id) };
    case "photo.restore":
      return { ...data, photos: addMissing(data.photos, [op.photo]) };
  }
}

/** Drops anything whose box is gone, so a screen never shows an item without a box. */
export function tidy(data: Data): Data {
  const boxes = new Set(data.boxes.map((b) => b.id));
  return { ...data, items: data.items.filter((i) => boxes.has(i.box_id)), photos: data.photos.filter((p) => boxes.has(p.box_id)) };
}

/** Points waiting changes at the box that two devices' copies were merged into. */
export function remapBox(op: QueuedOp, from: string, to: string): QueuedOp | null {
  const swap = (value: string) => (value === from ? to : value);
  switch (op.type) {
    case "box.update":
    case "box.delete":
    case "box.restore":
      return op.id === from ? { ...op, id: to } : null;
    case "item.create":
      return op.item.box_id === from ? { ...op, item: { ...op.item, box_id: to } } : null;
    case "item.update": {
      const move = op.changes.box_id;
      if (!move || (move.from !== from && move.to !== from)) return null;
      return { ...op, changes: { ...op.changes, box_id: { from: swap(move.from), to: swap(move.to) } } };
    }
    case "photo.create":
      return op.photo.box_id === from ? { ...op, photo: { ...op.photo, box_id: to } } : null;
    default:
      return null;
  }
}

/** A short description of a waiting change, for the sync screen. */
export function describeOp(op: Op, data: Data | null): string {
  const box = (id: string) => data?.boxes.find((b) => b.id === id);
  const item = (id: string) => data?.items.find((i) => i.id === id);
  const boxName = (id: string) => box(id)?.code ?? "a box";
  switch (op.type) {
    case "box.create":
      return `New box ${op.box.code}`;
    case "box.update":
      return `Edit ${boxName(op.id)} (${Object.keys(op.changes).join(", ")})`;
    case "box.delete":
      return "Delete a box";
    case "box.restore":
      return `Bring back ${op.box.code}`;
    case "item.create":
      return `Add "${op.item.name}" to ${boxName(op.item.box_id)}`;
    case "item.update":
      if (op.changes.box_id) return `Move "${item(op.id)?.name ?? "an item"}" to ${boxName(op.changes.box_id.to)}`;
      if (op.changes.checked_out_to) {
        return op.changes.checked_out_to.to ? `Take out "${item(op.id)?.name ?? "an item"}"` : `Put back "${item(op.id)?.name ?? "an item"}"`;
      }
      return `Edit "${item(op.id)?.name ?? "an item"}"`;
    case "item.delete":
      return "Delete an item";
    case "item.restore":
      return `Bring back "${op.item.name}"`;
    case "photo.create":
      return `Add a photo to ${boxName(op.photo.box_id)}`;
    case "photo.delete":
      return "Remove a photo";
    case "photo.restore":
      return "Bring back a photo";
  }
}
