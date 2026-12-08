// Service Worker v11: Offline App Shell Cache + COOP/COEP header injection
// Network-first for lightweight HTML/JS/CSS (always picks up updates in 1 reload when online,
// falls back to Cache Storage when offline); Cache-first for the 14 MB immutable WASM binary.

const CACHE_NAME = "offline-transcribe-pwa-v11";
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
      // Only prune stale app-shell caches; NEVER touch "offline-transcribe-models-v1" (downloaded models)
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

  // Only intercept same-origin requests; let Hugging Face model downloads go direct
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

      // Network-first for HTML/JS/CSS so updates apply immediately when online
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
