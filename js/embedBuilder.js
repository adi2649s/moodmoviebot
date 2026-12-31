import { getProvider } from "./providers.js";

/**
 * Normalizes a positive integer segment such as TMDB ID, season, or episode.
 * Encodes only when non-numeric characters appear so numeric IDs remain clean.
 */
function encodeSegment(value, fallback = null) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  const raw = String(value).trim();
  if (!raw) return fallback;
  return /^[0-9]+$/.test(raw) ? raw : encodeURIComponent(raw);
}

/**
 * Appends a documented start-time query parameter (e.g. `startAt=120`) without
 * re-parsing through `new URL()`, preserving exact casing and hash fragments.
 */
function appendStartAt(url, paramName, startAtSec) {
  const sec = Math.floor(Number(startAtSec) || 0);
  if (!paramName || sec < 1) return url;
  const hashIdx = url.indexOf("#");
  const base = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : "";
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}${encodeURIComponent(paramName)}=${sec}${hash}`;
}

/**
 * Reusable embed URL builder for all 13 providers.
 *
 * Guarantees:
 * - Uses TMDB IDs everywhere.
 * - Replaces {tmdb_id}, {season}, and {episode} directly without re-parsing
 *   via `new URL()`, preserving exact parameter casing (autoPlay vs autoplay),
 *   Vidrift's hash-based fragment (#type=...), and 2Embed's `&s=` path quirk.
 * - Optionally appends a verified provider startAt parameter when requested.
 *
 * @param {object|string} provider - Provider config object or provider ID.
 * @param {"movie"|"tv"} type - Content type.
 * @param {number|string} tmdbId - TMDB numeric ID.
 * @param {number|string} [season=1] - TV season number.
 * @param {number|string} [episode=1] - TV episode number.
 * @param {{ startAtSec?: number }} [options] - Optional playback start options.
 * @returns {string} Ready-to-embed provider URL.
 */
export function buildEmbedUrl(provider, type, tmdbId, season = 1, episode = 1, options = {}) {
  const resolvedProvider = typeof provider === "string" ? getProvider(provider) : provider;
  if (!resolvedProvider) {
    throw new Error(`Unknown streaming provider: ${String(provider)}`);
  }

  const normalizedType = String(type || "movie").toLowerCase() === "tv" ? "tv" : "movie";
  const safeTmdbId = encodeSegment(tmdbId);
  if (!safeTmdbId) {
    throw new Error("A valid TMDB ID is required to build an embed URL.");
  }

  const template = normalizedType === "tv" ? resolvedProvider.tvUrl : resolvedProvider.movieUrl;
  if (!template) {
    throw new Error(`Provider ${resolvedProvider.name} does not support ${normalizedType}.`);
  }

  let builtUrl;
  if (normalizedType === "movie") {
    builtUrl = template.replace(/\{tmdb_id\}/g, safeTmdbId);
  } else {
    const safeSeason = encodeSegment(season, "1");
    const safeEpisode = encodeSegment(episode, "1");
    builtUrl = template
      .replace(/\{tmdb_id\}/g, safeTmdbId)
      .replace(/\{season\}/g, safeSeason)
      .replace(/\{episode\}/g, safeEpisode);
  }

  if (options?.startAtSec && resolvedProvider.startAtParam) {
    return appendStartAt(builtUrl, resolvedProvider.startAtParam, options.startAtSec);
  }
  return builtUrl;
}
