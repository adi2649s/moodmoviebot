import { PROVIDER_PRIORITY_ORDER, getProvider } from "./providers.js";

const PREFIX = "moodmovie.";

function userScope() {
  const sub = window.__APP_AUTH__?.user?.sub;
  return sub ? `${String(sub).slice(0, 32)}.` : "";
}

function safeGet(key, fallback = null) {
  try {
    const val = localStorage.getItem(PREFIX + userScope() + key);
    return val === null ? fallback : val;
  } catch {
    return fallback;
  }
}

function safeSet(key, value) {
  try {
    localStorage.setItem(PREFIX + userScope() + key, value);
  } catch {
    // Ignore storage quota / privacy-mode errors gracefully.
  }
}

export function clearUserStorage() {
  try {
    const scope = userScope();
    const toDelete = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (
        (scope && k.startsWith(PREFIX + scope))
        || k === PREFIX + "favorites"
        || k === PREFIX + "name"
        || k === PREFIX + "continueWatching"
        || k === PREFIX + "watchSignals"
        || k === PREFIX + "preferredProvider"
        || k.startsWith(PREFIX + "titleProvider.")
      ) {
        toDelete.push(k);
      }
    }
    toDelete.forEach((k) => localStorage.removeItem(k));
  } catch {
    // ignore
  }
}

function safeJsonGet(key, fallback) {
  try {
    const raw = safeGet(key, null);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function getPreferredProvider() {
  const saved = safeGet("preferredProvider", "");
  return getProvider(saved)?.id || PROVIDER_PRIORITY_ORDER[0];
}

export function setPreferredProvider(providerId) {
  const provider = getProvider(providerId);
  if (provider) safeSet("preferredProvider", provider.id);
}

export function getTitleProvider(type, tmdbId) {
  const key = `titleProvider.${type}.${tmdbId}`;
  const saved = safeGet(key, "");
  return getProvider(saved)?.id || null;
}

export function setTitleProvider(type, tmdbId, providerId) {
  const provider = getProvider(providerId);
  if (!provider) return;
  safeSet(`titleProvider.${type}.${tmdbId}`, provider.id);
  setPreferredProvider(provider.id);
}

export function resolveInitialProvider(requestedServer, type, tmdbId, requireSandboxSafe = true) {
  const fromQuery = getProvider(requestedServer);
  if (fromQuery) return fromQuery.id;

  const forTitle = getProvider(getTitleProvider(type, tmdbId));
  if (forTitle && (!requireSandboxSafe || forTitle.sandboxCompatible)) {
    return forTitle.id;
  }

  const preferred = getProvider(getPreferredProvider());
  if (preferred && (!requireSandboxSafe || preferred.sandboxCompatible)) {
    return preferred.id;
  }

  return PROVIDER_PRIORITY_ORDER[0];
}

export function getContinueWatching() {
  migrateLegacyKey("continueWatching", mergeContinueLists);
  const list = safeJsonGet("continueWatching", []);
  return normalizeContinueList(list);
}

function normalizeContinueList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  return list
    .filter((item) => item && item.tmdbId != null)
    .map((item) => ({
      ...item,
      type: item.type === "tv" ? "tv" : "movie",
      updatedAt: Number(item.updatedAt) || 0
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .filter((item) => {
      const key = `${item.type}:${item.tmdbId}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 16);
}

function mergeContinueLists(primary, legacy) {
  return normalizeContinueList([
    ...(Array.isArray(primary) ? primary : []),
    ...(Array.isArray(legacy) ? legacy : [])
  ]);
}

function migrateLegacyKey(key, merge) {
  const scope = userScope();
  if (!scope) return;
  try {
    const legacyKey = PREFIX + key;
    const legacyRaw = localStorage.getItem(legacyKey);
    if (legacyRaw === null) return;
    const scopedKey = PREFIX + scope + key;
    const scopedRaw = localStorage.getItem(scopedKey);
    if (scopedRaw === null) {
      localStorage.setItem(scopedKey, legacyRaw);
    } else if (merge) {
      let current = [];
      let old = [];
      try { current = JSON.parse(scopedRaw) || []; } catch { current = []; }
      try { old = JSON.parse(legacyRaw) || []; } catch { old = []; }
      localStorage.setItem(scopedKey, JSON.stringify(merge(current, old)));
    }
    localStorage.removeItem(legacyKey);
  } catch {
    // Ignore storage restrictions.
  }
}

export function recordContinueWatching(entry) {
  if (!entry || !entry.tmdbId) return [];
  const type = entry.type === "tv" ? "tv" : "movie";
  const current = getContinueWatching().filter(
    (item) => !(String(item.tmdbId) === String(entry.tmdbId) && item.type === type)
  );
  const next = [
    {
      tmdbId: Number(entry.tmdbId) || entry.tmdbId,
      type,
      title: entry.title || `Title #${entry.tmdbId}`,
      year: entry.year || "",
      poster: entry.poster || "",
      rating: entry.rating ?? null,
      season: type === "tv" ? Number(entry.season || 1) : undefined,
      episode: type === "tv" ? Number(entry.episode || 1) : undefined,
      serverId: entry.serverId || getPreferredProvider(),
      updatedAt: Date.now()
    },
    ...current
  ].slice(0, 16);
  safeSet("continueWatching", JSON.stringify(next));
  try {
    window.dispatchEvent(new CustomEvent("moodmovie:watch-updated"));
  } catch {
    // ignore
  }
  return next;
}

export function getWatchSignals() {
  migrateLegacyKey("watchSignals", mergeWatchSignals);
  const list = safeJsonGet("watchSignals", []);
  return Array.isArray(list) ? list : [];
}

function mergeWatchSignals(primary, legacy) {
  const merged = new Map();
  for (const item of [...(Array.isArray(primary) ? primary : []), ...(Array.isArray(legacy) ? legacy : [])]) {
    if (!item || item.tmdbId == null) continue;
    const key = `${item.type === "tv" ? "tv" : "movie"}:${item.tmdbId}`;
    const existing = merged.get(key);
    if (!existing || (Number(item.updatedAt) || 0) >= (Number(existing.updatedAt) || 0)) {
      merged.set(key, item);
    }
  }
  return Array.from(merged.values())
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
    .slice(0, 36);
}

export function recordWatchSignal(entry) {
  if (!entry || !entry.tmdbId) return [];
  const type = entry.type === "tv" ? "tv" : "movie";
  const key = `${type}:${entry.tmdbId}`;
  const current = getWatchSignals();
  const existing = current.find((item) => `${item.type}:${item.tmdbId}` === key);
  const secondsDelta = Math.max(0, Math.min(300, Number(entry.secondsDelta) || 0));
  const eventType = entry.eventType === "detail" && existing?.eventType === "watch"
    ? "watch"
    : (entry.eventType || existing?.eventType || "watch");

  const episodeKey = type === "tv" ? `${entry.season || 1}:${entry.episode || 1}` : null;
  const seenEpisodes = new Set(Array.isArray(existing?.episodes) ? existing.episodes : []);
  if (episodeKey && eventType === "watch") seenEpisodes.add(episodeKey);

  const updated = {
    tmdbId: Number(entry.tmdbId) || entry.tmdbId,
    type,
    title: String(entry.title || existing?.title || "").slice(0, 120),
    genres: Array.isArray(entry.genres) && entry.genres.length ? entry.genres.slice(0, 6) : (existing?.genres || []),
    moods: Array.isArray(entry.moods) && entry.moods.length ? entry.moods.slice(0, 4) : (existing?.moods || []),
    watchSeconds: Math.min(14400, (Number(existing?.watchSeconds) || 0) + secondsDelta),
    views: Math.min(20, (Number(existing?.views) || 0) + (entry.incrementView ? 1 : 0) || 1),
    episodes: Array.from(seenEpisodes).slice(-24),
    episodesWatched: Math.max(1, seenEpisodes.size || 1),
    eventType,
    updatedAt: Date.now()
  };

  const next = [
    updated,
    ...current.filter((item) => `${item.type}:${item.tmdbId}` !== key)
  ].slice(0, 36);
  safeSet("watchSignals", JSON.stringify(next));
  try {
    window.dispatchEvent(new CustomEvent("moodmovie:watch-updated"));
  } catch {
    // ignore
  }
  return next;
}

export function removeContinueWatching(type, tmdbId) {
  const next = getContinueWatching().filter(
    (item) => !(String(item.tmdbId) === String(tmdbId) && item.type === type)
  );
  safeSet("continueWatching", JSON.stringify(next));
  try {
    window.dispatchEvent(new CustomEvent("moodmovie:watch-updated"));
  } catch {
    // ignore
  }
  return next;
}
