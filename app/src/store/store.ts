import type { AuthState, Box, BoxInput, Data, ItemPatch, Photo } from "../types";

export interface SyncState {
  /** False when the last attempt to reach the server failed. */
  online: boolean;
  /** Changes saved on this device that the server doesn't have yet. */
  pending: number;
  syncing: boolean;
  /** Changes the server refused (for example a box code someone else took). Shown until dismissed. */
  problems: string[];
}

/** Everything the screens need from the backend. Screens never talk to Supabase directly. */
export interface Store {
  /** Set when the page was opened from a reset link that has expired or was already used. */
  readonly linkError: string | null;

  onAuth(listener: (state: AuthState) => void): () => void;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  sendPasswordReset(email: string, returnTo: string): Promise<void>;
  setPassword(password: string): Promise<void>;

  /** The boxes as this device sees them: the last server copy plus changes not yet sent. */
  load(): Promise<Data>;
  /** Called when the data changes in the background (for example after a sync). */
  onChange(listener: () => void): () => void;
  onSync(listener: (state: SyncState) => void): () => void;
  syncNow(): void;
  dismissProblems(): void;

  // Changes are saved on the device straight away and sent to the server when it can be reached.
  createBox(code: string, input: BoxInput): Promise<void>;
  updateBox(id: string, input: BoxInput): Promise<void>;
  deleteBox(box: Box, photos: Photo[]): Promise<void>;

  addItem(boxId: string, name: string, quantity: number): Promise<void>;
  updateItem(id: string, patch: ItemPatch): Promise<void>;
  deleteItem(id: string): Promise<void>;

  addPhoto(boxId: string, image: Blob): Promise<void>;
  deletePhoto(photo: Photo): Promise<void>;
  /** Viewing links for photos, keyed by path. Photos already on this device work offline. */
  photoUrls(paths: string[]): Promise<Record<string, string>>;
}
