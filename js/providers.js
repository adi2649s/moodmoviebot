/**
 * Single source of truth for all 13 streaming embed providers.
 * Keep provider configuration completely separate from TMDB metadata.
 *
 * All providers use TMDB IDs exclusively ({tmdb_id}).
 * Every URL template preserves exact query parameter casing (e.g. autoPlay vs autoplay),
 * non-standard path/query shapes, and hash fragments.
 */

export const PROVIDERS = [
  {
    id: "vidy",
    name: "Vidy",
    shortCode: "VD",
    colour: "#10b981",
    quality: "1080p",
    qualityDetail: "1080p",
    movieUrl: "https://www.vidy.st/movie/{tmdb_id}?autoplay=true",
    tvUrl: "https://www.vidy.st/tv/{tmdb_id}/{season}/{episode}?autoplay=true",
    requiresClick: false,
    sandboxCompatible: false, // Blocks iframe sandbox ("Iframe Sandbox Detected")
    startupTimeoutMs: 14000,
    notes: "Uses lowercase autoplay=true."
  },
  {
    id: "vidora",
    name: "Vidora",
    shortCode: "VO",
    colour: "#f59e0b",
    quality: "1080p",
    qualityDetail: "1080p",
    movieUrl: "https://vidora.ac/movie/{tmdb_id}",
    tvUrl: "https://vidora.ac/tv/{tmdb_id}/{season}/{episode}",
    requiresClick: false,
    sandboxCompatible: false, // Inline sandbox detection script
    startupTimeoutMs: 14000,
    notes: "Clean path-only TMDB URL with no query parameters."
  },
  {
    id: "rakan",
    name: "Rakan",
    shortCode: "RK",
    colour: "#e5484d",
    quality: "720p",
    qualityDetail: "720p",
    // Quirk: vixsrc.to requires camelCase `autoPlay=true` and `lang=en`.
    movieUrl: "https://vixsrc.to/movie/{tmdb_id}?autoPlay=true&lang=en",
    tvUrl: "https://vixsrc.to/tv/{tmdb_id}/{season}/{episode}?autoPlay=true&lang=en",
    requiresClick: false,
    sandboxCompatible: true,
    startAtParam: "startAt",
    progressOrigin: "https://vixsrc.to",
    startupTimeoutMs: 14000,
    notes: "Requires camelCase autoPlay=true and lang=en."
  },
  {
    id: "ryze",
    name: "Ryze",
    shortCode: "RZ",
    colour: "#f97316",
    quality: "1080p on some titles",
    qualityDetail: "1080p on roughly two of three titles",
    // Quirk: TV template adds `nextbutton=true` alongside title/poster/autoplay/player=jw.
    movieUrl: "https://vidlink.pro/movie/{tmdb_id}?title=true&poster=true&autoplay=true&player=jw",
    tvUrl: "https://vidlink.pro/tv/{tmdb_id}/{season}/{episode}?title=true&poster=true&autoplay=true&nextbutton=true&player=jw",
    requiresClick: false,
    sandboxCompatible: true,
    startAtParam: "startAt",
    progressOrigin: "https://vidlink.pro",
    startupTimeoutMs: 15000,
    notes: "Uses lowercase autoplay=true, player=jw, and nextbutton=true on TV."
  },
  {
    id: "vidrift",
    name: "Vidrift",
    shortCode: "VR",
    colour: "#dc2626",
    quality: "480p movie / 720p TV",
    qualityDetail: "480p for movies, 720p for TV",
    // Quirk: Parameters live in the URL hash fragment (#type=...) and MUST NOT be converted to a query string.
    movieUrl: "https://embed.vidrift.net/embed2/play#type=movie&id={tmdb_id}&autonext=0",
    tvUrl: "https://embed.vidrift.net/embed2/play#type=tv&id={tmdb_id}&season={season}&episode={episode}&autonext=0",
    requiresClick: false,
    sandboxCompatible: true,
    progressOrigin: "https://embed.vidrift.net",
    resumeMessage: "vidrift:resume",
    startupTimeoutMs: 15000,
    notes: "Hash-fragment router (#type=movie|tv); preserve fragment intact."
  },
  {
    id: "naafiri",
    name: "Naafiri",
    shortCode: "NF",
    colour: "#06b6d4",
    quality: "1080p",
    qualityDetail: "1080p, with 23–28 second startup",
    // Quirk: camelCase `autoPlay=true` and noticeably slower initial stream warm-up (23–28s).
    movieUrl: "https://vidfast.vc/movie/{tmdb_id}?autoPlay=true",
    tvUrl: "https://vidfast.vc/tv/{tmdb_id}/{season}/{episode}?autoPlay=true",
    requiresClick: false,
    sandboxCompatible: true,
    startAtParam: "startAt",
    progressOrigin: "https://vidfast.vc",
    progressOriginHosts: ["vidfast.vc", "vidfast.pro"],
    startupTimeoutMs: 32000,
    startupNote: "Allow 23–28 seconds for stream startup before switching.",
    notes: "Uses camelCase autoPlay=true and needs a longer startup timeout."
  },
  {
    id: "vidnest",
    name: "VidNest",
    shortCode: "VN",
    colour: "#14b8a6",
    quality: "536p movie / 720p TV",
    qualityDetail: "536p for movies, 720p for TV",
    movieUrl: "https://vidnest.fun/movie/{tmdb_id}",
    tvUrl: "https://vidnest.fun/tv/{tmdb_id}/{season}/{episode}",
    requiresClick: false,
    sandboxCompatible: true,
    startupTimeoutMs: 14000,
    notes: "Path-based TMDB embed."
  },
  {
    id: "bard",
    name: "Bard",
    shortCode: "BD",
    colour: "#d4a72c",
    quality: "480–720p",
    qualityDetail: "480–720p",
    // Quirk: TV path joins TMDB ID, season, and episode with hyphens instead of slashes.
    movieUrl: "https://moviesapi.to/movie/{tmdb_id}",
    tvUrl: "https://moviesapi.to/tv/{tmdb_id}-{season}-{episode}",
    requiresClick: false,
    sandboxCompatible: false,
    startupTimeoutMs: 15000,
    notes: "TV URL uses hyphenated {tmdb_id}-{season}-{episode}."
  },
  {
    id: "xayah",
    name: "Xayah",
    shortCode: "XY",
    colour: "#8b5cf6",
    quality: "720–802p",
    qualityDetail: "720–802p",
    // Quirk: Uses `tmdb=` query parameter and numeric `autoplay=1`.
    movieUrl: "https://vidsrc.sh/embed/movie?tmdb={tmdb_id}&autoplay=1",
    tvUrl: "https://vidsrc.sh/embed/tv?tmdb={tmdb_id}&season={season}&episode={episode}&autoplay=1",
    requiresClick: false,
    sandboxCompatible: false, // Loads /assets/sbx.js & /assets/adcheck.js
    startupTimeoutMs: 15000,
    notes: "Uses query param tmdb={tmdb_id} and numeric autoplay=1."
  },
  {
    id: "ekko",
    name: "Ekko",
    shortCode: "EK",
    colour: "#22c55e",
    quality: "720–1080p",
    qualityDetail: "720–1080p",
    // Quirk: Uses short query params `s=` and `e=` on TV plus camelCase `autoPlay=true`.
    movieUrl: "https://cinesrc.st/embed/movie/{tmdb_id}?autoPlay=true",
    tvUrl: "https://cinesrc.st/embed/tv/{tmdb_id}?s={season}&e={episode}&autoPlay=true",
    requiresClick: false,
    sandboxCompatible: true,
    startupTimeoutMs: 14000,
    notes: "TV uses ?s={season}&e={episode}&autoPlay=true."
  },
  {
    id: "anyembed",
    name: "AnyEmbed",
    shortCode: "AE",
    colour: "#a855f7",
    quality: "536p movie / 720p TV",
    qualityDetail: "536p for movies, 720p for TV",
    movieUrl: "https://player.smashystream.com/movie/{tmdb_id}",
    tvUrl: "https://player.smashystream.com/tv/{tmdb_id}?s={season}&e={episode}",
    requiresClick: false,
    sandboxCompatible: false,
    startupTimeoutMs: 15000,
    notes: "TV uses ?s={season}&e={episode}."
  },
  {
    id: "2embed",
    name: "2Embed",
    shortCode: "2E",
    colour: "#0ea5e9",
    quality: "Click Play required",
    qualityDetail: "Requires the viewer to click Play",
    // Quirk: TV path intentionally uses `&s={season}&e={episode}` directly after `{tmdb_id}` with no `?`.
    movieUrl: "https://www.2embed.cc/embed/{tmdb_id}",
    tvUrl: "https://www.2embed.cc/embedtv/{tmdb_id}&s={season}&e={episode}",
    requiresClick: true,
    sandboxCompatible: false, // Blocks sandboxed frames
    clickNote: "Extra step: click the Play button inside the 2Embed player to start playback.",
    startupTimeoutMs: 16000,
    notes: "TV URL uses /embedtv/{tmdb_id}&s={season}&e={episode} verbatim (no '?')."
  },
  {
    id: "multiembed",
    name: "MultiEmbed",
    shortCode: "ME",
    colour: "#64748b",
    quality: "Click Play required",
    qualityDetail: "Requires the viewer to click Play and choose a server",
    // Quirk: Requires explicit `&tmdb=1` flag alongside `video_id={tmdb_id}`.
    movieUrl: "https://multiembed.mov/?video_id={tmdb_id}&tmdb=1",
    tvUrl: "https://multiembed.mov/?video_id={tmdb_id}&tmdb=1&s={season}&e={episode}",
    requiresClick: true,
    sandboxCompatible: false,
    clickNote: "Extra step: click Play inside MultiEmbed and pick one of its internal servers.",
    startupTimeoutMs: 16000,
    notes: "Uses video_id={tmdb_id}&tmdb=1 and manual internal server selection."
  }
];

/**
 * Configurable failover priority order favouring quality and reliability.
 * Edit this single array to re-order automatic fallback across the entire app.
 */
export const PROVIDER_PRIORITY_ORDER = [
  "ekko",
  "ryze",
  "vidnest",
  "vidrift",
  "rakan",
  "naafiri",
  "vidy",
  "vidora",
  "xayah",
  "anyembed",
  "bard",
  "2embed",
  "multiembed"
];

export const PROVIDERS_BY_ID = Object.fromEntries(
  PROVIDERS.map((provider) => [provider.id, provider])
);

export const ORDERED_PROVIDERS = PROVIDER_PRIORITY_ORDER
  .map((id) => PROVIDERS_BY_ID[id])
  .filter(Boolean);

export function getProvider(id) {
  return PROVIDERS_BY_ID[String(id || "").toLowerCase()] || null;
}

export const PARTY_SYNC_PROVIDERS = ["ryze", "rakan", "vidrift", "naafiri"];

export function isProviderSyncCapable(providerOrId) {
  const provider = typeof providerOrId === "string" ? getProvider(providerOrId) : providerOrId;
  return Boolean(provider && (provider.startAtParam || provider.resumeMessage));
}

export function getPreferredSyncProviderId(currentId = "") {
  const current = getProvider(currentId);
  if (current && current.sandboxCompatible && isProviderSyncCapable(current)) {
    return current.id;
  }
  return PARTY_SYNC_PROVIDERS[0];
}

export function getNextProviderId(currentId, failedIds = new Set()) {
  const order = PROVIDER_PRIORITY_ORDER;
  const startIdx = Math.max(0, order.indexOf(currentId));
  for (let offset = 1; offset <= order.length; offset += 1) {
    const candidate = order[(startIdx + offset) % order.length];
    if (candidate !== currentId && !failedIds.has(candidate)) {
      return candidate;
    }
  }
  return order[(startIdx + 1) % order.length];
}
