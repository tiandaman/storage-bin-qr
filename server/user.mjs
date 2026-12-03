// Run on the PC from this folder:
//   node user.mjs add you@example.com           creates an account and prints a link to choose a password
//   node user.mjs reset you@example.com         prints a new password link
//   node user.mjs name you@example.com "Sam"    sets the name shown in history and "taken out by"
import pg from "pg";
import { createResetLink, RESET_MINUTES } from "./auth.mjs";
import { loadConfig } from "./config.mjs";

const [command, rawEmail, rawName] = process.argv.slice(2);
const email = rawEmail?.trim().toLowerCase();
if (!["add", "reset", "name"].includes(command) || !email?.includes("@") || (command === "name" && !rawName?.trim())) {
  console.error('Usage: node user.mjs add|reset <email>   or   node user.mjs name <email> "<name>"');
  process.exit(1);
}

const config = loadConfig();
const db = new pg.Client({ connectionString: config.databaseUrl });
await db.connect();
try {
  if (command === "add") await db.query("insert into users (email) values ($1) on conflict (email) do nothing", [email]);
  const { rows } = await db.query("select id from users where email = $1", [email]);
  if (!rows[0]) throw new Error("No account with that email.");
  if (command === "name") {
    await db.query("update users set name = $2 where id = $1", [rows[0].id, rawName.trim().slice(0, 60)]);
    console.log("Name saved.");
  } else {
    console.log(`Open within ${RESET_MINUTES} minutes:\n${await createResetLink(db, rows[0].id, config.publicUrl)}`);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await db.end();
}
