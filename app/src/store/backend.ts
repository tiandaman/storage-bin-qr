import type { AuthState, Data } from "../types";

export type Table = "boxes" | "items" | "photos";

/** A database row as stored: the visible fields plus sync bookkeeping. */
export type Row = Record<string, any> & {
  id: string;
  /** Goes up by one on every update, so a write can check nobody changed the row meanwhile. */
  rev?: number;
  /** When each field was last changed (ISO time, from the device that made the change). */
  edited?: Record<string, string>;
};

/** What's left of a deleted row, so a later change made elsewhere can bring it back. */
export interface Tombstone {
  id: string;
  tbl: Table;
  row: Row;
  deleted_at: string;
}

export type InsertResult = "ok" | "duplicate-id" | "duplicate-code" | "missing-box";
/** "missed": the row is gone or was changed since it was read. "not-empty": a box that still has things in it. */
export type RemoveResult = "ok" | "missed" | "not-empty";

/**
 * The server side of the app (Supabase, or the in-memory demo): plain storage
 * operations. How clashes between devices are settled lives in ./resolve.ts, so
 * both backends behave the same.
 */
export interface Backend {
  readonly linkError: string | null;
  onAuth(listener: (state: AuthState) => void): () => void;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  sendPasswordReset(email: string, returnTo: string): Promise<void>;
  setPassword(password: string): Promise<void>;

  load(): Promise<Data>;
  get(table: Table, id: string): Promise<Row | null>;
  find(table: Table, match: Record<string, string>): Promise<Row[]>;
  allCodes(): Promise<string[]>;
  insert(table: Table, row: Row): Promise<InsertResult>;
  /** Writes only if the row is still at `rev`; false means it changed meanwhile. */
  update(table: "boxes" | "items", id: string, rev: number, values: Record<string, unknown>): Promise<boolean>;
  remove(table: Table, id: string, rev?: number): Promise<RemoveResult>;
  putTombstone(t: Tombstone): Promise<void>;
  getTombstone(id: string): Promise<Tombstone | null>;
  dropTombstone(id: string): Promise<void>;

  uploadPhoto(path: string, image: Blob): Promise<void>;
  removeFiles(paths: string[]): Promise<void>;
  photoUrls(paths: string[]): Promise<Record<string, string>>;
}

/**
 * `retryable` means the server couldn't be reached (or had a hiccup), so try again later.
 * `setup` means the database is missing an update; changes wait until it's applied.
 */
export class BackendError extends Error {
  constructor(message: string, readonly retryable: boolean, readonly setup = false) {
    super(message);
  }
}

export function isRetryable(e: unknown): boolean {
  if (e instanceof BackendError) return e.retryable;
  return !navigator.onLine || e instanceof TypeError;
}

export const OFFLINE_MESSAGE = "You're offline.";
