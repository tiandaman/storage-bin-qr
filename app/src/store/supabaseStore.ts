import { createClient } from "@supabase/supabase-js";
import { PHOTO_BUCKET, SUPABASE_KEY, SUPABASE_URL } from "../config";
import type { AuthState, Data } from "../types";
import { type Backend, BackendError, type Row, type Tombstone } from "./backend";

interface ApiError {
  message: string;
  code?: string;
  name?: string;
  status?: number;
  statusCode?: string;
}

/** Status codes worth retrying later: no connection, timeouts, rate limits, server trouble, expired token. */
const retryStatus = (s: number) => s === 0 || s === 401 || s === 408 || s === 429 || s >= 500;

const SETUP_MESSAGE =
  "The database needs an update: run supabase/migrations/003_sync_conflicts.sql in the Supabase SQL editor.";

function fail(error: ApiError, status: number): never {
  // Missing column or table: the database hasn't had the sync update yet. Keep the changes queued.
  if (["42703", "42P01", "PGRST204", "PGRST205"].includes(error.code ?? "")) throw new BackendError(SETUP_MESSAGE, true, true);
  const storageStatus = error.status ?? parseInt(error.statusCode ?? "", 10);
  const retryable =
    !navigator.onLine ||
    error.name === "StorageUnknownError" ||
    retryStatus(Number.isFinite(storageStatus) ? storageStatus : status);
  let message = error.message;
  if (error.code === "23503") message = "the box no longer exists";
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

    async get(table, id) {
      return (ok(await sb.from(table).select("*").eq("id", id).maybeSingle()) as Row | null) ?? null;
    },
    async find(table, match) {
      return (ok(await sb.from(table).select("*").match(match)) as Row[] | null) ?? [];
    },
    async allCodes() {
      return (ok(await sb.from("boxes").select("code")) ?? []).map((r: { code: string }) => r.code);
    },
    async insert(table, row) {
      const res = await sb.from(table).insert(row);
      if (!res.error) return "ok";
      if (res.error.code === "23505") return /pkey/.test(res.error.message) ? "duplicate-id" : "duplicate-code";
      if (res.error.code === "23503") return "missing-box";
      fail(res.error, res.status);
    },
    async update(table, id, rev, values) {
      const rows = ok(await sb.from(table).update({ ...values, rev: rev + 1 }).eq("id", id).eq("rev", rev).select("id"));
      return (rows ?? []).length > 0;
    },
    async remove(table, id, rev) {
      let query = sb.from(table).delete().eq("id", id);
      if (rev !== undefined) query = query.eq("rev", rev);
      const res = await query.select("id");
      if (res.error?.code === "23503") return "not-empty";
      return (ok(res) ?? []).length ? "ok" : "missed";
    },
    async putTombstone(t) {
      ok(await sb.from("tombstones").upsert(t));
    },
    async getTombstone(id) {
      return (ok(await sb.from("tombstones").select("*").eq("id", id).maybeSingle()) as Tombstone | null) ?? null;
    },
    async dropTombstone(id) {
      ok(await sb.from("tombstones").delete().eq("id", id));
    },

    async uploadPhoto(path, image) {
      const { error } = await photos().upload(path, image, { contentType: "image/jpeg" });
      // 409: the file got there on an earlier try.
      const already = error && /409|exists|duplicate/i.test(`${(error as ApiError).statusCode} ${error.message}`);
      if (error && !already) fail(error as ApiError, 0);
    },
    removeFiles,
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
