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
    var root = document.documentElement;
    var savedTheme = localStorage.getItem("moodmovie.theme");
    if (savedTheme === "light") {
      root.dataset.theme = "light";
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", "#f4f2f3");
    }

    var rawSettings = localStorage.getItem("moodmovie.settings");
    var parsed = rawSettings ? JSON.parse(rawSettings) : {};
    var motionMode = parsed && (parsed.motionMode === "full" || parsed.motionMode === "reduced" || parsed.motionMode === "system")
      ? parsed.motionMode
      : "system";
    var prefersReduced = false;
    try {
      prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch (e) {
      prefersReduced = false;
    }
    var effectiveReduced = motionMode === "reduced" || (motionMode === "system" && prefersReduced);
    var validAccents = { crimson: 1, amber: 1, emerald: 1, sapphire: 1, teal: 1, rose: 1 };
    var accentTheme = parsed && validAccents[parsed.accentTheme] ? parsed.accentTheme : "crimson";
    root.dataset.accent = accentTheme;
    root.dataset.motionPref = motionMode;
    root.dataset.motion = effectiveReduced ? "paused" : "running";
    root.dataset.snow = parsed && parsed.snowfall === false ? "off" : "on";
    root.dataset.tv = parsed && parsed.tvMode === true ? "on" : "off";
  } catch (e) {
    /* The dashboard also works with in-memory preferences. */
  }
})();
