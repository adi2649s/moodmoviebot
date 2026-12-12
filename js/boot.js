(function () {
  // Keep every relative asset URL anchored to the app root, even when the page
  // is opened through a nested SPA route such as /tv/87108 or /watch/movie/123.
  try {
    var script = document.currentScript;
    if (script && script.src && location.protocol !== "file:") {
      var assetUrl = new URL(script.src, location.href);
      var rootPath = assetUrl.pathname.replace(/\/js\/boot\.js$/, "/");
      if (!document.querySelector("base")) {
        var base = document.createElement("base");
        base.href = assetUrl.origin + rootPath;
        document.head.appendChild(base);
      }
    }
  } catch (error) {
    // A missing <base> only affects relative asset URLs; the app still runs.
  }
  try {
    var savedTheme = localStorage.getItem("moodmovie.theme");
    if (savedTheme === "light") document.documentElement.dataset.theme = "light";
  } catch (e) {
    /* The dashboard also works with in-memory preferences. */
  }
})();
