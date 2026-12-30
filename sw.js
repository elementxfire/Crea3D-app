const CACHE_NAME = "crea3d-pwa-v27";
const IMAGE_CACHE_NAME = "crea3d-img-v1";
const MAX_IMAGE_CACHE_ENTRIES = 150;

const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./manifest.json",
  "./apple-touch-icon.png",
  "./icon-192.png",
  "./icon-512.png"
];

function isCacheableProductImage(req, url) {
  if (req.destination !== "image") return false;
  if (url.hostname === "script.google.com" || url.hostname === "script.googleusercontent.com") {
    return false;
  }
  return (
    (url.hostname === "drive.google.com" && url.pathname.startsWith("/thumbnail")) ||
    url.hostname.endsWith(".googleusercontent.com")
  );
}

async function trimImageCache(cache) {
  try {
    const keys = await cache.keys();
    if (keys.length <= MAX_IMAGE_CACHE_ENTRIES) return;
    const excess = keys.length - MAX_IMAGE_CACHE_ENTRIES;
    await Promise.all(keys.slice(0, excess).map((k) => cache.delete(k)));
  } catch (_) {}
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.all(
          APP_SHELL.map((asset) =>
            fetch(asset, { cache: "no-cache" })
              .then((res) => (res && res.ok ? cache.put(asset, res) : null))
              .catch(() => null)
          )
        )
      )
      .catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME && k !== IMAGE_CACHE_NAME)
          .map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);

  // Never cache live Google Apps Script API calls
  if (url.hostname === "script.google.com" || url.hostname === "script.googleusercontent.com") {
    return;
  }

  // Cache-First with background trim for Drive / Googleusercontent product thumbnails
  if (isCacheableProductImage(req, url)) {
    event.respondWith(
      caches.open(IMAGE_CACHE_NAME).then((cache) =>
        cache.match(req).then((cached) => {
          if (cached) return cached;
          return fetch(req).then((res) => {
            if (res && (res.ok || res.type === "opaque")) {
              const copy = res.clone();
              event.waitUntil(
                cache
                  .put(req, copy)
                  .then(() => trimImageCache(cache))
                  .catch(() => {})
              );
            }
            return res;
          });
        })
      )
    );
    return;
  }

  // Stale-While-Revalidate for same-origin app shell (instant startup, background refresh)
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache
          .match(req)
          .then((hit) => hit || (req.mode === "navigate" ? cache.match("./index.html") : undefined))
          .then((cached) => {
            const networkPromise = fetch(req, { cache: "no-cache" })
              .then((res) => {
                if (res && res.ok) {
                  const copy = res.clone();
                  cache.put(req, copy).catch(() => {});
                }
                return res;
              })
              .catch(() => cached);

            if (cached) {
              event.waitUntil(networkPromise);
              return cached;
            }
            return networkPromise;
          })
      )
    );
  }
});
