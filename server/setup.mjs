// Creates the app's database, its limited login, the schema, and the config file.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { CONFIG_FILE, HOME, PHOTOS_DIR, SUPERUSER_SECRET } from "./config.mjs";

const here = dirname(fileURLToPath(import.meta.url));
mkdirSync(PHOTOS_DIR, { recursive: true });

const existing = existsSync(CONFIG_FILE) ? JSON.parse(readFileSync(CONFIG_FILE, "utf8")) : null;
const password = existing
  ? decodeURIComponent(new URL(existing.databaseUrl).password)
  : randomBytes(24).toString("hex");

const admin = (database) =>
  new pg.Client({ host: "127.0.0.1", port: 5432, user: "postgres", database, password: readFileSync(SUPERUSER_SECRET, "utf8").trim() });

const root = admin("postgres");
await root.connect();
const quoted = root.escapeLiteral(password);
const role = await root.query("select 1 from pg_roles where rolname = 'storagebins'");
await root.query(`${role.rowCount ? "alter" : "create"} role storagebins with login password ${quoted}`);
const database = await root.query("select 1 from pg_database where datname = 'storagebins'");
if (!database.rowCount) await root.query("create database storagebins owner storagebins");
await root.end();

const databaseUrl = `postgres://storagebins:${encodeURIComponent(password)}@127.0.0.1:5432/storagebins`;
const app = new pg.Client({ connectionString: databaseUrl });
await app.connect();
await app.query(readFileSync(join(here, "schema.sql"), "utf8"));
await app.end();

if (!existing) {
  writeFileSync(CONFIG_FILE, JSON.stringify({ databaseUrl, publicUrl: "http://localhost:8787", port: 8787, smtp: null }, null, 2));
}
console.log(`Database ready. Config and photos are in ${HOME}`);
