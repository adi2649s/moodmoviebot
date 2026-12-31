import { html, useState, useEffect, useMemo, useRef } from "../ui.js";
import { navigate } from "../router.js";
import { ORDERED_PROVIDERS } from "../providers.js";
import {
  getTitleDetails,
  getSeasonEpisodes,
  getStreamableCatalog,
  fallbackPosterDataUri
} from "../tmdb.js";
import { getSimilarTitles, explainSimilarity, MOOD_WORDS } from "../similarity.js";
import { openCinemaChat, setActiveChatMovie } from "../chatBus.js";
import { recordWatchSignal } from "../storage.js";

export function DetailView({ type, tmdbId }) {
  const isTv = type === "tv";
  const [details, setDetails] = useState(null);
  const [selectedSeason, setSelectedSeason] = useState(1);
  const [selectedServer, setSelectedServer] = useState("auto");
  const [episodes, setEpisodes] = useState([]);
  const [loadingEpisodes, setLoadingEpisodes] = useState(false);
  const posterCaseRef = useRef(null);
  const tiltFrameRef = useRef(0);

  useEffect(() => {
    let active = true;
    setDetails(null);
    setSelectedSeason(1);
    getTitleDetails(type, tmdbId).then((data) => {
      if (!active) return;
      setDetails(data);
      document.title = `${data.title} · MoodMovieBot`;
      setActiveChatMovie({
        tmdbId: data.tmdbId,
        type: data.type,
        title: data.title,
        year: data.year,
        rating: data.rating,
        poster: data.poster || "",
        genres: data.genres || [],
        plot: data.plot || ""
      });
      recordWatchSignal({
        tmdbId: data.tmdbId,
        type: data.type,
        title: data.title,
        genres: data.genres || [],
        moods: data.moods || [],
        secondsDelta: 5,
        incrementView: true,
        eventType: "detail"
      });
    });
    return () => { active = false; };
  }, [type, tmdbId]);

  useEffect(() => {
    if (!isTv || !details) return;
    let active = true;
    setLoadingEpisodes(true);
    getSeasonEpisodes(tmdbId, selectedSeason, details.seasons || []).then((eps) => {
      if (!active) return;
      setEpisodes(eps);
      setLoadingEpisodes(false);
    });
    return () => { active = false; };
  }, [isTv, tmdbId, selectedSeason, details]);

  const relatedMatches = useMemo(() => {
    if (!details) return [];
    const matches = getSimilarTitles(details, { limit: 8 });
    if (matches.length) {
      return matches.map((m) => ({
        item: m.item,
        reason: explainSimilarity(details, m),
        sharedMoods: m.sharedMoods || [],
        sharedGenres: m.sharedGenres || []
      }));
    }
    const catalog = getStreamableCatalog();
    return catalog
      .filter((m) => !(m.type === details.type && String(m.tmdbId) === String(details.tmdbId)))
      .map((item) => {
        const sharedGenres = (item.genres || []).filter((g) => details.genres?.includes(g));
        const sharedMoods = (item.moods || []).filter((m) => details.moods?.includes(m));
        const sharedPrefs = (item.preferences || []).filter((p) => details.preferences?.includes(p));
        return { item, sharedGenres, sharedMoods, sharedPrefs };
      })
      .filter((entry) => entry.sharedGenres.length > 0 && (entry.item.rating || 0) >= 6.5)
      .sort((a, b) => {
        return b.sharedGenres.length - a.sharedGenres.length
          || b.sharedMoods.length - a.sharedMoods.length
          || b.sharedPrefs.length - a.sharedPrefs.length
          || (b.item.rating || 0) - (a.item.rating || 0);
      })
      .slice(0, 6)
      .map(({ item, sharedGenres, sharedMoods }) => {
        const genre = sharedGenres[0] === "science fiction" ? "Sci-Fi" : sharedGenres[0];
        const mood = MOOD_WORDS[sharedMoods[0]] || sharedMoods[0];
        return {
          item,
          reason: mood
            ? `Popular ${genre} pick with a ${mood} tone.`
            : `Popular ${genre} pick with a comparable audience.`,
          sharedMoods,
          sharedGenres
        };
      });
  }, [details]);

  const handleCaseMove = (e) => {
    if (e.pointerType === "touch") return;
    const el = posterCaseRef.current;
    if (!el || tiltFrameRef.current) return;
    const clientX = e.clientX;
    const clientY = e.clientY;
    tiltFrameRef.current = requestAnimationFrame(() => {
      tiltFrameRef.current = 0;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const x = (clientX - r.left) / r.width;
      const y = (clientY - r.top) / r.height;
      el.style.setProperty("--rx", `${((0.5 - y) * 9).toFixed(2)}deg`);
      el.style.setProperty("--ry", `${(6 + (x - 0.5) * 12).toFixed(2)}deg`);
      el.style.setProperty("--gx", `${(x * 100).toFixed(1)}%`);
      el.style.setProperty("--gy", `${(y * 100).toFixed(1)}%`);
    });
  };

  const handleCaseLeave = () => {
    if (tiltFrameRef.current) {
      cancelAnimationFrame(tiltFrameRef.current);
      tiltFrameRef.current = 0;
    }
    const el = posterCaseRef.current;
    if (!el) return;
    el.style.removeProperty("--rx");
    el.style.removeProperty("--ry");
    el.style.removeProperty("--gx");
    el.style.removeProperty("--gy");
  };

  if (!details) {
    return html`
      <section class="wrap detail-shell">
        <div class="detail-loading">Loading title details…</div>
      </section>
    `;
  }

  const seasonsList = details.seasons?.length
    ? details.seasons
    : [{ season: 1, name: "Season 1", episodeCount: episodes.length || 10 }];

  const serverSuffix = selectedServer !== "auto" ? `?server=${encodeURIComponent(selectedServer)}` : "";
  const primaryWatchUrl = isTv
    ? `/watch/tv/${encodeURIComponent(tmdbId)}/${selectedSeason}/1${serverSuffix}`
    : `/watch/movie/${encodeURIComponent(tmdbId)}${serverSuffix}`;

  return html`
    <section class="detail-shell">
      <div class="detail-hero">
        ${details.still ? html`
          <div class="detail-backdrop" aria-hidden="true">
            <img src=${details.still} alt="" loading="lazy" referrerPolicy="no-referrer" />
          </div>
        ` : null}

        <div class="wrap detail-hero-inner">
          <a class="back-link" href="/" onClick=${(e) => { e.preventDefault(); navigate("/"); }}>
            <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron-left"></use></svg>
            <span>Discover</span>
          </a>

          <div class="detail-grid">
            <div
              class="detail-poster-wrap is-3d-case"
              ref=${posterCaseRef}
              onPointerMove=${handleCaseMove}
              onPointerLeave=${handleCaseLeave}
            >
              <img
                class="detail-poster"
                src=${details.poster || fallbackPosterDataUri(details.title, details.type)}
                alt=${`${details.title} poster`}
                width="500"
                height="750"
                referrerPolicy="no-referrer"
                onError=${(e) => {
                  if (e.currentTarget.dataset.fallbackApplied) return;
                  e.currentTarget.dataset.fallbackApplied = "1";
                  e.currentTarget.src = fallbackPosterDataUri(details.title, details.type);
                }}
              />
              <span class="media-card-glare" aria-hidden="true"></span>
            </div>

            <div class="detail-copy">
              <div class="detail-kicker">
                <span>${isTv ? "TV Series" : "Movie"}</span>
                ${details.certificate ? html`<span>· ${details.certificate}</span>` : null}
              </div>

              <h1 class="detail-title">${details.title}</h1>

              <div class="detail-meta">
                ${details.year ? html`<span>${details.year}</span>` : null}
                ${details.runtime ? html`<span>· ${details.runtime}</span>` : null}
                ${Number.isFinite(details.rating) ? html`
                  <span class="tile-rating">
                    · <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-star"></use></svg>
                    <strong>${details.rating.toFixed(1)}</strong>/10
                  </span>
                ` : null}
              </div>

              <div class="genre-badges">
                ${(details.genres || []).map((g) => html`<span key=${g} class="genre-badge">${g === "Science Fiction" ? "Sci-Fi" : g}</span>`)}
              </div>

              <p class="detail-overview">${details.plot}</p>

              <div class="detail-actions">
                <a
                  class="action action-primary"
                  href=${primaryWatchUrl}
                  onClick=${(e) => { e.preventDefault(); navigate(primaryWatchUrl); }}
                >
                  <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-play"></use></svg>
                  <span>${isTv ? `Watch S${selectedSeason} E1` : "Watch movie"}</span>
                </a>

                <select
                  aria-label="Choose streaming server"
                  class="text-input detail-server-select"
                  value=${selectedServer}
                  onChange=${(e) => setSelectedServer(e.currentTarget.value)}
                >
                  <option value="auto">Server: Auto-pick cleanest</option>
                  ${ORDERED_PROVIDERS.map((p) => html`
                    <option key=${p.id} value=${p.id}>
                      ${p.name} (${p.quality})
                    </option>
                  `)}
                </select>

                ${details.trailer ? html`
                  <a
                    class="action"
                    href=${`https://www.youtube.com/watch?v=${encodeURIComponent(details.trailer)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <span>Trailer</span>
                    <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-external"></use></svg>
                  </a>
                ` : null}

                <button
                  type="button"
                  class="action"
                  onClick=${() => openCinemaChat({
                    tmdbId: details.tmdbId,
                    type: details.type,
                    title: details.title,
                    year: details.year,
                    rating: details.rating,
                    poster: details.poster || "",
                    genres: details.genres || [],
                    plot: details.plot || ""
                  })}
                >
                  <span>Discuss plot & ending</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      ${isTv ? html`
        <section class="wrap detail-seasons" aria-labelledby="seasons-heading">
          <div class="section-bar">
            <h2 class="section-title" id="seasons-heading">Seasons & episodes</h2>
            <div class="segmented-bar" role="tablist" aria-label="Seasons">
              ${seasonsList.map((s) => html`
                <button
                  key=${s.season}
                  type="button"
                  role="tab"
                  aria-selected=${String(Number(s.season) === selectedSeason)}
                  class=${"seg-btn" + (Number(s.season) === selectedSeason ? " is-active" : "")}
                  onClick=${() => setSelectedSeason(Number(s.season))}
                >
                  ${s.name || `Season ${s.season}`}
                </button>
              `)}
            </div>
          </div>

          ${loadingEpisodes ? html`
            <p class="detail-loading">Loading Season ${selectedSeason} episodes…</p>
          ` : html`
            <div class="detail-episode-list">
              ${episodes.map((ep) => {
                const epWatchUrl = `/watch/tv/${encodeURIComponent(tmdbId)}/${selectedSeason}/${ep.episode}${serverSuffix}`;
                return html`
                  <a
                    key=${ep.episode}
                    class="detail-episode-row"
                    href=${epWatchUrl}
                    onClick=${(e) => { e.preventDefault(); navigate(epWatchUrl); }}
                  >
                    <span class="ep-num">E${String(ep.episode).padStart(2, "0")}</span>
                    <span class="ep-card-body">
                      <strong>${ep.name}</strong>
                      ${ep.overview ? html`<small>${ep.overview}</small>` : null}
                    </span>
                    <span class="ep-row-action">
                      ${ep.runtime ? html`<small class="ep-runtime">${ep.runtime}</small>` : null}
                      <span>Play</span>
                    </span>
                  </a>
                `;
              })}
            </div>
          `}
        </section>
      ` : null}

      ${relatedMatches.length ? html`
        <section class="wrap detail-related" aria-labelledby="detail-related-title">
          <div class="section-bar">
            <div>
              <h2 class="section-title" id="detail-related-title">Similar vibe & recommendations</h2>
              <p class="server-panel-note">Matched by mood, genres, story concepts, and plot themes.</p>
            </div>
          </div>
          <div class="detail-rec-grid">
            ${relatedMatches.map(({ item, reason, sharedMoods, sharedGenres }) => {
              const targetPath = `/${item.type === "tv" ? "tv" : "movie"}/${item.tmdbId}`;
              const vibeLabel = sharedMoods.length
                ? `${MOOD_WORDS[sharedMoods[0]] || sharedMoods[0]} vibe`
                : "";
              const genreTag = sharedGenres?.[0]
                ? (sharedGenres[0] === "science fiction" ? "Sci-Fi" : sharedGenres[0])
                : "";
              return html`
                <article key=${`${item.type}:${item.tmdbId}`} class="detail-rec-card">
                  <a
                    class="detail-rec-link"
                    href=${targetPath}
                    onClick=${(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                      e.preventDefault();
                      navigate(targetPath);
                    }}
                    aria-label=${`${item.title}${item.year ? `, ${item.year}` : ""} — ${reason}`}
                  >
                    <span class="detail-rec-poster">
                      <img
                        src=${item.poster || fallbackPosterDataUri(item.title, item.type)}
                        alt=${`${item.title} poster`}
                        width="500"
                        height="750"
                        loading="lazy"
                        decoding="async"
                        onError=${(e) => { e.currentTarget.src = fallbackPosterDataUri(item.title, item.type); }}
                      />
                      <span class="media-hover-cue" aria-hidden="true">
                        <svg class="od-icon" viewBox="0 0 24 24"><use href="#i-play"></use></svg>
                      </span>
                    </span>
                    <span class="detail-rec-body">
                      <span class="detail-rec-top">
                        <strong class="detail-rec-title od-truncate">${item.title}</strong>
                        ${Number.isFinite(item.rating) ? html`
                          <span class="tile-rating" title="User rating">
                            <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-star"></use></svg>
                            ${item.rating.toFixed(1)}
                          </span>
                        ` : null}
                      </span>
                      <span class="detail-rec-meta">
                        <span>${item.year ? `${item.year} · ` : ""}${item.type === "tv" ? "Series" : "Movie"}</span>
                        ${vibeLabel ? html`<span class="detail-vibe-tag">${vibeLabel}</span>` : null}
                        ${genreTag ? html`<span class="detail-genre-tag">${genreTag}</span>` : null}
                      </span>
                      ${reason ? html`<p class="detail-rec-reason">${reason}</p>` : null}
                    </span>
                  </a>
                </article>
              `;
            })}
          </div>
        </section>
      ` : null}
    </section>
  `;
}
