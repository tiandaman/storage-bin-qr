import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import preact from "@preact/preset-vite";

/** Writes sw.js with the list of built files, so the whole app is kept for offline use. */
function serviceWorker(): Plugin {
  return {
    name: "service-worker",
    apply: "build",
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle).filter((f) => f !== "index.html" && !f.endsWith(".map")).sort();
      const version = createHash("sha256").update(files.join("\n")).digest("hex").slice(0, 12);
      const source = readFileSync(new URL("./sw.template.js", import.meta.url), "utf8")
        .replace("__VERSION__", version)
        .replace("__FILES__", JSON.stringify(["./", ...files.map((f) => "./" + f)]));
      this.emitFile({ type: "asset", fileName: "sw.js", source });
    },
  };
}

// Relative base so the app works from https://<user>.github.io/<repo>/
export default defineConfig({ base: "./", plugins: [preact(), serviceWorker()] });
