// Service worker: keeps the app's own files on the device so it opens offline.
// Built by vite.config.ts, which fills in the version and file list.
// Data never goes through here; it's handled by the app (see src/store/offlineStore.ts).
const CACHE = "storage-bins-1a5202167f89";
const FILES = ["./","./assets/barlow-condensed-latin-700-normal-Dmwat-ge.woff","./assets/barlow-condensed-latin-700-normal-v1xN8_Wq.woff2","./assets/barlow-latin-400-normal-fsAxiSwU.woff","./assets/barlow-latin-400-normal-qiz4-Cze.woff2","./assets/barlow-latin-500-normal-BPAOfeC8.woff2","./assets/barlow-latin-500-normal-C1h8hMer.woff","./assets/barlow-latin-600-normal-CNwfPWQD.woff","./assets/barlow-latin-600-normal-DILqtrty.woff2","./assets/index-C4q9v1GR.css","./assets/index-ClSIaS2B.js","./assets/jsQR-qidkG6G6.js"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("storage-bins-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  event.respondWith(req.mode === "navigate" ? page(req) : file(req));
});

/** The page: fresh from the network when it answers quickly, otherwise the saved copy. */
async function page(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await Promise.race([
      fetch(req),
      new Promise((_, reject) => setTimeout(() => reject(new Error("slow")), 5000)),
    ]);
    if (res.ok) cache.put("./", res.clone());
    return res;
  } catch {
    return (await cache.match("./", { ignoreVary: true })) || Response.error();
  }
}

/** Scripts, styles, fonts: their names change with every build, so the saved copy is always right. */
async function file(req) {
  const hit = await caches.match(req, { ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(req, copy));
  }
  return res;
}
