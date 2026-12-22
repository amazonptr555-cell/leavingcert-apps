// Counts page visits and store opens in Ahrefs Web Analytics (no cookies). Load after apps.js and before smartlink.js.
(function () {
  var MAX_WAIT = 1500; // ms: the longest a visitor is held back so that their visit can be counted
  var live = /^(www\.)?leavingcertapps\.ie$/.test(location.hostname);
  if (!window.LC_AHREFS_KEY || !live) return; // smartlink.js then goes straight to the store

  var ready = false, failed = false, waiting = [];
  function settle() { waiting.splice(0).forEach(function (f) { f(); }); }

  var s = document.createElement("script");
  s.async = true;
  s.src = "https://analytics.ahrefs.com/analytics.js"; // sends the page visit by itself when it loads
  s.setAttribute("data-key", window.LC_AHREFS_KEY);
  s.setAttribute("data-no-link-click", ""); // store_open below covers the buttons, so don't count them twice
  s.onload = function () { ready = true; settle(); };
  s.onerror = function () { failed = true; settle(); };
  document.head.appendChild(s);

  // store is "app-store" or "google-play". go() is called once: when the count is sent, or after MAX_WAIT.
  window.LC_TRACK_STORE = function (store, go) {
    var gone = false;
    function leave() { if (!gone) { gone = true; go(); } }
    setTimeout(leave, MAX_WAIT);
    function count() {
      if (gone) return;
      if (failed || !window.AhrefsAnalytics) return leave();
      try { window.AhrefsAnalytics.sendEvent("store_open", { props: { app: window.LC_APP_ID, store: store }, callback: leave }); }
      catch (e) { leave(); }
    }
    if (ready || failed) count(); else waiting.push(count);
  };
})();
