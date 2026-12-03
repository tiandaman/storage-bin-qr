import { defineConfig, type Plugin } from "vite";
import preact from "@preact/preset-vite";

/** Lists the build's files so the service worker can keep them all on the device. */
const precacheList = (): Plugin => ({
  name: "precache-list",
  apply: "build",
  enforce: "post",
  generateBundle(_options, bundle) {
    const files = Object.keys(bundle).filter((file) => file.startsWith("assets/") && !file.endsWith(".woff"));
    this.emitFile({ type: "asset", fileName: "precache.json", source: JSON.stringify(files) });
  },
});

// Relative base so the app works from any address.
export default defineConfig({
  base: "./",
  plugins: [preact(), precacheList()],
  define: { __BUILD__: JSON.stringify(new Date().toISOString()) },
});
