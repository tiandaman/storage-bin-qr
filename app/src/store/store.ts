import type { AuthState, Box, BoxInput, Data, ItemPatch, Photo } from "../types";

export interface SyncState {
  /** False when the last attempt to reach the server failed. */
  online: boolean;
  /** Changes saved on this device that the server doesn't have yet. */
  pending: number;
  syncing: boolean;
  /** What happened to changes that clashed with another device's, or that the server refused. Shown until dismissed. */
  notices: string[];
  /** Set when changes can't be sent until something is fixed (for example a database update). */
  blocked: string | null;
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
  /** Sends queued changes and downloads a fresh copy now. Resolves when done (never rejects). */
  syncNow(): Promise<void>;
  dismissNotices(): void;

  // Changes are saved on the device straight away and sent to the server when it can be reached.
  /** `fromLabel`: set up by scanning a printed label, so the code names one physical box. */
  createBox(code: string, input: BoxInput, fromLabel?: boolean): Promise<void>;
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
