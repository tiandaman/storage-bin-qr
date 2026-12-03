// Opens the app instantly from the device and updates it in the background.
// Box data lives in the app's device database and is never cached here.
const SHELL = "bins-shell-v2";
const PHOTOS = "bins-photos-v1";

/** Stores every file of the current build, then removes files from older builds. */
async function precache() {
  const response = await fetch("precache.json", { cache: "no-store" });
  if (!response.ok) return;
  const files = await response.json();
  const cache = await caches.open(SHELL);
  const wanted = new Set(files.map((file) => new URL(file, self.registration.scope).href));
  const have = new Set((await cache.keys()).map((request) => request.url));
  await cache.addAll([...wanted].filter((url) => !have.has(url)));
  await Promise.all(
    [...have]
      .filter((url) => new URL(url).pathname.startsWith("/assets/") && !wanted.has(url))
      .map((url) => cache.delete(url)),
  );
}

async function updateShell() {
  const response = await fetch("./", { cache: "no-store" });
  if (!response.ok) return response;
  const cache = await caches.open(SHELL);
  await cache.put("./", response.clone());
  await precache();
  return response;
}

self.addEventListener("install", (event) => {
  event.waitUntil(updateShell().catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("bins-") && k !== SHELL && k !== PHOTOS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function page(event) {
  const cached = await (await caches.open(SHELL)).match("./");
  if (cached) {
    event.waitUntil(updateShell().catch(() => {}));
    return cached;
  }
  return fetch(event.request);
}

async function cacheFirst(request, name) {
  const cache = await caches.open(name);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  const type = response.headers.get("content-type") ?? "";
  if (response.ok && !type.startsWith("text/html")) await cache.put(request, response.clone());
  return response;
}

async function networkFirst(request) {
  const cache = await caches.open(SHELL);
  try {
    const response = await fetch(request, { signal: AbortSignal.timeout(3000) });
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch {
    return (await cache.match(request)) ?? Response.error();
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin) return;

  if (request.mode === "navigate") return event.respondWith(page(event));
  if (url.pathname.startsWith("/api/photo-file/")) return event.respondWith(cacheFirst(request, PHOTOS));
  if (url.pathname.startsWith("/api/") || url.pathname === "/health") return;
  if (url.pathname.startsWith("/assets/")) return event.respondWith(cacheFirst(request, SHELL));
  event.respondWith(networkFirst(request));
});
