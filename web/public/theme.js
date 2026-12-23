// Sets the theme before the first paint, so a dark page never flashes white. src/lib/theme.tsx takes over from here.
document.documentElement.dataset.theme = localStorage.getItem("heimdall.theme") === "dark" ? "dark" : "light";
