(function () {
  if (location.protocol !== "file:") {
    var base = document.createElement("base");
    base.href = "/";
    document.head.appendChild(base);
  }
  try {
    var savedTheme = localStorage.getItem("moodmovie.theme");
    if (savedTheme === "light") document.documentElement.dataset.theme = "light";
  } catch (e) {
    /* The dashboard also works with in-memory preferences. */
  }
})();
