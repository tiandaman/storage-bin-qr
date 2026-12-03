// Connects a Gmail account for password reset emails. The App Password is typed
// here, hidden, and saved only in the local config outside OneDrive.
import { execFileSync } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import nodemailer from "nodemailer";
import { CONFIG_FILE } from "./config.mjs";

let hidden = false;
const output = new Writable({
  write(chunk, _encoding, done) {
    if (!hidden) process.stdout.write(chunk);
    done();
  },
});
const prompt = createInterface({ input: process.stdin, output, terminal: true });

try {
  const email = (await prompt.question("Gmail address to send from: ")).trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("That doesn't look like an email address.");

  process.stdout.write("App Password (hidden, press Enter when done): ");
  hidden = true;
  const pass = (await prompt.question("")).replace(/\s+/g, "");
  hidden = false;
  process.stdout.write("\n");
  if (pass.length !== 16) throw new Error("Google App Passwords have 16 letters. Nothing was saved.");

  const transport = { host: "smtp.gmail.com", port: 465, secure: true, auth: { user: email, pass } };
  console.log("Checking with Gmail...");
  await nodemailer.createTransport(transport).verify();

  const config = JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
  config.smtp = { transport, from: `"Storage bins" <${email}>` };
  const temporary = `${CONFIG_FILE}.tmp`;
  writeFileSync(temporary, JSON.stringify(config, null, 2));
  renameSync(temporary, CONFIG_FILE);
  execFileSync("icacls", [CONFIG_FILE, "/inheritance:r", "/grant:r", `${process.env.USERNAME}:F`], { stdio: "ignore" });

  try {
    execFileSync("schtasks", ["/End", "/TN", "StorageBinsServer"], { stdio: "ignore" });
  } catch {
    /* It wasn't running. */
  }
  await new Promise((resolve) => setTimeout(resolve, 1500));
  execFileSync("schtasks", ["/Run", "/TN", "StorageBinsServer"], { stdio: "ignore" });
  console.log("Email reset is connected. You can close this tab.");
} catch (error) {
  hidden = false;
  const rejected = error.code === "EAUTH";
  console.error(`\nNot saved: ${rejected ? "Gmail rejected that address and App Password." : error.message}`);
  process.exitCode = 1;
} finally {
  prompt.close();
}
