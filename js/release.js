const UPCOMING_STATUS = /^(upcoming|planned|in production|post production|rumored|announced)$/i;

// The catalog only carries a release year. A few titles are announced for a
// specific date inside the current year, so keep their verified dates here.
// Update this map when a date moves; entries with no date use the year rule.
const KNOWN_RELEASE_DATES = new Map([
  ["movie:1170608", "2026-12-18"] // Dune: Part Three
]);

/**
 * A title is treated as upcoming when the catalog explicitly says so, when it
 * carries a future release date, or when its year is in the future. Titles with
 * no date metadata keep their current behaviour.
 */
export function isUpcomingTitle(item, now = new Date()) {
  if (!item) return false;
  if (item.comingSoon === true) return true;
  if (item.status && UPCOMING_STATUS.test(String(item.status).trim())) return true;
  const known = KNOWN_RELEASE_DATES.get(`${item.type === "tv" ? "tv" : "movie"}:${item.tmdbId}`);
  const releaseDate = item.releaseDate || known;
  if (releaseDate) {
    const released = Date.parse(releaseDate);
    if (Number.isFinite(released)) return released > now.getTime();
  }
  const year = Number(item.year);
  return Number.isFinite(year) && year > now.getFullYear();
}

export function isReleasedTitle(item, now = new Date()) {
  return !isUpcomingTitle(item, now);
}

export function releaseDateLabel(item) {
  if (!item) return "";
  if (item.releaseDate) {
    const released = Date.parse(item.releaseDate);
    if (Number.isFinite(released)) {
      const date = new Date(released);
      const formatted = date.toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric" });
      return `Coming soon · ${formatted}`;
    }
  }
  return "Coming soon";
}
