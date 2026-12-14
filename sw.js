/* EatMyDay service worker.
   Its only job is to let the browser offer "Add to home screen" /
   Install. It caches nothing on purpose: every request goes to
   the network, so a new index.html shows up straight away and
   nobody is stuck on an old copy of the app. */
self.addEventListener("install", function (event) {
  self.skipWaiting();
});

self.addEventListener("activate", function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", function (event) {
  event.respondWith(fetch(event.request));
});