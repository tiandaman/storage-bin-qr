// Run on the PC:  node user.mjs add you@example.com   or   node user.mjs reset you@example.com
// Prints a single-use link for choosing a password.
import pg from "pg";
import { createResetLink, RESET_MINUTES } from "./auth.mjs";
import { loadConfig } from "./config.mjs";

const [command, rawEmail] = process.argv.slice(2);
const email = rawEmail?.trim().toLowerCase();
if (!["add", "reset"].includes(command) || !email?.includes("@")) {
  console.error("Usage: node user.mjs add|reset <email>");
  process.exit(1);
}

const config = loadConfig();
const db = new pg.Client({ connectionString: config.databaseUrl });
await db.connect();
try {
  if (command === "add") await db.query("insert into users (email) values ($1) on conflict (email) do nothing", [email]);
  const { rows } = await db.query("select id from users where email = $1", [email]);
  if (!rows[0]) throw new Error("No account with that email.");
  console.log(`Open within ${RESET_MINUTES} minutes:\n${await createResetLink(db, rows[0].id, config.publicUrl)}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await db.end();
}
