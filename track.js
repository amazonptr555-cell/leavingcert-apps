// Counts page visits and store clicks in GoatCounter (no cookies).
// See the numbers at https://<LC_STATS_CODE>.goatcounter.com
// Load this before smartlink.js: phones are redirected to the store straight away,
// so each count is sent with sendBeacon, which finishes even after the page is left.
(function () {
  // The "code" chosen when signing up at goatcounter.com. Empty = tracking off.
  var LC_STATS_CODE = "leavingcertapps";
  var LIVE_HOST = /^(www\.)?leavingcertapps\.ie$/;

  function send(path, title, isEvent) {
    try {
      if (!LC_STATS_CODE || !LIVE_HOST.test(location.hostname) || navigator.webdriver) return;
      var q = "?p=" + encodeURIComponent(path) + "&t=" + encodeURIComponent(title) +
        "&r=" + encodeURIComponent(document.referrer) + "&s=" + screen.width +
        "&q=" + encodeURIComponent(location.search) +
        (isEvent ? "&e=true" : "") + "&rnd=" + Math.random().toString(36).slice(2, 7);
      navigator.sendBeacon("https://" + LC_STATS_CODE + ".goatcounter.com/count" + q);
    } catch (e) { /* tracking must never stop the link from working */ }
  }

  var id = window.LC_APP_ID;
  var app = (window.LC_APPS || {})[id] || {};

  // store is "app-store" or "google-play"
  window.LC_TRACK_STORE = function (store) {
    send(store + "/" + id, (app.name || id) + " → " + (store === "app-store" ? "App Store" : "Google Play"), true);
  };

  send(id ? "/" + id + "/" : "/", app.name || document.title, false);
})();
