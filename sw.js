/* EatMyDay service worker.
   Its jobs are to let the browser offer "Add to home screen" /
   Install, and to make sure a new index.html is picked up straight
   away. It stores nothing itself.

   Why the page fetch below is special: GitHub Pages serves
   index.html with "Cache-Control: max-age=600", so a plain
   fetch(event.request) is allowed to answer from the browser's
   HTTP cache and phones keep running the old copy of the app for
   up to 10 minutes after an update is pasted (closing and
   reopening does not help inside that window). For the page
   itself we therefore revalidate with the server every open:
   "no-cache" still uses the cached copy when the server says it
   is unchanged (a tiny 304 reply), but a pasted update shows on
   the very next open. Everything else goes to the network as
   before. */
self.addEventListener("install", function (event) {
  self.skipWaiting();
});

self.addEventListener("activate", function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", function (event) {
  var request = event.request;
  var url;
  try { url = new URL(request.url); } catch (e) { url = null; }
  var isAppPage = !!url &&
    request.method === "GET" &&
    url.origin === self.location.origin &&
    (request.mode === "navigate" ||
     url.pathname.endsWith("/") ||
     url.pathname.endsWith("/index.html"));
  if (isAppPage) {
    event.respondWith(
      fetch(url.href, { cache: "no-cache", credentials: "same-origin" })
        .catch(function () { return fetch(request); })
    );
    return;
  }
  event.respondWith(fetch(request));
});
