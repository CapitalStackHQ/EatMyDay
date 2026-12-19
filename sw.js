/* EatMyDay service worker.
   Jobs: (1) let the browser offer Install / Add to home screen;
   (2) a pushed index.html shows on the very next open while online;
   (3) the installed app still opens with no connection.

   How: the page is network-first with revalidation ("no-cache"
   still allows a tiny 304 when unchanged, because GitHub Pages
   serves index.html with "Cache-Control: max-age=600"). Every good
   copy is also stored, so offline — or a connection slower than
   3.5 seconds — opens the last good copy instead of the browser's
   no-connection page. The stored copy is kept under one fixed name
   ("./index.html"), never under the address that was opened, so
   ?page=privacy, ?checkout=... and sign-in return addresses are
   never saved or replayed; the address bar keeps the real address.

   Library files (the accounts, photo-checker and barcode code)
   come from public file hosts with the version in the address, so
   a stored copy can never be the wrong version: cache-first, and
   offline photo checks work after the first online one. The big
   photo-checker model is NOT stored here — the app already keeps
   it in its own "meal-photo-clip-v1" cache, and storing it twice
   would waste about 90MB. Nothing from Supabase, Open Food Facts
   or Stripe is ever stored: that is live account/payment data.

   Bump the version numbers below whenever this file or the shell
   list changes. An index.html-only update needs no bump: the
   network-first fetch above replaces the stored copy on next open.
   skipWaiting + clients.claim mean a new worker never waits behind
   open tabs; the page already running is never reloaded mid-meal,
   it just picks the new copy up on its next open. */
var SHELL_CACHE = "eatmyday-shell-v1";
var LIB_CACHE = "eatmyday-libs-v1";
var SHELL_FILES = [
  "./index.html",
  "./manifest.json",
  "./icon-192.png",
  "./icon-512.png",
  "./favicon-64.png"
];
var LIB_HOSTS = ["cdn.jsdelivr.net", "unpkg.com"];
var LIB_PATH_PREFIX = { "storage.googleapis.com": "/tfjs-models/" };

self.addEventListener("install", function (event) {
  self.skipWaiting();
  event.waitUntil(
    caches.open(SHELL_CACHE).then(function (cache) {
      /* One file failing must not fail the whole install. */
      return Promise.all(SHELL_FILES.map(function (path) {
        return fetch(path, { cache: "no-cache", credentials: "same-origin" })
          .then(function (res) {
            if (res && res.ok && !res.redirected) return cache.put(path, res);
          })
          .catch(function () {});
      }));
    }).catch(function () {})
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (names) {
      return Promise.all(names.map(function (name) {
        var ours = name.indexOf("eatmyday-shell-") === 0 ||
                   name.indexOf("eatmyday-libs-") === 0;
        if (ours && name !== SHELL_CACHE && name !== LIB_CACHE)
          return caches.delete(name);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

function isAppPage(request, url) {
  /* Only the app page itself, never another page on the site
     (pro.html is a shell file below): storing any other page
     under "./index.html" would poison the offline shell. */
  return request.method === "GET" &&
    url.origin === self.location.origin &&
    (url.pathname.endsWith("/") ||
     url.pathname.endsWith("/index.html"));
}
function isShellFile(url) {
  if (url.origin !== self.location.origin) return false;
  return /\/(manifest\.json|icon-192\.png|icon-512\.png|favicon-64\.png|pro\.html)$/
    .test(url.pathname);
}
function isLibraryFile(url) {
  if (LIB_HOSTS.indexOf(url.hostname) >= 0) return true;
  var prefix = LIB_PATH_PREFIX[url.hostname];
  return !!prefix && url.pathname.indexOf(prefix) === 0;
}

self.addEventListener("fetch", function (event) {
  var request = event.request;
  if (request.method !== "GET") return; /* payments/sync: untouched */
  var url;
  try { url = new URL(request.url); } catch (e) { return; }

  if (isAppPage(request, url)) {
    var network = fetch(url.href, { cache: "no-cache", credentials: "same-origin" })
      .then(function (res) {
        if (res && res.ok && !res.redirected) {
          var copy = res.clone();
          caches.open(SHELL_CACHE)
            .then(function (cache) { return cache.put("./index.html", copy); })
            .catch(function () {});
        }
        return res;
      });
    event.waitUntil(network.catch(function () {}));
    event.respondWith(
      caches.match("./index.html").then(function (cached) {
        if (!cached) return network; /* first ever open: wait for it */
        /* Stored copy exists: give the network 3.5s to bring a
           newer one, then open what we have. The network fetch
           above still finishes and refreshes the stored copy. */
        return Promise.race([
          network,
          new Promise(function (resolve) {
            setTimeout(function () { resolve(cached); }, 3500);
          })
        ]).catch(function () { return cached; });
      })
    );
    return;
  }

  if (isShellFile(url)) {
    /* Stale-while-revalidate: instant from store, refreshed behind. */
    event.respondWith(
      caches.open(SHELL_CACHE).then(function (cache) {
        return cache.match(request).then(function (cached) {
          var refresh = fetch(request).then(function (res) {
            if (res && res.ok && !res.redirected) cache.put(request, res.clone());
            return res;
          }).catch(function () { return cached; });
          event.waitUntil(refresh.catch(function () {}));
          return cached || refresh;
        });
      })
    );
    return;
  }

  if (isLibraryFile(url)) {
    /* Version is in the address, so cache-first cannot go stale.
       Only real (non-opaque) good replies are stored, so the
       integrity hashes in index.html still check what runs. */
    event.respondWith(
      caches.open(LIB_CACHE).then(function (cache) {
        return cache.match(request).then(function (cached) {
          if (cached) return cached;
          return fetch(request).then(function (res) {
            if (res && res.ok && res.type !== "opaque")
              cache.put(request, res.clone()).catch(function () {});
            return res;
          });
        });
      })
    );
    return;
  }
  /* Everything else (Supabase, Open Food Facts, Stripe, Hugging
     Face model): straight to the network, never stored here. */
});
