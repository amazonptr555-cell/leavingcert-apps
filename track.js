// Counts one open of this page (see worker/). Load after apps.js and before smartlink.js: phones are redirected to the
// store straight away, and sendBeacon finishes even after the page is left.
(function () {
  try {
    if (!window.LC_STATS_URL || !/^(www\.)?leavingcertapps\.ie$/.test(location.hostname) || navigator.webdriver) return;
    navigator.sendBeacon(window.LC_STATS_URL + "/hit", JSON.stringify({ app: window.LC_APP_ID || "home" }));
  } catch (e) { /* counting must never stop the link from working */ }
})();
