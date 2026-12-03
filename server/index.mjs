import { randomUUID } from "node:crypto";
import { appendFile, createReadStream, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import nodemailer from "nodemailer";
import pg from "pg";
import { createResetLink, hashPassword, hashToken, newToken, RESET_MINUTES, verifyPassword } from "./auth.mjs";
import { HOME, loadConfig, PHOTOS_DIR } from "./config.mjs";
import { applyChange, OpError, purge } from "./sync.mjs";

const config = loadConfig();
const here = dirname(fileURLToPath(import.meta.url));
const SITE = resolve(process.env.STORAGE_SITE ?? join(here, "..", "app", "dist"));
const db = new pg.Pool({ connectionString: config.databaseUrl, max: 8 });
const mailer = config.smtp ? nodemailer.createTransport(config.smtp.transport) : null;
mkdirSync(PHOTOS_DIR, { recursive: true });

const SESSION_DAYS = 90;
const COOKIE = "bins_session";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PHOTO_FILE = /^[0-9a-f-]{36}\.jpg$/i;
const LOG_FILE = join(HOME, "server.log");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".json": "application/json", ".webmanifest": "application/manifest+json" };

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/* ---------- request log (paths and outcomes only, never bodies) ---------- */
function logRequest(req, status, ms) {
  const device = /iPhone|iPad/.test(req.headers["user-agent"] ?? "") ? "iOS" : /Windows/.test(req.headers["user-agent"] ?? "") ? "Windows" : "other";
  const line = `${new Date().toISOString()} ${req.method} ${req.url.split("?")[0]} ${status} ${ms}ms ${device} build=${req.headers["x-app-build"] ?? "-"}\n`;
  try {
    if (existsSync(LOG_FILE) && statSync(LOG_FILE).size > 1_000_000) renameSync(LOG_FILE, `${LOG_FILE}.1`);
  } catch {
    /* Logging must never break a request. */
  }
  appendFile(LOG_FILE, line, () => {});
}

/* ---------- attempt limits ---------- */
const attempts = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  const entry = attempts.get(key);
  if (!entry || entry.resetAt < now) {
    attempts.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  entry.count += 1;
  return entry.count > max;
}
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of attempts) if (entry.resetAt < now) attempts.delete(key);
}, 60_000).unref();

/* ---------- live sync ---------- */
const streams = new Set();
const broadcast = () => streams.forEach((res) => res.write("event: changed\ndata: {}\n\n"));
setInterval(() => streams.forEach((res) => res.write(": keepalive\n\n")), 25_000).unref();

/* ---------- request helpers ---------- */
function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "That upload is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  if (!req.headers["content-type"]?.startsWith("application/json")) throw new HttpError(415, "Expected JSON.");
  try {
    const value = JSON.parse((await readBody(req, 64 * 1024)).toString("utf8"));
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch (error) {
    if (error instanceof HttpError) throw error;
  }
  throw new HttpError(400, "That request couldn't be read.");
}

const text = (value, label, max = 2000) => {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new HttpError(400, `${label} is required.`);
  return value.trim();
};
const id = (value) => {
  if (!UUID.test(value ?? "")) throw new HttpError(404, "Not found.");
  return value;
};
const email = (value) => text(value, "Email", 254).toLowerCase();
const newPassword = (value) => {
  if (typeof value !== "string" || value.length < 8 || value.length > 200) throw new HttpError(400, "Use a password of at least 8 characters.");
  return value;
};

function cookieToken(req) {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [name, value] = part.trim().split("=");
    if (name === COOKIE) return value;
  }
  return null;
}
const secure = (req) => (req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "");

async function startSession(req, res, userId) {
  const token = newToken();
  await db.query(
    `insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + make_interval(days => $3))`,
    [hashToken(token), userId, SESSION_DAYS],
  );
  res.setHeader("set-cookie", `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure(req)}`);
}

async function currentUser(req) {
  const token = cookieToken(req);
  if (!token) return null;
  const { rows } = await db.query(
    `select u.id, u.email, coalesce(u.name, split_part(u.email, '@', 1)) as name from sessions s join users u on u.id = s.user_id
     where s.token_hash = $1 and s.expires_at > now()`,
    [hashToken(token)],
  );
  return rows[0] ?? null;
}

async function removePhotoFiles(paths) {
  await Promise.all(paths.filter((p) => PHOTO_FILE.test(p)).map((p) => unlink(join(PHOTOS_DIR, p)).catch(() => {})));
}

async function purgeDeleted() {
  try {
    await removePhotoFiles(await purge(db));
  } catch (error) {
    console.error("Cleanup failed:", error.message);
  }
}
setTimeout(purgeDeleted, 60_000).unref();
setInterval(purgeDeleted, 24 * 60 * 60_000).unref();

async function sendReset(address) {
  const { rows } = await db.query("select id from users where email = $1", [address]);
  if (!rows[0]) return;
  const link = await createResetLink(db, rows[0].id, config.publicUrl);
  if (!mailer) {
    console.warn(`Password reset requested for an account, but email isn't configured. Run: node user.mjs reset <email>`);
    return;
  }
  await mailer.sendMail({
    from: config.smtp.from,
    to: address,
    subject: "Reset your Storage bins password",
    text: `Open this link to choose a new password. It works once and expires in ${RESET_MINUTES} minutes.\n\n${link}\n\nIf you didn't ask for this, you can ignore this email.`,
  });
}

/* ---------- API ---------- */
async function api(req, res, parts) {
  const { method } = req;
  const route = `${method} ${parts[0] ?? ""}/${parts[1] ?? ""}`;

  // A custom header can't be sent cross-site without CORS approval, which this server never grants.
  if (method !== "GET" && req.headers["x-storage-bins"] !== "1") throw new HttpError(403, "Request blocked.");

  if (route === "POST auth/login") {
    const body = await readJson(req);
    const address = email(body.email);
    if (typeof body.password !== "string" || body.password.length > 200) throw new HttpError(401, "Invalid login credentials");
    if (limited(`login:${address}`, 10, 15 * 60_000)) throw new HttpError(429, "Too many tries. Wait 15 minutes and try again.");
    const { rows } = await db.query("select id, password_hash from users where email = $1", [address]);
    if (!(await verifyPassword(body.password, rows[0]?.password_hash))) throw new HttpError(401, "Invalid login credentials");
    attempts.delete(`login:${address}`);
    await startSession(req, res, rows[0].id);
    return send(res, 200, { ok: true });
  }

  if (route === "POST auth/forgot") {
    const address = email((await readJson(req)).email);
    if (!mailer) throw new HttpError(503, "Email reset isn't set up yet. On the PC, run: node user.mjs reset <your email>");
    if (!limited(`forgot:${address}`, 3, 60 * 60_000)) {
      sendReset(address).catch((error) => console.error("Reset email failed:", error.message));
    }
    return send(res, 200, { ok: true });
  }

  if (route === "POST auth/reset") {
    const body = await readJson(req);
    const password = newPassword(body.password);
    if (typeof body.token !== "string" || limited("reset-attempts", 30, 15 * 60_000)) throw new HttpError(400, "That reset link has expired or was already used.");
    const hash = await hashPassword(password);
    const client = await db.connect();
    let userId;
    try {
      await client.query("begin");
      const used = await client.query(
        "delete from reset_tokens where token_hash = $1 and expires_at > now() returning user_id",
        [hashToken(body.token)],
      );
      userId = used.rows[0]?.user_id;
      if (!userId) throw new HttpError(400, "That reset link has expired or was already used.");
      await client.query("update users set password_hash = $1 where id = $2", [hash, userId]);
      await client.query("delete from sessions where user_id = $1", [userId]); // signs out every other device
      await client.query("delete from reset_tokens where user_id = $1", [userId]);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
    await startSession(req, res, userId);
    return send(res, 200, { ok: true });
  }

  const user = await currentUser(req);
  if (route === "GET auth/me") return send(res, 200, { email: user?.email ?? null, name: user?.name ?? null });
  if (!user) throw new HttpError(401, "Please sign in again.");

  if (route === "POST auth/logout") {
    await db.query("delete from sessions where token_hash = $1", [hashToken(cookieToken(req))]);
    res.setHeader("set-cookie", `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure(req)}`);
    return send(res, 200, { ok: true });
  }

  if (route === "GET events/") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" });
    res.write(": connected\n\n");
    streams.add(res);
    req.on("close", () => streams.delete(res));
    return;
  }

  if (route === "GET data/") {
    const [boxes, items, photos, history] = await Promise.all([
      db.query("select id, code, name, location, notes, updated_by, updated_at from boxes where deleted_at is null order by code"),
      db.query(
        `select i.id, i.box_id, i.name, i.quantity, i.notes, i.checked_out_to, i.checked_out_at, i.updated_by, i.updated_at
         from items i join boxes b on b.id = i.box_id
         where i.deleted_at is null and b.deleted_at is null order by i.name`,
      ),
      db.query(
        `select p.id, p.box_id, p.path from photos p join boxes b on b.id = p.box_id
         where p.deleted_at is null and b.deleted_at is null order by p.created_at`,
      ),
      // Recent history travels with the data so it can be read offline.
      db.query("select at, entity, entity_id, box_id, subject, by_name as by, text from history order by id desc limit 2000"),
    ]);
    return send(res, 200, { boxes: boxes.rows, items: items.rows, photos: photos.rows, history: history.rows, me: { name: user.name } });
  }

  if (route === "GET sync-log/") {
    const { rows } = await db.query("select at, kind, message from sync_log order by id desc limit 100");
    return send(res, 200, { entries: rows });
  }

  if (method === "GET" && parts[0] === "photo-file") {
    const file = parts[1] ?? "";
    const full = join(PHOTOS_DIR, file);
    if (!PHOTO_FILE.test(file) || !existsSync(full)) throw new HttpError(404, "Not found.");
    res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "private, max-age=86400", "content-length": statSync(full).size });
    createReadStream(full).pipe(res);
    return;
  }

  let result;
  if (route === "POST ops/") {
    const op = await readJson(req);
    if (op.type === "photo.create") throw new HttpError(400, "Photos are sent with their image.");
    result = await applyChange(db, op, { by: user.name });
  } else if (method === "POST" && parts[0] === "photos") {
    // The image is the body; the change itself travels in the query string.
    const query = new URL(req.url, "http://localhost").searchParams;
    const image = await readBody(req, 12 * 1024 * 1024);
    if (image.length < 3 || image[0] !== 0xff || image[1] !== 0xd8 || image[2] !== 0xff) throw new HttpError(400, "That file isn't a JPEG photo.");
    const photoId = id(query.get("id")).toLowerCase();
    const op = { type: "photo.create", opId: query.get("op") ?? randomUUID(), at: Number(query.get("at")) || undefined, photo: { id: photoId, box_id: id(parts[1]) } };
    result = await applyChange(db, op, { by: user.name, savePhoto: (file) => writeFile(join(PHOTOS_DIR, file), image) });
  } else {
    throw new HttpError(404, "Not found.");
  }

  if (!result.repeat) broadcast();
  send(res, 200, result);
}

/* ---------- static site ---------- */
function serveSite(req, res, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "Not allowed." });
  let path;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return send(res, 400, { error: "Bad path." });
  }
  let file = resolve(SITE, "." + (path === "/" ? "/index.html" : path));
  if (file !== SITE && !file.startsWith(SITE + sep)) return send(res, 404, { error: "Not found." });
  if (!existsSync(file) || !statSync(file).isFile()) file = join(SITE, "index.html");
  if (!existsSync(file)) return send(res, 500, { error: "The app hasn't been built." });
  const hashed = file.startsWith(join(SITE, "assets") + sep);
  res.writeHead(200, {
    "content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
    "cache-control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
  });
  if (req.method === "HEAD") return res.end();
  createReadStream(file).pipe(res);
}

const server = createServer(async (req, res) => {
  const started = Date.now();
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader("x-frame-options", "DENY");
  const { pathname } = new URL(req.url, "http://localhost");
  const isApi = pathname === "/api" || pathname.startsWith("/api/");
  if (isApi && pathname !== "/api/events") res.on("finish", () => logRequest(req, res.statusCode, Date.now() - started));
  try {
    if (pathname === "/health") return send(res, 200, { ok: true });
    if (isApi) return await api(req, res, pathname.slice(5).split("/").filter(Boolean));
    serveSite(req, res, pathname);
  } catch (error) {
    if (res.headersSent) return res.destroy();
    if (error instanceof HttpError || error instanceof OpError) return send(res, error.status, { error: error.message });
    console.error(error);
    send(res, 500, { error: "Something went wrong on the server." });
  }
});

// Loopback only: remote devices reach this through the private Tailscale link.
server.listen(config.port, "127.0.0.1", () => console.log(`Storage bins running on http://127.0.0.1:${config.port}`));
