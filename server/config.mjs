import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Data and secrets live outside OneDrive so sync can never corrupt or upload them.
export const HOME = join(process.env.LOCALAPPDATA ?? process.cwd(), "StorageBins");
export const CONFIG_FILE = join(HOME, "config.json");
export const SUPERUSER_SECRET = join(HOME, "postgres-superuser.secret");
export const PHOTOS_DIR = join(HOME, "photos");

export function loadConfig() {
  if (!existsSync(CONFIG_FILE)) throw new Error(`Missing ${CONFIG_FILE}. Run "node setup.mjs" first.`);
  const config = JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
  return { port: 8787, ...config, publicUrl: String(config.publicUrl).replace(/\/+$/, "") };
}
