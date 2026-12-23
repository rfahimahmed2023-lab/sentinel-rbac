// Sets the theme before the first paint, so a dark page never flashes white. src/lib/theme.tsx takes over from here.
(function () {
  var chosen = localStorage.getItem("heimdall.theme");
  var open = /^\/(login|register|forgot-password|reset-password|verify-email|invitation|accept-invite)?\/?$/.test(location.pathname);
  document.documentElement.dataset.theme = chosen === "light" || chosen === "dark" ? chosen : open ? "light" : "dark";
})();
