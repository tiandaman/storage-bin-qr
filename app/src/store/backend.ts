import type { AuthState, Box, BoxInput, Data, Item, ItemPatch, Photo } from "../types";

/**
 * The server side of the app (Supabase, or the in-memory demo). Every change carries
 * ids made on the phone, so a change can be saved offline and sent later, and sending
 * it twice does no harm.
 */
export interface Backend {
  readonly linkError: string | null;
  onAuth(listener: (state: AuthState) => void): () => void;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  sendPasswordReset(email: string, returnTo: string): Promise<void>;
  setPassword(password: string): Promise<void>;

  load(): Promise<Data>;
  insertBox(box: Box): Promise<void>;
  updateBox(id: string, input: BoxInput): Promise<void>;
  deleteBox(id: string, photoPaths: string[]): Promise<void>;
  insertItem(item: Item): Promise<void>;
  updateItem(id: string, patch: ItemPatch): Promise<void>;
  deleteItem(id: string): Promise<void>;
  insertPhoto(photo: Photo, image: Blob): Promise<void>;
  deletePhoto(photo: Photo): Promise<void>;
  photoUrls(paths: string[]): Promise<Record<string, string>>;
}

/** `retryable` means the server couldn't be reached (or had a hiccup), so try again later. */
export class BackendError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message);
  }
}

export function isRetryable(e: unknown): boolean {
  if (e instanceof BackendError) return e.retryable;
  return !navigator.onLine || e instanceof TypeError;
}

export const OFFLINE_MESSAGE = "You're offline.";
