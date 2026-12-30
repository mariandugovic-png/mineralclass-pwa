// Pri každej zmene súborov aplikácie zvýš číslo verzie.
// Používateľská zbierka je v localStorage, fotografie v IndexedDB a tento súbor sa ich nedotýka.
const PREFIX = "mineralclass-";
const CACHE = PREFIX + "v8";

const CORE = [
  "./",
  "./index.html",
  "./styles.css",
  "./photos.js",
  "./app.js",
  "./minerals.json",
  "./manifest.webmanifest",
  "./icon.svg",
  "./icon-192.png",
  "./icon-512.png"
];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const cache = await caches.open(CACHE);
    // "reload" obíde medzipamäť prehliadača, aby sa neuložili staré súbory.
    await cache.addAll(CORE.map(url => new Request(url, { cache: "reload" })));

    // Verzie 1 – 3 nemajú tlačidlo na aktualizáciu, preto sa prevezmú hneď.
    if (keys.some(key => /^mineralclass-v[123]$/.test(key))) {
      await self.skipWaiting();
    }
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys
          .filter(key => key.startsWith(PREFIX) && key !== CACHE)
          .map(key => caches.delete(key))
      )
    )
  );
});

self.addEventListener("message", event => {
  if (event.data === "activate-update") self.skipWaiting();
});

self.addEventListener("fetch", event => {
  const request = event.request;
  // Cudzie stránky (Wikipédia) idú vždy priamo na internet a neukladajú sa.
  if (request.method !== "GET" ||
      new URL(request.url).origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(request, { ignoreSearch: request.mode === "navigate" });
    if (hit) return hit;

    try {
      return await fetch(request);
    } catch (error) {
      if (request.mode === "navigate") {
        const page = await cache.match("./index.html");
        if (page) return page;
      }
      throw error;
    }
  })());
});
