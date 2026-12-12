const UPCOMING_STATUS = /^(upcoming|planned|in production|post production|rumored|announced)$/i;

/**
 * A title is treated as upcoming when the catalog explicitly says so, when it
 * carries a future release date, or when its year is in the future. Titles with
 * no date metadata keep their current behaviour.
 */
export function isUpcomingTitle(item, now = new Date()) {
  if (!item) return false;
  if (item.comingSoon === true) return true;
  if (item.status && UPCOMING_STATUS.test(String(item.status).trim())) return true;
  if (item.releaseDate) {
    const released = Date.parse(item.releaseDate);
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
