// Minimal network-first Service Worker for PWA installability (never caches API responses)
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  // Always go straight to network so live stock & auth stay fresh
  event.respondWith(fetch(event.request));
});
