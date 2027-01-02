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
   list changes, and bump LIB_CACHE whenever a pinned library
   version in index.html changes: that drops any bad or stale
   library copy in one go (a wrong-bytes reply is stored here
   before the page's integrity hash can reject it, so without a
   bump it would be served forever). An index.html-only update
   needs no bump: the network-first fetch above replaces the
   stored copy on next open.
   skipWaiting + clients.claim mean a new worker never waits behind
   open tabs; the page already running is never reloaded mid-meal,
   it just picks the new copy up on its next open. */
var SHELL_CACHE = "eatmyday-shell-v112"; /* v1.11.93: 48-hour audit fix-all (HIGH 1-5, medium copy/UX, safe P3) */
var LIB_CACHE = "eatmyday-libs-v4"; /* v1.3.5: evict again — tf arrived without loadLayersModel on Richard's phone */
var SHELL_FILES = [
  "./index.html",
  "./pro.html",
  "./manifest.json",
  "./favicon.svg"
];
/* Only the pinned library packages the app itself loads are
   ever stored, never anything else those hosts serve. */
var LIB_PATH_PREFIXES = {
  "cdn.jsdelivr.net": ["/npm/@supabase/supabase-js@",
    "/npm/@tensorflow/tfjs@", "/npm/@tensorflow-models/coco-ssd@",
    "/npm/@ericblade/quagga2@", "/npm/onnxruntime-web@"],
  "unpkg.com": ["/@supabase/supabase-js@", "/@tensorflow/tfjs@",
    "/@tensorflow-models/coco-ssd@", "/@ericblade/quagga2@",
    "/onnxruntime-web@"],
  "storage.googleapis.com": ["/tfjs-models/"]
};

self.addEventListener("install", function (event) {
  self.skipWaiting();
  event.waitUntil(
    caches.open(SHELL_CACHE).then(function (cache) {
      /* One file failing must not fail the whole install. */
      return Promise.all(SHELL_FILES.map(function (path) {
        return fetch(path, { cache: "reload", credentials: "same-origin" })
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
  /* Only the app page itself, at the root of this worker's scope,
     never another page on the site (pro.html is a shell file
     below) and never a mistyped folder: storing any other page
     under "./index.html" would poison the offline shell, and
     serving the app under a wrong folder breaks its relative
     manifest, icons and worker address. */
  var scopePath = "/";
  try { scopePath = new URL(self.registration.scope).pathname; } catch (e) {}
  return request.method === "GET" &&
    url.origin === self.location.origin &&
    (url.pathname === scopePath ||
     url.pathname === scopePath + "index.html");
}
function looksLikeApp(text) {
  return typeof text === "string" &&
    text.indexOf("EatMyDay") >= 0 &&
    text.indexOf('id="app"') >= 0;
}
function isShellFile(url) {
  if (url.origin !== self.location.origin) return false;
  return /\/(manifest\.json|favicon\.svg|pro\.html)$/
    .test(url.pathname);
}
function isLibraryFile(url) {
  var prefixes = LIB_PATH_PREFIXES[url.hostname];
  if (!prefixes) return false;
  return prefixes.some(function (prefix) {
    return url.pathname.indexOf(prefix) === 0;
  });
}

self.addEventListener("fetch", function (event) {
  var request = event.request;
  if (request.method !== "GET") return; /* payments/sync: untouched */
  var url;
  try { url = new URL(request.url); } catch (e) { return; }

  if (isAppPage(request, url)) {
    var cachedCopy = caches.match("./index.html");
    var network = fetch(url.href, { cache: "no-cache", credentials: "same-origin" })
      .then(function (res) {
        /* A server error, a redirect, or a captive-portal login
           page answering 200 must not beat the saved app, and
           must never replace it. Only a reply that really is
           the app is shown over the copy and stored. With no
           saved copy, whatever came back is shown as-is. */
        if (!res || !res.ok || res.redirected) {
          return cachedCopy.then(function (cached) {
            return cached || res;
          });
        }
        var type = res.headers && res.headers.get
          ? String(res.headers.get("content-type") || "") : "";
        if (type && type.indexOf("text/html") < 0) {
          return cachedCopy.then(function (cached) {
            return cached || res;
          });
        }
        return res.clone().text().then(function (text) {
          if (!looksLikeApp(text)) {
            return cachedCopy.then(function (cached) {
              return cached || res;
            });
          }
          /* v1.11.28: chain the store into this promise. It used
             to be fire-and-forget, so when the 3.5s race served
             the stored copy, waitUntil could finish and the
             worker be killed before the 4MB write landed — the
             background refresh silently never happened and
             refresh kept showing the old version. */
          return caches.open(SHELL_CACHE)
            .then(function (cache) {
              return cache.put("./index.html", new Response(text, {
                headers: { "Content-Type": "text/html; charset=utf-8" }
              }));
            })
            .then(function () { return res; })
            .catch(function () { return res; });
        }).catch(function () { return res; });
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
          var refresh = fetch(request, { cache: "no-cache" }).then(function (res) {
            if (res && res.ok && !res.redirected)
              return cache.put(request, res.clone()).then(
                function () { return res; }, function () { return res; });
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
              return cache.put(request, res.clone()).then(
                function () { return res; }, function () { return res; });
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

/* Meal reminders: the server only sends when that meal is not
   logged yet. Tapping opens EatMyDay on Today. */
/* Notification artwork. The shipped logo is a black square tile,
   which Android draws as a plain square, and as the badge (alpha
   channel only) it became a solid white square. So the worker
   cuts the round plate out of favicon.svg on a transparent
   canvas for the icon, and lifts the amber fork out as a white
   silhouette for the badge. Generated once per worker life;
   any failure falls back to the plain icon, never to silence. */
var notifArtwork = null;
function makeNotifArtwork() {
  if (notifArtwork) return notifArtwork;
  /* The shell cache already holds the icon: read it from there
     first instead of the network, so a stalled connection can
     never eat the reminder. Network is only the fallback. */
  notifArtwork = caches.match("./favicon.svg")
    .then(function (cached) {
      if (cached) return cached.blob();
      return fetch("./favicon.svg").then(function (res) { return res.blob(); });
    })
    .then(function (blob) { return createImageBitmap(blob); })
    .then(function (img) {
      /* New logo plate ring in the 512 source: centre ~256,256 r~189. */
      var icon = new OffscreenCanvas(256, 256);
      var ictx = icon.getContext("2d");
      ictx.beginPath();
      ictx.arc(128, 128, 126, 0, Math.PI * 2);
      ictx.clip();
      ictx.drawImage(img, 0, 0, 512, 512, 0, 0, 256, 256);
      /* Fork in the source: x 216-296, y 166-446. */
      var badge = new OffscreenCanvas(96, 96);
      var bctx = badge.getContext("2d");
      bctx.drawImage(img, 207, 150, 98, 310, 24, 4, 48, 88);
      var px = bctx.getImageData(0, 0, 96, 96);
      var d = px.data;
      for (var i = 0; i < d.length; i += 4) {
        var amber = d[i] > 140 && d[i + 1] > 80 && d[i + 1] < 200 && d[i + 2] < 120;
        d[i] = 255; d[i + 1] = 255; d[i + 2] = 255;
        d[i + 3] = amber ? 255 : 0;
      }
      bctx.putImageData(px, 0, 0);
      return Promise.all([
        icon.convertToBlob({ type: "image/png" }),
        badge.convertToBlob({ type: "image/png" })
      ]);
    })
    .then(function (blobs) {
      return {
        icon: URL.createObjectURL(blobs[0]),
        badge: URL.createObjectURL(blobs[1])
      };
    })
    .catch(function () {
      notifArtwork = null;
      return { icon: "./favicon.svg", badge: undefined };
    });
  return notifArtwork;
}

self.addEventListener("push", function (event) {
  var data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) {}
  var title = data.title || "EatMyDay";
  var options = {
    body: data.body || "Time to log your meal.",
    icon: "./favicon.svg",
    tag: data.tag || "eatmyday-reminder",
    data: { url: data.url || "./" }
  };
  /* Artwork gets 2 seconds at most: a hung icon fetch or decode
     falls back to the plain icon and the reminder still shows.
     The artwork promise keeps running for the next reminder. */
  var artworkOrPlain = Promise.race([
    makeNotifArtwork(),
    new Promise(function (resolve) {
      setTimeout(function () {
        resolve({ icon: "./favicon.svg", badge: undefined });
      }, 2000);
    })
  ]);
  event.waitUntil(
    artworkOrPlain.then(function (art) {
      options.icon = art.icon;
      if (art.badge) options.badge = art.badge;
      return self.registration.showNotification(title, options);
    }).catch(function () {
      /* Artwork must never eat the reminder itself: one retry
         with the plain icon, and if even that is refused
         (permission revoked mid-push) swallow it instead of
         retrying the identical call into an unhandled rejection. */
      if (!options.badge && options.icon === "./favicon.svg") return null;
      delete options.badge;
      options.icon = "./favicon.svg";
      return self.registration.showNotification(title, options)
        .catch(function () { return null; });
    })
  );
});

self.addEventListener("notificationclick", function (event) {
  event.notification.close();
  /* Absolute target inside this worker's scope; anything else in
     the payload falls back to the app root. */
  var scope = self.registration.scope;
  var target = scope;
  try {
    var parsed = new URL(
      (event.notification.data && event.notification.data.url) || "./", scope);
    if (parsed.origin === self.location.origin) target = parsed.href;
  } catch (e) {}
  var scopePath = "/";
  try { scopePath = new URL(scope).pathname; } catch (e) {}
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true })
      .then(function (list) {
        /* Chromium allows ONE window interaction per notification
           click: navigate() + focus() together can spend it on the
           navigate and get the focus refused, so the tap looks
           dead and the app never comes forward (Richard, 2026-12-24).
           So: an already-open app window gets focus() only — it
           keeps whatever screen and unsaved meal it had. Any other
           page of ours (pro.html) is not the app, so it is left
           alone and a fresh app window opens instead, which the
           installed app captures. Exactly one of focus/openWindow. */
        for (var i = 0; i < list.length; i++) {
          var client = list[i];
          var path = "";
          try { path = new URL(client.url).pathname; } catch (e) {}
          if ((path === scopePath || path === scopePath + "index.html") &&
              "focus" in client) {
            return client.focus().catch(function () {
              return clients.openWindow(target);
            });
          }
        }
        return clients.openWindow(target);
      })
  );
});
