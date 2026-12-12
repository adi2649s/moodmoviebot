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
  const list = safeJsonGet("continueWatching", []);
  return Array.isArray(list) ? list : [];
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
  return next;
}

export function removeContinueWatching(type, tmdbId) {
  const next = getContinueWatching().filter(
    (item) => !(String(item.tmdbId) === String(tmdbId) && item.type === type)
  );
  safeSet("continueWatching", JSON.stringify(next));
  return next;
}
