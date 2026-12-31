import { html, render, useState, useEffect } from "./ui.js";
import { parseRoute, subscribeRoute, navigate } from "./router.js";
import { clearUserStorage } from "./storage.js";
import "./settings.js?v=3";
import { initTvMode } from "./tvMode.js?v=1";
import { DetailView } from "./components/DetailView.js?v=2";
import { WatchPlayer } from "./components/WatchPlayer.js?v=10";
import { SearchView } from "./components/SearchView.js";
import { ReelsView } from "./components/ReelsView.js?v=7";
import { PartyLobbyView } from "./components/PartyLobbyView.js?v=8";
import { SettingsDialogContent } from "./components/SettingsDialog.js?v=4";
import { HomeDiscoveryExtras } from "./components/HomeDiscoveryExtras.js";
import { ChatCompanion } from "./components/ChatCompanion.js?v=2";
import { LoginView } from "./components/LoginView.js";
import { setActiveChatMovie } from "./chatBus.js";
import { reloadTrainedBundle } from "./searchEngine.js";
import { initSearchSuggestions } from "./searchSuggest.js";

function SpaShell() {
  const [route, setRoute] = useState(() => parseRoute());

  useEffect(() => subscribeRoute(setRoute), []);

  useEffect(() => {
    const discoverEl = document.getElementById("discover");
    const spaEl = document.getElementById("spa-view-root");
    const snowEl = document.getElementById("snowfall");
    const snowBankWrap = document.getElementById("snow-bank-wrap");
    const isHome = route.view === "home";
    if (discoverEl) discoverEl.hidden = !isHome;
    if (spaEl) spaEl.hidden = isHome;
    if (snowEl) snowEl.hidden = !isHome;
    if (snowBankWrap) snowBankWrap.hidden = !isHome;
    document.body.classList.toggle("is-subview", !isHome);
    document.body.classList.toggle("is-reels", route.view === "reels");

    const headerSearchInput = document.getElementById("header-search-input");
    if (headerSearchInput) {
      headerSearchInput.value = route.view === "search" ? (route.query || "") : "";
    }

    document.querySelectorAll(".nav-action").forEach((el) => el.removeAttribute("aria-current"));
    if (isHome) {
      document.getElementById("discover-nav")?.setAttribute("aria-current", "page");
      document.title = "MoodMovieBot · Discover & Stream";
      setActiveChatMovie(null);
    } else if (route.view === "reels") {
      document.getElementById("reels-nav")?.setAttribute("aria-current", "page");
    } else if (route.view === "party" || (route.view === "watch" && route.party)) {
      document.getElementById("party-nav")?.setAttribute("aria-current", "page");
      if (route.view === "party") setActiveChatMovie(null);
    } else if (route.view === "search") {
      document.getElementById("search-nav")?.setAttribute("aria-current", "page");
      setActiveChatMovie(null);
    }
  }, [route]);

  if (route.view === "watch") {
    return html`<${WatchPlayer}
      type=${route.type}
      tmdbId=${route.tmdbId}
      season=${route.season}
      episode=${route.episode}
      serverParam=${route.server}
      partyCode=${route.party}
    />`;
  }

  if (route.view === "detail") {
    return html`<${DetailView} type=${route.type} tmdbId=${route.tmdbId} />`;
  }

  if (route.view === "search") {
    return html`<${SearchView} initialQuery=${route.query} initialType=${route.type} initialGenre=${route.genre} />`;
  }

  if (route.view === "reels") {
    return html`<${ReelsView} initialGenre=${route.genre} initialType=${route.type} initialTmdbId=${route.tmdbId} />`;
  }

  if (route.view === "party") {
    return html`<${PartyLobbyView}
      code=${route.code}
      initialType=${route.type}
      initialTmdbId=${route.tmdbId}
      initialSeason=${route.season}
      initialEpisode=${route.episode}
    />`;
  }

  if (route.view === "not-found") {
    document.title = "Page Not Found · MoodMovieBot";
    return html`
      <section class="wrap empty-state" style="margin-block: 48px;" aria-labelledby="not-found-title">
        <h1 class="section-title" id="not-found-title">Page not found</h1>
        <p>The page <code>${route.path}</code> does not exist.</p>
        <a class="solid-button" href="/" onClick=${(e) => { e.preventDefault(); navigate("/"); }}>Back to Discover</a>
      </section>
    `;
  }

  return null;
}

let dashboardBooted = false;
let dashboardBootPromise = null;

function loadScriptSequential(src) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[data-dynamic-src="${src}"]`);
    if (existing) {
      resolve();
      return;
    }
    const s = document.createElement("script");
    s.src = src;
    s.async = false;
    s.dataset.dynamicSrc = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.body.appendChild(s);
  });
}

async function reloadCatalogScript(version) {
  return new Promise((resolve, reject) => {
    const old = document.querySelector("script[data-catalog-script]");
    if (old) old.remove();
    const s = document.createElement("script");
    s.src = `catalog.js?v=${encodeURIComponent(String(version || Date.now()))}`;
    s.async = false;
    s.dataset.catalogScript = "1";
    s.onload = () => resolve(true);
    s.onerror = () => reject(new Error("Failed to reload catalog.js"));
    document.body.appendChild(s);
  });
}

let loadedCatalogVersion = Number(window.__APP_CONFIG__?.catalogVersion || 0);

window.__refreshMoodCatalog = async () => {
  try {
    const resp = await fetch("/api/catalog/version", { headers: { Accept: "application/json" } });
    if (!resp.ok) return false;
    const data = await resp.json();
    const nextVer = Number(data?.version || 0);
    if (nextVer && nextVer !== loadedCatalogVersion) {
      await Promise.all([reloadCatalogScript(nextVer), reloadTrainedBundle(nextVer)]);
      loadedCatalogVersion = nextVer;
      window.dispatchEvent(new CustomEvent("moodmovie:catalog-updated", { detail: { version: nextVer } }));
      return true;
    }
  } catch {
    // Offline or static Vercel host without /api/catalog/version
  }
  return false;
};

async function ensureDashboardBooted() {
  if (dashboardBooted) return;
  if (dashboardBootPromise) return dashboardBootPromise;
  dashboardBootPromise = (async () => {
    const cfgVer = Number(window.__APP_CONFIG__?.catalogVersion || 0);
    const catalogSrc = cfgVer ? `catalog.js?v=${cfgVer}` : `catalog.js?v=${Date.now()}`;
    const scripts = [
      catalogSrc,
      "assets/three/three.min.js",
      "assets/three/css3d.js",
      "winter-cinema.js?v=14",
      "js/heroFeature.js?v=9",
      "app.js?v=11"
    ];
    for (const src of scripts) {
      await loadScriptSequential(src);
    }

    const spaRoot = document.getElementById("spa-view-root");
    if (spaRoot) render(html`<${SpaShell} />`, spaRoot);

    const extrasRoot = document.getElementById("home-extras-root");
    if (extrasRoot) render(html`<${HomeDiscoveryExtras} />`, extrasRoot);

    const chatRoot = document.getElementById("chat-root");
    if (chatRoot) render(html`<${ChatCompanion} />`, chatRoot);

    const headerSearchForm = document.getElementById("header-search-form");
    const headerSearchInput = document.getElementById("header-search-input");
    if (headerSearchForm && headerSearchInput) {
      initSearchSuggestions();
    }
    if (!window.__mmbCatalogPoller) {
      window.__mmbCatalogPoller = true;
      setInterval(() => {
        if (!document.hidden && typeof window.__refreshMoodCatalog === "function") {
          window.__refreshMoodCatalog();
        }
      }, 8000);
      window.addEventListener("focus", () => {
        if (typeof window.__refreshMoodCatalog === "function") window.__refreshMoodCatalog();
      });
    }
    dashboardBooted = true;
  })().catch((err) => {
    console.error("[MoodMovieBot] Dashboard boot failed:", err);
    dashboardBootPromise = null;
  });
  return dashboardBootPromise;
}

function AuthGate() {
  const cfg = window.__APP_CONFIG__ || {};
  const initialAuth = cfg.initialAuth || { authenticated: false, user: null, excel: null };
  const [auth, setAuth] = useState(initialAuth);
  const [csrfToken, setCsrfToken] = useState(cfg.csrfToken || "");
  const [gisNonce, setGisNonce] = useState(cfg.gisNonce || "");
  const [route, setRoute] = useState(() => parseRoute());
  const [pendingPath, setPendingPath] = useState(() => {
    const p = location.pathname + location.search;
    return p && !p.startsWith("/login") ? p : "/";
  });

  useEffect(() => subscribeRoute(setRoute), []);

  useEffect(() => {
    if (!cfg.hasAuthApi) return;
    let cancelled = false;
    fetch("/api/auth/session")
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        if (data.csrfToken) {
          setCsrfToken(data.csrfToken);
          if (window.__APP_CONFIG__) window.__APP_CONFIG__.csrfToken = data.csrfToken;
        }
        if (data.gisNonce) {
          setGisNonce(data.gisNonce);
          if (window.__APP_CONFIG__) window.__APP_CONFIG__.gisNonce = data.gisNonce;
        }
        const nextAuth = {
          authenticated: Boolean(data.authenticated),
          user: data.user || null,
        };
        if (window.__APP_CONFIG__) {
          window.__APP_CONFIG__.oauthConfigured = Boolean(data.oauthConfigured);
          window.__APP_CONFIG__.googleClientId = data.googleClientId || "";
        }
        window.__APP_AUTH__ = nextAuth;
        window.dispatchEvent(new CustomEvent("moodmovie:auth-updated", { detail: nextAuth }));
        setAuth(nextAuth);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const onAuthChanged = (e) => {
      if (e.detail) setAuth(e.detail);
    };
    window.addEventListener("moodmovie:auth-updated", onAuthChanged);
    return () => window.removeEventListener("moodmovie:auth-updated", onAuthChanged);
  }, []);

  const showLogin = cfg.hasAuthApi && route.view === "login" && !auth.authenticated;

  useEffect(() => {
    const signInBtn = document.getElementById("profile-signin");
    const logoutBtn = document.getElementById("profile-logout");
    if (signInBtn) signInBtn.hidden = Boolean(auth.authenticated);
    if (logoutBtn) logoutBtn.hidden = !auth.authenticated;
  }, [auth.authenticated]);

  useEffect(() => {
    const loginRoot = document.getElementById("login-root");
    document.body.classList.toggle("is-login", showLogin);
    if (loginRoot) loginRoot.hidden = !showLogin;

    if (showLogin) {
      document.title = "MoodMovieBot · Sign in with Google";
    } else {
      ensureDashboardBooted();
      if (auth.authenticated && route.view === "login") {
        navigate(pendingPath || "/", { replace: true });
      }
    }
  }, [showLogin, auth.authenticated, route.view, pendingPath]);

  if (!showLogin) return null;

  return html`<${LoginView}
    googleClientId=${cfg.googleClientId || ""}
    gisNonce=${gisNonce}
    csrfToken=${csrfToken}
    onSuccess=${(data) => {
      if (data.csrfToken) {
        setCsrfToken(data.csrfToken);
        if (window.__APP_CONFIG__) window.__APP_CONFIG__.csrfToken = data.csrfToken;
      }
      const nextAuth = {
        authenticated: true,
        user: data.user,
      };
      window.__APP_AUTH__ = nextAuth;
      if (data.user?.name) {
        try {
          localStorage.setItem("moodmovie.name", data.user.name.slice(0, 32));
        } catch {
          // ignore
        }
      }
      window.dispatchEvent(new CustomEvent("moodmovie:auth-updated", { detail: nextAuth }));
      setAuth(nextAuth);
      navigate(pendingPath || "/", { replace: true });
    }}
  />`;
}

function mountApp() {
  const cfg = window.__APP_CONFIG__ || {};
  if (cfg.initialAuth) {
    window.__APP_AUTH__ = cfg.initialAuth;
  }
  const loginRoot = document.getElementById("login-root");
  if (loginRoot) {
    if (cfg.hasAuthApi && !cfg.initialAuth?.authenticated) {
      document.body.classList.add("is-login");
      loginRoot.hidden = false;
    }
    render(html`<${AuthGate} />`, loginRoot);
  }

  const headerSearchForm = document.getElementById("header-search-form");
  const headerSearchInput = document.getElementById("header-search-input");
  if (headerSearchForm && headerSearchInput) {
    headerSearchForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const q = headerSearchInput.value.trim();
      navigate(q ? `/search?q=${encodeURIComponent(q)}` : "/search");
    });
  }

  // Compact navigation drawer for laptop, tablet, and mobile widths.
  const navToggle = document.getElementById("nav-toggle");
  const mainNav = document.getElementById("main-nav");
  if (navToggle && mainNav) {
    const setNavOpen = (open) => {
      mainNav.classList.toggle("is-open", open);
      navToggle.setAttribute("aria-expanded", String(open));
      navToggle.setAttribute("aria-label", open ? "Close navigation menu" : "Open navigation menu");
    };
    navToggle.addEventListener("click", (event) => {
      event.stopPropagation();
      setNavOpen(!mainNav.classList.contains("is-open"));
    });
    mainNav.addEventListener("click", (event) => {
      if (event.target.closest("a, button")) setNavOpen(false);
    });
    document.addEventListener("click", (event) => {
      if (!mainNav.classList.contains("is-open")) return;
      if (mainNav.contains(event.target) || navToggle.contains(event.target)) return;
      setNavOpen(false);
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && mainNav.classList.contains("is-open")) {
        setNavOpen(false);
        navToggle.focus();
      }
    });
    subscribeRoute(() => setNavOpen(false));
  }

  // Reels nav link -> /reels
  const reelsNav = document.getElementById("reels-nav");
  if (reelsNav) {
    reelsNav.addEventListener("click", (e) => {
      e.preventDefault();
      navigate("/reels");
    });
  }

  // Watch Party nav link -> /party
  const partyNav = document.getElementById("party-nav");
  if (partyNav) {
    partyNav.addEventListener("click", (e) => {
      e.preventDefault();
      navigate("/party");
    });
  }

  // Search nav link -> /search
  const searchNav = document.getElementById("search-nav");
  if (searchNav) {
    searchNav.addEventListener("click", (e) => {
      e.preventDefault();
      navigate("/search");
    });
  }

  // Home/brand & Discover nav return to Home view when on a sub-route
  const homeLink = document.getElementById("home-link");
  const discoverNav = document.getElementById("discover-nav");
  [homeLink, discoverNav].forEach((el) => {
    el?.addEventListener("click", () => {
      if (parseRoute().view !== "home") {
        navigate("/");
      }
    });
  });

  // Feature spotlight Watch & Details buttons
  const watchFeatureBtn = document.getElementById("watch-feature");
  if (watchFeatureBtn) {
    watchFeatureBtn.addEventListener("click", (e) => {
      e.preventDefault();
      const feature = document.getElementById("feature");
      const type = feature?.dataset.type || "movie";
      const tmdbId = feature?.dataset.tmdbId;
      if (!tmdbId) return;
      const target = type === "tv"
        ? `/watch/tv/${tmdbId}/1/1`
        : `/watch/movie/${tmdbId}`;
      navigate(target);
    });
  }

  const detailFeatureBtn = document.getElementById("detail-feature");
  if (detailFeatureBtn) {
    detailFeatureBtn.addEventListener("click", (e) => {
      e.preventDefault();
      const feature = document.getElementById("feature");
      const type = feature?.dataset.type || "movie";
      const tmdbId = feature?.dataset.tmdbId;
      if (!tmdbId) return;
      navigate(`/${type}/${tmdbId}`);
    });
  }

  // Settings center modal
  const settingsBtn = document.getElementById("settings-open");
  const settingsDialog = document.getElementById("settings-dialog");
  const settingsRoot = document.getElementById("settings-root");

  if (settingsRoot) {
    render(html`<${SettingsDialogContent} dialogId="settings-dialog" />`, settingsRoot);
  }

  if (settingsBtn && settingsDialog) {
    settingsBtn.addEventListener("click", () => {
      if (!settingsDialog.open) {
        settingsDialog.showModal();
        document.body.classList.add("modal-open");
        const activeTab = settingsDialog.querySelector('.settings-tab[aria-selected="true"]');
        activeTab?.focus({ preventScroll: true });
      }
    });
    settingsDialog.addEventListener("close", () => {
      const otherOpen = document.querySelector("dialog[open]");
      document.body.classList.toggle("modal-open", Boolean(otherOpen));
      if (!otherOpen && settingsBtn.isConnected) {
        settingsBtn.focus({ preventScroll: true });
      }
    });
  }

  // Initialize TV Mode switcher, remote hints, and spatial D-pad navigation
  initTvMode();

  // Global "/" shortcut to jump to search
  window.addEventListener("keydown", (event) => {
    const tag = event.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "/") {
      event.preventDefault();
      if (headerSearchInput) {
        headerSearchInput.focus();
        headerSearchInput.select();
      }
    }
  });

  // Profile Sign in / Sign out
  const profileDialog = document.getElementById("profile-dialog");
  const signInBtn = document.getElementById("profile-signin");
  const logoutBtn = document.getElementById("profile-logout");

  if (signInBtn) {
    signInBtn.addEventListener("click", () => {
      if (profileDialog?.open) profileDialog.close();
      navigate("/login");
    });
  }

  if (logoutBtn) {
    logoutBtn.addEventListener("click", async () => {
      try {
        let token = window.__APP_CONFIG__?.csrfToken || "";
        if (!token) {
          const s = await fetch("/api/auth/session").then((r) => r.json()).catch(() => null);
          token = s?.csrfToken || "";
        }
        const resp = await fetch("/api/auth/logout", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": token,
          },
          body: "{}",
        });
        const ldata = await resp.json().catch(() => null);
        if (ldata?.csrfToken && window.__APP_CONFIG__) {
          window.__APP_CONFIG__.csrfToken = ldata.csrfToken;
        }
      } catch {
        // continue local sign out
      }
      if (profileDialog?.open) profileDialog.close();
      clearUserStorage();
      const nextAuth = {
        authenticated: false,
        user: null,
      };
      window.__APP_AUTH__ = nextAuth;
      window.dispatchEvent(new CustomEvent("moodmovie:auth-updated", { detail: nextAuth }));
      navigate("/login", { replace: true });
    });
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", mountApp);
} else {
  mountApp();
}
