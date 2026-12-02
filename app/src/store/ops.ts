import type { Box, BoxInput, Data, Item, ItemPatch, Photo } from "../types";

/**
 * A change made on this device, waiting to be sent. Each carries what the device
 * knew when the change was made (`at`, `base`, `items`, `siblings`), which is what
 * ./resolve.ts uses to settle clashes with other devices.
 */
export type Op = {
  seq?: number;
  /** When the change was made, ISO time. */
  at: string;
} & (
  | { kind: "createBox"; box: Box; fromLabel: boolean }
  | { kind: "updateBox"; id: string; code: string; patch: Partial<BoxInput>; base: Partial<BoxInput> }
  | { kind: "deleteBox"; id: string; code: string; items: string[]; photos: Photo[] }
  | { kind: "addItem"; item: Item; siblings: string[] }
  | { kind: "updateItem"; id: string; name: string; patch: ItemPatch; base: ItemPatch }
  | { kind: "deleteItem"; id: string; name: string }
  | { kind: "addPhoto"; photo: Photo }
  | { kind: "deletePhoto"; photo: Photo }
);

/** Applies one queued change to a copy of the data, to show it before it's sent. Pure. */
export function apply(d: Data, op: Op): Data {
  switch (op.kind) {
    case "createBox":
      return { ...d, boxes: [...d.boxes.filter((b) => b.id !== op.box.id), op.box] };
    case "updateBox":
      return { ...d, boxes: d.boxes.map((b) => (b.id === op.id ? { ...b, ...op.patch } : b)) };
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

/** Rewrites an id everywhere in a queued change (ids are UUIDs, so plain text replacement is safe). */
export function remapOp(op: Op, from: string, to: string): Op {
  return JSON.parse(JSON.stringify(op).split(from).join(to));
}

/** The fields of `next` that differ from `current`, and what they were before. */
export function diff<T extends object>(current: T, next: Partial<T>) {
  const patch: Partial<T> = {};
  const base: Partial<T> = {};
  for (const k of Object.keys(next) as (keyof T)[]) {
    if (next[k] !== undefined && (next[k] ?? null) !== (current[k] ?? null)) {
      patch[k] = next[k];
      base[k] = current[k];
    }
  }
  return { patch, base, changed: Object.keys(patch).length > 0 };
}
