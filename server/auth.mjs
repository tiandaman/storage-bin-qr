import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt);
const PARAMS = { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

export const RESET_MINUTES = 30;
export const newToken = () => randomBytes(32).toString("base64url");
export const hashToken = (token) => createHash("sha256").update(token).digest("hex");

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 32, PARAMS);
  return `scrypt$${salt.toString("base64")}$${key.toString("base64")}`;
}

// Used for unknown emails so a login takes the same time either way.
const decoy = await hashPassword(randomBytes(16).toString("hex"));

export async function verifyPassword(password, stored) {
  const [, saltText, keyText] = (stored ?? decoy).split("$");
  const expected = Buffer.from(keyText, "base64");
  const actual = await scryptAsync(password, Buffer.from(saltText, "base64"), expected.length, PARAMS);
  return timingSafeEqual(actual, expected) && Boolean(stored);
}

/** Creates a single-use reset link, replacing any earlier link for that user. */
export async function createResetLink(db, userId, publicUrl) {
  const token = newToken();
  await db.query("delete from reset_tokens where user_id = $1", [userId]);
  await db.query(
    `insert into reset_tokens (token_hash, user_id, expires_at)
     values ($1, $2, now() + make_interval(mins => $3))`,
    [hashToken(token), userId, RESET_MINUTES],
  );
  return `${publicUrl}/#reset=${token}`;
}
