import { html, useRef } from "../ui.js";
import { navigate } from "../router.js";
import { fallbackPosterDataUri } from "../tmdb.js";

export function PosterCard({ item, sublabel = "", compact = false }) {
  const posterRef = useRef(null);
  const tiltFrameRef = useRef(0);
  const detailPath = `/${item.type === "tv" ? "tv" : "movie"}/${item.tmdbId}`;
  const watchPath = item.type === "tv"
    ? `/watch/tv/${item.tmdbId}/${item.season || 1}/${item.episode || 1}${item.serverId ? `?server=${item.serverId}` : ""}`
    : `/watch/movie/${item.tmdbId}${item.serverId ? `?server=${item.serverId}` : ""}`;

  const targetPath = compact ? watchPath : detailPath;

  const handleOpen = (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(targetPath);
  };

  const handlePointerMove = (e) => {
    if (e.pointerType === "touch") return;
    const el = posterRef.current;
    if (!el || tiltFrameRef.current) return;
    const clientX = e.clientX;
    const clientY = e.clientY;
    tiltFrameRef.current = requestAnimationFrame(() => {
      tiltFrameRef.current = 0;
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = (clientX - rect.left) / rect.width;
      const y = (clientY - rect.top) / rect.height;
      el.style.setProperty("--rx", `${((0.5 - y) * 11).toFixed(2)}deg`);
      el.style.setProperty("--ry", `${((x - 0.5) * 13).toFixed(2)}deg`);
      el.style.setProperty("--gx", `${(x * 100).toFixed(1)}%`);
      el.style.setProperty("--gy", `${(y * 100).toFixed(1)}%`);
    });
  };

  const handlePointerLeave = () => {
    if (tiltFrameRef.current) {
      cancelAnimationFrame(tiltFrameRef.current);
      tiltFrameRef.current = 0;
    }
    const el = posterRef.current;
    if (!el) return;
    el.style.removeProperty("--rx");
    el.style.removeProperty("--ry");
    el.style.removeProperty("--gx");
    el.style.removeProperty("--gy");
  };

  const metaParts = [];
  if (sublabel) {
    metaParts.push(sublabel);
  } else {
    if (item.year) metaParts.push(String(item.year));
    metaParts.push(item.type === "tv" ? "Series" : "Movie");
  }

  return html`
    <article class=${"media-card" + (compact ? " is-compact" : "")}>
      <a
        class="media-card-link"
        href=${targetPath}
        onClick=${handleOpen}
        onPointerMove=${handlePointerMove}
        onPointerLeave=${handlePointerLeave}
        aria-label=${`${item.title}${item.year ? `, ${item.year}` : ""}`}
      >
        <span class="media-card-poster" ref=${posterRef}>
          <img
            src=${item.poster || fallbackPosterDataUri(item.title, item.type)}
            alt=${`${item.title} poster`}
            width="500"
            height="750"
            loading=${compact ? "lazy" : "eager"}
            decoding="async"
            referrerPolicy="no-referrer"
            onError=${(e) => {
              if (e.currentTarget.dataset.fallbackApplied) return;
              e.currentTarget.dataset.fallbackApplied = "1";
              e.currentTarget.src = fallbackPosterDataUri(item.title, item.type);
            }}
          />
          <span class="media-card-glare" aria-hidden="true"></span>
          <span class="media-hover-cue" aria-hidden="true">
            <svg class="od-icon" viewBox="0 0 24 24"><use href="#i-play"></use></svg>
          </span>
        </span>
        <span class="media-card-info">
          <span class="media-card-title od-truncate">${item.title}</span>
          <span class="media-card-meta">
            <span class="od-truncate">${metaParts.join(" · ")}</span>
            ${Number.isFinite(item.rating) ? html`
              <span class="tile-rating" title="User rating">
                <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-star"></use></svg>
                ${item.rating.toFixed(1)}
              </span>
            ` : null}
          </span>
        </span>
      </a>
    </article>
  `;
}
