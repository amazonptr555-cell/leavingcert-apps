// Sends each visitor to the right store for this app and their device.
// Each app page sets window.LC_APP_ID before loading this file.
(function () {
  var app = (window.LC_APPS || {})[window.LC_APP_ID] || {};
  var ua = navigator.userAgent || "";
  var isIOS = /iPhone|iPad|iPod/i.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1); // iPadOS reports as a Mac
  var isAndroid = /Android/i.test(ua);

  if (isIOS && app.ios) { leave("app-store", app.ios); }
  if (isAndroid && app.android) { leave("google-play", app.android); }

  document.documentElement.className = isAndroid ? "android" : (isIOS ? "ios" : "desktop");
  document.addEventListener("DOMContentLoaded", function () {
    setButton("ios", app.ios, "App Store: coming soon", "app-store");
    setButton("android", app.android, "Android: coming soon", "google-play");
  });

  // Counts the visit (track.js), then goes to the store. Goes straight there if tracking is off.
  function leave(store, url) {
    function go() { window.location.replace(url); }
    if (window.LC_TRACK_STORE) window.LC_TRACK_STORE(store, go); else go();
  }

  function setButton(id, url, comingSoon, store) {
    var a = document.getElementById(id);
    if (!a) return;
    if (url) { a.href = url; a.addEventListener("click", function (e) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || !window.LC_TRACK_STORE) return; // new tab: the page stays open
      e.preventDefault();
      window.LC_TRACK_STORE(store, function () { window.location.href = url; });
    }); }
    else { a.textContent = comingSoon; a.removeAttribute("href"); a.className += " off"; }
  }
})();
