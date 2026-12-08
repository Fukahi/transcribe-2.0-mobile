// Service Worker: Offline App Shell Cache + COOP/COEP header injection
// Enables SharedArrayBuffer / WASM PThreads on GitHub Pages while allowing
// Hugging Face CORS model downloads via COEP: credentialless.

const CACHE_NAME = "offline-transcribe-pwa-v5";
// Only precache the lightweight UI shell (~30 KB) so SW installs & enables COOP/COEP
// in <200ms without blocking on the 14 MB WASM binary (which is cached on first fetch).
const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./asr-worker.js",
  "./manifest.webmanifest",
  "./icon.svg"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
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

  // Only intercept same-origin requests; let Hugging Face model downloads go direct
  if (url.origin !== self.location.origin) return;

  if (req.cache === "only-if-cached" && req.mode !== "same-origin") return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(req, { ignoreSearch: true });
      if (cached) {
        return withIsolationHeaders(cached);
      }
      try {
        const netResp = await fetch(req);
        if (netResp && netResp.ok) {
          cache.put(req, netResp.clone()).catch(() => {});
        }
        return withIsolationHeaders(netResp);
      } catch (err) {
        if (req.mode === "navigate") {
          const fallback = await cache.match("./index.html");
          if (fallback) return withIsolationHeaders(fallback);
        }
        throw err;
      }
    })()
  );
});
