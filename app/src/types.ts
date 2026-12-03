export interface Box {
  id: string;
  /** Short label printed on the box and used in its QR link, e.g. "B-01". Never changes. */
  code: string;
  name: string;
  location: string | null;
  notes: string | null;
  /** Who last changed it, and when (ms). */
  updated_by?: string | null;
  updated_at?: number | null;
}

export interface Item {
  id: string;
  box_id: string;
  name: string;
  quantity: number;
  notes: string | null;
  /** Set while the item is out of its box: who has it, and since when (ms). */
  checked_out_to?: string | null;
  checked_out_at?: number | null;
  updated_by?: string | null;
  updated_at?: number | null;
}

export interface Photo {
  id: string;
  box_id: string;
  /** File name of the photo on the PC. */
  path: string;
}

/** One line of history: who changed a box or item, and how. */
export interface HistoryEntry {
  at: number;
  entity: "box" | "item";
  entity_id: string;
  box_id: string | null;
  /** The box code or item name at the time. */
  subject: string;
  by: string;
  text: string;
}

export interface Data {
  boxes: Box[];
  items: Item[];
  photos: Photo[];
  /** Recent history, newest first. */
  history?: HistoryEntry[];
  /** The signed-in person, as shown to others. */
  me?: { name: string };
}

export type AuthState = "loading" | "signedOut" | "signedIn" | "recovery";

export interface SyncState {
  online: boolean;
  /** When data last came from the PC, in milliseconds. */
  syncedAt: number | null;
  /** Changes saved on this device that haven't reached the PC yet. */
  pending: number;
  /** Why the last sync didn't finish, if it didn't. */
  lastError?: string | null;
}

/** A clash the PC settled, or something it couldn't apply. */
export interface SyncEntry {
  at: string;
  kind: string;
  message: string;
}

export type BoxInput = Pick<Box, "name" | "location" | "notes">;
export type ItemPatch = Partial<Pick<Item, "name" | "quantity" | "notes" | "box_id" | "checked_out_to" | "checked_out_at">>;
