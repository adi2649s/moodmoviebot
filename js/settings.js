/**
 * Centralized client-side preferences store for MoodMovieBot.
 * Keeps playback, appearance, Reels, and Watch Party preferences synced
 * across open views and browser tabs, with an in-memory fallback when
 * browser storage is restricted.
 */

export const SETTINGS_KEY = "moodmovie.settings";
export const THEME_KEY = "moodmovie.theme";
export const PARTY_NAME_KEY = "moodmovie.party.displayName";
export const SETTINGS_EVENT = "moodmovie:settings-updated";

export const REELS_FEED_OPTIONS = [
  { id: "all", label: "For You" },
  { id: "movie", label: "Movies" },
  { id: "tv", label: "Shows" },
  { id: "favorites", label: "Saved" },
  { id: "Action", label: "Action" },
  { id: "Science Fiction", label: "Sci-Fi" },
  { id: "Thriller", label: "Thriller" },
  { id: "Anime", label: "Anime" },
  { id: "Comedy", label: "Comedy" },
  { id: "Drama", label: "Drama" },
  { id: "Romance", label: "Romance" },
];

export const ACCENT_THEME_OPTIONS = [
  { id: "crimson", label: "Crimson", swatch: "#e50914" },
  { id: "amber", label: "Amber", swatch: "#d97706" },
  { id: "emerald", label: "Emerald", swatch: "#10b981" },
  { id: "sapphire", label: "Sapphire", swatch: "#3b82f6" },
  { id: "teal", label: "Teal", swatch: "#0d9488" },
  { id: "rose", label: "Rose", swatch: "#e11d48" },
];

const VALID_ACCENTS = new Set(ACCENT_THEME_OPTIONS.map((opt) => opt.id));
const VALID_MOTION_MODES = new Set(["system", "full", "reduced"]);
const VALID_FIT_MODES = new Set(["wide", "fill"]);
const VALID_FEEDS = new Set(REELS_FEED_OPTIONS.map((opt) => opt.id));

export const DEFAULT_SETTINGS = Object.freeze({
  // Playback
  autoSwitchServer: true,
  autoCheckServers: true,
  defaultTheaterMode: false,
  trackWatchHistory: true,
  // Appearance
  accentTheme: "crimson",
  motionMode: "system",
  snowfall: true,
  heroTrailers: true,
  tvMode: false,
  // Reels
  reelsMuted: true,
  reelsAutoScroll: false,
  reelsFitMode: "wide",
  reelsDefaultFeed: "all",
});

const memoryStore = new Map();
const listeners = new Set();

function readRaw(key) {
  try {
    const val = localStorage.getItem(key);
    if (val !== null) return val;
  } catch {
    // Fall back to memory store when localStorage is blocked.
  }
  return memoryStore.has(key) ? memoryStore.get(key) : null;
}

function writeRaw(key, value) {
  memoryStore.set(key, String(value));
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // Ignore storage quota / privacy-mode restrictions.
  }
}

function sanitizeSettings(raw) {
  const input = raw && typeof raw === "object" ? raw : {};
  const accentTheme = VALID_ACCENTS.has(input.accentTheme) ? input.accentTheme : DEFAULT_SETTINGS.accentTheme;
  const motionMode = VALID_MOTION_MODES.has(input.motionMode) ? input.motionMode : DEFAULT_SETTINGS.motionMode;
  const reelsFitMode = VALID_FIT_MODES.has(input.reelsFitMode) ? input.reelsFitMode : DEFAULT_SETTINGS.reelsFitMode;
  const reelsDefaultFeed = VALID_FEEDS.has(input.reelsDefaultFeed) ? input.reelsDefaultFeed : DEFAULT_SETTINGS.reelsDefaultFeed;

  return {
    autoSwitchServer: typeof input.autoSwitchServer === "boolean" ? input.autoSwitchServer : DEFAULT_SETTINGS.autoSwitchServer,
    autoCheckServers: typeof input.autoCheckServers === "boolean" ? input.autoCheckServers : DEFAULT_SETTINGS.autoCheckServers,
    defaultTheaterMode: typeof input.defaultTheaterMode === "boolean" ? input.defaultTheaterMode : DEFAULT_SETTINGS.defaultTheaterMode,
    trackWatchHistory: typeof input.trackWatchHistory === "boolean" ? input.trackWatchHistory : DEFAULT_SETTINGS.trackWatchHistory,
    accentTheme,
    motionMode,
    snowfall: typeof input.snowfall === "boolean" ? input.snowfall : DEFAULT_SETTINGS.snowfall,
    heroTrailers: typeof input.heroTrailers === "boolean" ? input.heroTrailers : DEFAULT_SETTINGS.heroTrailers,
    tvMode: typeof input.tvMode === "boolean" ? input.tvMode : DEFAULT_SETTINGS.tvMode,
    reelsMuted: typeof input.reelsMuted === "boolean" ? input.reelsMuted : DEFAULT_SETTINGS.reelsMuted,
    reelsAutoScroll: typeof input.reelsAutoScroll === "boolean" ? input.reelsAutoScroll : DEFAULT_SETTINGS.reelsAutoScroll,
    reelsFitMode,
    reelsDefaultFeed,
  };
}

export function isEffectiveReducedMotion(motionMode = getSetting("motionMode")) {
  if (motionMode === "reduced") return true;
  if (motionMode === "full") return false;
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export function applySettingsToDOM(settings = getSettings()) {
  const root = document.documentElement;
  if (!root) return;
  const accentTheme = VALID_ACCENTS.has(settings.accentTheme) ? settings.accentTheme : DEFAULT_SETTINGS.accentTheme;
  const motionMode = VALID_MOTION_MODES.has(settings.motionMode) ? settings.motionMode : "system";
  root.dataset.accent = accentTheme;
  root.dataset.motionPref = motionMode;
  root.dataset.motion = isEffectiveReducedMotion(motionMode) ? "paused" : "running";
  root.dataset.snow = settings.snowfall ? "on" : "off";
  root.dataset.tv = settings.tvMode ? "on" : "off";
  if (document.body) {
    document.body.classList.toggle("is-tv", Boolean(settings.tvMode));
  }
}

export function setTvMode(enabled, { source = "local", requestFullscreen = false } = {}) {
  const next = Boolean(enabled);
  updateSettings({ tvMode: next }, { source });
  if (requestFullscreen && typeof document !== "undefined") {
    try {
      if (next && !document.fullscreenElement && document.documentElement.requestFullscreen) {
        const res = document.documentElement.requestFullscreen();
        if (res && typeof res.catch === "function") res.catch(() => {});
      } else if (!next && document.fullscreenElement && document.exitFullscreen) {
        const res = document.exitFullscreen();
        if (res && typeof res.catch === "function") res.catch(() => {});
      }
    } catch {
      // Fullscreen may be blocked by browser policy; TV layout still works seamlessly.
    }
  }
  return next;
}

export function toggleTvMode(options = {}) {
  return setTvMode(!getSetting("tvMode"), options);
}

export function getSettings() {
  try {
    const raw = readRaw(SETTINGS_KEY);
    return sanitizeSettings(raw ? JSON.parse(raw) : {});
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function getSetting(key) {
  const all = getSettings();
  return Object.prototype.hasOwnProperty.call(all, key) ? all[key] : DEFAULT_SETTINGS[key];
}

function emitSettingsUpdated(settings, changedKeys = [], source = "local") {
  const detail = { settings, changedKeys, source };
  listeners.forEach((fn) => {
    try {
      fn(detail);
    } catch {
      // Isolate listener errors so other subscribers stay synced.
    }
  });
  try {
    window.dispatchEvent(new CustomEvent(SETTINGS_EVENT, { detail }));
  } catch {
    // ignore
  }
}

export function updateSettings(partial, { source = "local" } = {}) {
  const prev = getSettings();
  const next = sanitizeSettings({ ...prev, ...(partial || {}) });
  const changedKeys = Object.keys(DEFAULT_SETTINGS).filter((k) => prev[k] !== next[k]);
  writeRaw(SETTINGS_KEY, JSON.stringify(next));
  applySettingsToDOM(next);
  emitSettingsUpdated(next, changedKeys, source);
  return next;
}

export function resetAllSettings() {
  const next = { ...DEFAULT_SETTINGS };
  writeRaw(SETTINGS_KEY, JSON.stringify(next));
  applySettingsToDOM(next);
  emitSettingsUpdated(next, Object.keys(DEFAULT_SETTINGS), "reset");
  return next;
}

export function getThemeSetting() {
  const saved = readRaw(THEME_KEY);
  if (saved === "light" || saved === "dark") return saved;
  return document.documentElement?.dataset.theme === "light" ? "light" : "dark";
}

export function applyThemeToDOM(theme) {
  const dark = theme !== "light";
  const nextTheme = dark ? "dark" : "light";
  document.documentElement.dataset.theme = nextTheme;
  const sw = document.getElementById("theme-switch");
  if (sw) {
    sw.setAttribute("aria-checked", String(dark));
    sw.title = `Switch to ${dark ? "light" : "dark"} mode`;
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", dark ? "#0a0a0d" : "#f4f2f3");
  return nextTheme;
}

export function setThemeSetting(theme, { source = "local" } = {}) {
  const nextTheme = applyThemeToDOM(theme);
  writeRaw(THEME_KEY, nextTheme);
  emitSettingsUpdated(getSettings(), ["theme"], source);
  return nextTheme;
}

export function subscribeSettings(fn) {
  if (typeof fn !== "function") return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Keep in sync across browser tabs and OS motion-preference changes.
if (typeof window !== "undefined") {
  applySettingsToDOM(getSettings());

  window.addEventListener("storage", (event) => {
    if (event.key === SETTINGS_KEY || event.key === null) {
      const next = getSettings();
      applySettingsToDOM(next);
      emitSettingsUpdated(next, Object.keys(DEFAULT_SETTINGS), "storage");
    } else if (event.key === THEME_KEY) {
      applyThemeToDOM(getThemeSetting());
      emitSettingsUpdated(getSettings(), ["theme"], "storage");
    } else if (event.key === PARTY_NAME_KEY) {
      emitSettingsUpdated(getSettings(), ["partyDisplayName"], "storage");
    }
  });

  try {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onMqChange = () => {
      if (getSetting("motionMode") === "system") {
        applySettingsToDOM(getSettings());
        emitSettingsUpdated(getSettings(), ["motionMode"], "system");
      }
    };
    if (mq.addEventListener) mq.addEventListener("change", onMqChange);
    else if (mq.addListener) mq.addListener(onMqChange);
  } catch {
    // ignore
  }
}
