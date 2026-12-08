// Offline app-shell cache + COOP/COEP header injection.
// Network-first for HTML/JS/CSS (cache fallback offline); cache-first for the WASM binary.

const CACHE_NAME = "offline-transcribe-pwa-v14";
const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./asr-worker.js",
  "./manifest.webmanifest",
  "./icon.webp",
  "./icon-192.png",
  "./icon-512.png",
  "./apple-touch-icon.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      // Prune stale app-shell caches only; keep "offline-transcribe-models-v1" (downloaded models)
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith("offline-transcribe-pwa-") && k !== CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

function withIsolationHeaders(response) {
  if (!response || response.status === 0 || response.type === "opaque") {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "credentialless");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Same-origin only; model downloads go direct
  if (url.origin !== self.location.origin) return;
  if (req.cache === "only-if-cached" && req.mode !== "same-origin") return;

  const isWasmBinary = url.pathname.endsWith(".wasm");

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);

      if (isWasmBinary) {
        const cached = await cache.match(req, { ignoreSearch: true });
        if (cached) return withIsolationHeaders(cached);
        const netResp = await fetch(req);
        if (netResp && netResp.ok) {
          cache.put(req, netResp.clone()).catch(() => {});
        }
        return withIsolationHeaders(netResp);
      }

      try {
        const netResp = await fetch(req, { cache: "no-cache" });
        if (netResp && netResp.ok) {
          cache.put(req, netResp.clone()).catch(() => {});
        }
        return withIsolationHeaders(netResp);
      } catch (err) {
        const cached = await cache.match(req, { ignoreSearch: true });
        if (cached) return withIsolationHeaders(cached);
        if (req.mode === "navigate") {
          const fallback = await cache.match("./index.html");
          if (fallback) return withIsolationHeaders(fallback);
        }
        throw err;
      }
    })()
  );
});
