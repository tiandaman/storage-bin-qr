import { createClient } from "@supabase/supabase-js";
import { PHOTO_BUCKET, SUPABASE_KEY, SUPABASE_URL } from "../config";
import type { AuthState, Data } from "../types";
import { type Backend, BackendError } from "./backend";

interface ApiError {
  message: string;
  code?: string;
  name?: string;
  status?: number;
  statusCode?: string;
}

/** Status codes worth retrying later: no connection, timeouts, rate limits, server trouble, expired token. */
const retryStatus = (s: number) => s === 0 || s === 401 || s === 408 || s === 429 || s >= 500;

function fail(error: ApiError, status: number): never {
  const storageStatus = error.status ?? parseInt(error.statusCode ?? "", 10);
  const retryable =
    !navigator.onLine ||
    error.name === "StorageUnknownError" ||
    retryStatus(Number.isFinite(storageStatus) ? storageStatus : status);
  let message = error.message;
  if (error.code === "23505" && /code/.test(message)) message = "another box already uses that code";
  else if (error.code === "23503") message = "the box it belongs to was deleted";
  throw new BackendError(message, retryable);
}

function ok<R extends { data: unknown; error: ApiError | null; status?: number }>(result: R): R["data"] {
  if (result.error) fail(result.error, result.status ?? 0);
  return result.data;
}

/** Stops a request on a bad connection from hanging forever and holding up the queue. */
function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit) {
  if (init?.signal) return fetch(input, init);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  return fetch(input, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
}

export function createSupabaseBackend(): Backend {
  // Read these before the client consumes the URL.
  let recovering = /type=recovery/.test(location.hash);
  const rawError = /error_description=([^&]+)/.exec(location.hash)?.[1];
  const linkError = rawError ? decodeURIComponent(rawError.replace(/\+/g, " ")) : null;

  const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { global: { fetch: fetchWithTimeout } });
  const listeners = new Set<(s: AuthState) => void>();
  let state: AuthState = "loading";
  const emit = (next: AuthState) => {
    state = next;
    listeners.forEach((l) => l(next));
  };

  sb.auth.onAuthStateChange((event, session) => {
    if (event === "PASSWORD_RECOVERY") recovering = true;
    if (!session) {
      recovering = false;
      emit("signedOut");
    } else {
      emit(recovering ? "recovery" : "signedIn");
    }
  });

  const photos = () => sb.storage.from(PHOTO_BUCKET);
  /** Removing files: a missing file is fine, but a lost connection means try again. */
  const removeFiles = async (paths: string[]) => {
    if (!paths.length) return;
    const { error } = await photos().remove(paths);
    if (error) {
      try {
        fail(error as ApiError, 0);
      } catch (e) {
        if ((e as BackendError).retryable) throw e;
      }
    }
  };

  return {
    linkError,

    onAuth(listener) {
      listeners.add(listener);
      listener(state);
      return () => void listeners.delete(listener);
    },
    async signIn(email, password) {
      ok(await sb.auth.signInWithPassword({ email, password }));
    },
    async signOut() {
      await sb.auth.signOut();
    },
    async sendPasswordReset(email, returnTo) {
      ok(await sb.auth.resetPasswordForEmail(email, { redirectTo: returnTo }));
    },
    async setPassword(password) {
      ok(await sb.auth.updateUser({ password }));
      recovering = false;
      emit("signedIn");
    },

    async load(): Promise<Data> {
      const [boxes, items, pics] = await Promise.all([
        sb.from("boxes").select("id, code, name, location, notes").order("code"),
        sb.from("items").select("id, box_id, name, quantity, notes").order("name"),
        sb.from("photos").select("id, box_id, path").order("created_at"),
      ]);
      return { boxes: ok(boxes) ?? [], items: ok(items) ?? [], photos: ok(pics) ?? [] };
    },

    // Inserts ignore a row that's already there, so resending after a dropped reply is safe.
    async insertBox(box) {
      ok(await sb.from("boxes").upsert(box, { onConflict: "id", ignoreDuplicates: true }));
    },
    async updateBox(id, input) {
      ok(await sb.from("boxes").update(input).eq("id", id));
    },
    async deleteBox(id, paths) {
      await removeFiles(paths);
      ok(await sb.from("boxes").delete().eq("id", id));
    },

    async insertItem(item) {
      ok(await sb.from("items").upsert(item, { onConflict: "id", ignoreDuplicates: true }));
    },
    async updateItem(id, patch) {
      ok(await sb.from("items").update(patch).eq("id", id));
    },
    async deleteItem(id) {
      ok(await sb.from("items").delete().eq("id", id));
    },

    async insertPhoto(photo, image) {
      const { error } = await photos().upload(photo.path, image, { contentType: "image/jpeg" });
      // 409: the file got there on an earlier try.
      const already = error && /409|exists|duplicate/i.test(`${(error as ApiError).statusCode} ${error.message}`);
      if (error && !already) fail(error as ApiError, 0);
      ok(await sb.from("photos").upsert(photo, { onConflict: "id", ignoreDuplicates: true }));
    },
    async deletePhoto(photo) {
      await removeFiles([photo.path]);
      ok(await sb.from("photos").delete().eq("id", photo.id));
    },
    async photoUrls(paths) {
      if (!paths.length) return {};
      const signed = ok(await photos().createSignedUrls(paths, 3600)) ?? [];
      const urls: Record<string, string> = {};
      signed.forEach((s, i) => {
        if (s.signedUrl) urls[paths[i]] = s.signedUrl;
      });
      return urls;
    },
  };
}
