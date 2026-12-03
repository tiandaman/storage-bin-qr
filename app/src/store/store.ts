import type { AuthState, Box, BoxInput, Data, Item, ItemPatch, Photo, SyncEntry, SyncState } from "../types";

/** Everything the screens need from the backend. Screens never talk to the server directly. */
export interface Store {
  /** Set when the page was opened from a reset link that has expired or was already used. */
  readonly linkError: string | null;

  onAuth(listener: (state: AuthState) => void): () => void;
  /** Calls back when another device changes the data. Returns a stop function. */
  onRemoteChange?(listener: () => void): () => void;
  /** Reports whether the PC is reachable and when data last synced. */
  onSync?(listener: (state: SyncState) => void): () => void;
  /** Calls back whenever the data on this device changes. */
  onData?(listener: (data: Data) => void): () => void;
  /** Reports sync events the user should know about. */
  onNotice?(listener: (message: string) => void): () => void;
  /** Tries to send waiting changes now. */
  syncNow?(): Promise<void>;
  /** Short descriptions of changes waiting to reach the PC. */
  pendingChanges?(): string[];
  /** Clashes the PC settled recently, newest first. */
  history?(): Promise<SyncEntry[]>;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  sendPasswordReset(email: string, returnTo: string): Promise<void>;
  setPassword(password: string): Promise<void>;

  load(): Promise<Data>;

  /** Returns the new box's id. */
  createBox(code: string, input: BoxInput): Promise<string>;
  updateBox(id: string, input: BoxInput): Promise<void>;
  deleteBox(box: Box, photos: Photo[]): Promise<void>;
  /** Undoes a delete, with the items and photos that went with the box. */
  restoreBox(box: Box, items: Item[], photos: Photo[]): Promise<void>;

  /** Returns the new item's id. */
  addItem(boxId: string, name: string, quantity: number): Promise<string>;
  updateItem(id: string, patch: ItemPatch): Promise<void>;
  deleteItem(id: string): Promise<void>;
  restoreItem(item: Item): Promise<void>;

  addPhoto(boxId: string, image: Blob): Promise<void>;
  deletePhoto(photo: Photo): Promise<void>;
  restorePhoto(photo: Photo): Promise<void>;
  /** Viewing links for photos, keyed by path. */
  photoUrls(paths: string[]): Promise<Record<string, string>>;
}
