import { html, useRef } from "../ui.js";
import { navigate } from "../router.js";
import { fallbackPosterDataUri } from "../tmdb.js";

export function TrendingRankCard({ item, rank }) {
  const posterRef = useRef(null);
  const tiltFrameRef = useRef(0);
  const detailPath = `/${item.type === "tv" ? "tv" : "movie"}/${item.tmdbId}`;

  const handleOpen = (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(detailPath);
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

  const rankNum = Number(rank) || 1;
  const mediaLabel = item.type === "tv" ? "Series" : "Movie";

  return html`
    <article
      class=${"media-card trending-rank-card" + (rankNum >= 10 ? " is-double-digit" : "")}
      data-rank=${String(rankNum)}
      role="listitem"
    >
      <a
        class="media-card-link trending-rank-link"
        href=${detailPath}
        onClick=${handleOpen}
        onPointerMove=${handlePointerMove}
        onPointerLeave=${handlePointerLeave}
        aria-label=${`#${rankNum} Trending ${mediaLabel}: ${item.title}${item.year ? `, ${item.year}` : ""}`}
      >
        <div class="trending-rank-stage">
          <span class="trending-rank-num" aria-hidden="true">${rankNum}</span>
          <span class="media-card-poster trending-rank-poster" ref=${posterRef}>
            <img
              src=${item.poster || fallbackPosterDataUri(item.title, item.type)}
              alt=${`${item.title} poster`}
              width="500"
              height="750"
              loading=${rankNum <= 6 ? "eager" : "lazy"}
              fetchpriority=${rankNum <= 3 ? "high" : "auto"}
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
        </div>
        <div class="media-card-info trending-rank-info">
          <span class="media-card-title od-truncate">${item.title}</span>
          <span class="media-card-meta">
            ${item.year ? html`<span>${item.year}</span>` : null}
            ${item.rating ? html`
              <span class="tile-rating">
                <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-star"></use></svg>
                ${item.rating}
              </span>
            ` : null}
          </span>
        </div>
      </a>
    </article>
  `;
}
