import { html, useState, useEffect, useCallback, useMemo, useRef } from "../ui.js";
import { navigate } from "../router.js";
import { getTrendingTitles, getPopularTitles, findLocalByTmdb } from "../tmdb.js";
import { getContinueWatching, removeContinueWatching, getWatchSignals } from "../storage.js";
import { getProvider } from "../providers.js";
import { STREAMING_PLATFORMS, getTitlesForPlatform } from "../catalogPlatforms.js";
import { getPersonalizedRecommendations } from "../similarity.js";
import { PosterCard } from "./PosterCard.js";
import { TrendingRankCard } from "./TrendingRankCard.js";

function readStoredFavorites() {
  try {
    const raw = localStorage.getItem("moodmovie.favorites");
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function HomeDiscoveryExtras() {
  const [continueList, setContinueList] = useState(() => getContinueWatching());
  const [aiRecs, setAiRecs] = useState({ ready: false, tasteSummary: "", items: [] });
  const recRequest = useRef(0);
  const [activePlatformId, setActivePlatformId] = useState(STREAMING_PLATFORMS[0].id);
  const [trending, setTrending] = useState([]);
  const [popular, setPopular] = useState([]);
  const [popularType, setPopularType] = useState("all");

  const activePlatform = useMemo(
    () => STREAMING_PLATFORMS.find((p) => p.id === activePlatformId) || STREAMING_PLATFORMS[0],
    [activePlatformId]
  );
  const platformTitles = useMemo(
    () => getTitlesForPlatform(activePlatformId),
    [activePlatformId]
  );
  const trendingMovies = useMemo(
    () => trending.filter((item) => item.type === "movie").slice(0, 10),
    [trending]
  );
  const trendingShows = useMemo(
    () => trending.filter((item) => item.type === "tv").slice(0, 10),
    [trending]
  );

  const refreshRecommendations = useCallback(async () => {
    const requestId = ++recRequest.current;
    const watched = getWatchSignals();
    const cw = getContinueWatching();
    const favorites = readStoredFavorites();

    // Merge continueWatching entries in case older watches predate watchSignals
    const merged = [...watched];
    const seen = new Set(merged.map((w) => `${w.type}:${w.tmdbId}`));
    for (const item of cw) {
      const k = `${item.type}:${item.tmdbId}`;
      if (!seen.has(k)) {
        seen.add(k);
        merged.push({ ...item, watchSeconds: 30, eventType: "watch" });
      }
    }

    if (!merged.length && !favorites.length) {
      if (requestId === recRequest.current) {
        setAiRecs({ ready: false, tasteSummary: "", items: [] });
      }
      return;
    }

    const localRec = getPersonalizedRecommendations({ watched: merged, favorites, limit: 18 });
    if (localRec.ready && requestId === recRequest.current) setAiRecs(localRec);

    try {
      const csrf = window.__APP_CONFIG__?.csrfToken || "";
      const resp = await fetch("/api/recommendations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrf
        },
        body: JSON.stringify({
          watched: merged.slice(0, 30),
          favorites: favorites.slice(0, 30),
          limit: 18
        })
      });
      if (!resp.ok || requestId !== recRequest.current) return;
      const data = await resp.json();
      if (requestId === recRequest.current && data?.ready && Array.isArray(data.items) && data.items.length) {
        const hydrated = data.items
          .map((rec) => {
            const full = findLocalByTmdb(rec.type, rec.tmdbId);
            return full ? { ...full, reason: rec.reason, matchPct: rec.matchPct } : null;
          })
          .filter(Boolean);
        if (hydrated.length) {
          setAiRecs({
            ready: true,
            tasteSummary: data.tasteSummary || localRec.tasteSummary,
            items: hydrated
          });
        }
      }
    } catch {
      // Keep local ML recommendations seamlessly when network is busy
    }
  }, []);

  useEffect(() => {
    setContinueList(getContinueWatching());
    getTrendingTitles().then(setTrending);
    refreshRecommendations();

    const onWatchUpdated = () => {
      setContinueList(getContinueWatching());
      refreshRecommendations();
    };
    window.addEventListener("moodmovie:watch-updated", onWatchUpdated);
    window.addEventListener("storage", onWatchUpdated);
    return () => {
      window.removeEventListener("moodmovie:watch-updated", onWatchUpdated);
      window.removeEventListener("storage", onWatchUpdated);
    };
  }, [refreshRecommendations]);

  useEffect(() => {
    getPopularTitles(popularType).then(setPopular);
  }, [popularType]);

  const handleRemoveContinue = (item, e) => {
    e.preventDefault();
    e.stopPropagation();
    setContinueList(removeContinueWatching(item.type, item.tmdbId));
  };

  return html`
    <div class="discovery-extras">
      ${continueList.length ? html`
        <section class="wrap discovery-band" aria-labelledby="continue-title">
          <div class="section-bar">
            <h2 class="section-title" id="continue-title">Continue watching</h2>
          </div>
          <div class="catalog-rail">
            ${continueList.map((item) => {
              const p = getProvider(item.serverId);
              const sub = item.type === "tv"
                ? `S${item.season || 1} E${item.episode || 1}${p ? ` · ${p.name}` : ""}`
                : (p ? p.name : "Resume");
              return html`
                <div key=${`${item.type}:${item.tmdbId}`} class="continue-item">
                  <${PosterCard} item=${item} sublabel=${sub} compact=${true} />
                  <button
                    type="button"
                    class="continue-remove"
                    aria-label=${`Remove ${item.title} from Continue Watching`}
                    onClick=${(e) => handleRemoveContinue(item, e)}
                    title="Remove"
                  >
                    <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-x"></use></svg>
                  </button>
                </div>
              `;
            })}
          </div>
        </section>
      ` : null}

      ${aiRecs.ready && aiRecs.items.length ? html`
        <section class="wrap discovery-band" aria-labelledby="ai-recommended-title">
          <div class="section-bar">
            <div>
              <h2 class="section-title" id="ai-recommended-title">Picked for you</h2>
              ${aiRecs.tasteSummary ? html`<p class="server-panel-note">${aiRecs.tasteSummary}</p>` : null}
            </div>
          </div>
          <div class="catalog-rail">
            ${aiRecs.items.map((item) => html`
              <${PosterCard}
                key=${`ai:${item.type}:${item.tmdbId}`}
                item=${item}
                sublabel=${item.reason || ""}
              />
            `)}
          </div>
        </section>
      ` : null}

      <section class="wrap discovery-band" aria-labelledby="provider-browse-title">
        <div class="section-bar provider-bar-head">
          <div>
            <h2 class="section-title" id="provider-browse-title">Browse by Provider</h2>
            <p class="server-panel-note">${activePlatform.name} · ${platformTitles.length} featured titles</p>
          </div>
        </div>
        <div class="provider-pills" role="tablist" aria-label="Streaming platforms">
          ${STREAMING_PLATFORMS.map((p) => html`
            <button
              key=${p.id}
              type="button"
              role="tab"
              aria-selected=${String(activePlatformId === p.id)}
              class=${"provider-pill" + (activePlatformId === p.id ? " is-active" : "")}
              style=${`--prov-color: ${p.color}`}
              onClick=${() => setActivePlatformId(p.id)}
            >
              <span class="provider-pill-dot" aria-hidden="true"></span>
              <span>${p.name}</span>
            </button>
          `)}
        </div>
        <div class="catalog-rail" key=${activePlatformId}>
          ${platformTitles.map((item) => html`
            <${PosterCard}
              key=${`prov:${activePlatformId}:${item.type}:${item.tmdbId}`}
              item=${item}
            />
          `)}
        </div>
      </section>

      ${trendingMovies.length ? html`
        <section class="wrap discovery-band trending-showcase-band" aria-labelledby="trending-movies-title">
          <div class="section-bar">
            <div>
              <span class="trending-band-eyebrow">Top 10 · Movies</span>
              <h2 class="section-title" id="trending-movies-title">Top Trending Movies</h2>
            </div>
            <a class="text-button" href="/search?type=movie" onClick=${(e) => { e.preventDefault(); navigate("/search?type=movie"); }}>
              Browse all movies
            </a>
          </div>
          <div class="trending-rank-rail" role="list" aria-label="Top 10 Trending Movies">
            ${trendingMovies.map((item, idx) => html`
              <${TrendingRankCard} key=${`tr-m:${item.tmdbId}`} item=${item} rank=${idx + 1} />
            `)}
          </div>
        </section>
      ` : null}

      ${trendingShows.length ? html`
        <section class="wrap discovery-band trending-showcase-band" aria-labelledby="trending-shows-title">
          <div class="section-bar">
            <div>
              <span class="trending-band-eyebrow">Top 10 · Shows</span>
              <h2 class="section-title" id="trending-shows-title">Top Trending Shows</h2>
            </div>
            <a class="text-button" href="/search?type=tv" onClick=${(e) => { e.preventDefault(); navigate("/search?type=tv"); }}>
              Browse all shows
            </a>
          </div>
          <div class="trending-rank-rail" role="list" aria-label="Top 10 Trending Shows">
            ${trendingShows.map((item, idx) => html`
              <${TrendingRankCard} key=${`tr-tv:${item.tmdbId}`} item=${item} rank=${idx + 1} />
            `)}
          </div>
        </section>
      ` : null}

      ${popular.length ? html`
        <section class="wrap discovery-band" aria-labelledby="popular-title">
          <div class="section-bar">
            <h2 class="section-title" id="popular-title">Popular movies & shows</h2>
            <div class="segmented-bar" role="group" aria-label="Filter popular titles">
              ${["all", "movie", "tv"].map((t) => html`
                <button
                  key=${t}
                  type="button"
                  class=${"seg-btn" + (popularType === t ? " is-active" : "")}
                  onClick=${() => setPopularType(t)}
                >
                  ${t === "all" ? "All" : t === "movie" ? "Movies" : "TV Shows"}
                </button>
              `)}
            </div>
          </div>
          <div class="catalog-grid">
            ${popular.slice(0, 30).map((item) => html`<${PosterCard} key=${`pop:${item.type}:${item.tmdbId}`} item=${item} />`)}
          </div>
        </section>
      ` : null}
    </div>
  `;
}
