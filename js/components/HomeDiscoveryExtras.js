import { html, useState, useEffect, useCallback } from "../ui.js";
import { navigate } from "../router.js";
import { getTrendingTitles, getPopularTitles, getLocalCatalog, findLocalByTmdb } from "../tmdb.js";
import { getContinueWatching, removeContinueWatching, getWatchSignals } from "../storage.js";
import { getProvider } from "../providers.js";
import { getPersonalizedRecommendations } from "../similarity.js";
import { PosterCard } from "./PosterCard.js";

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
  const [trending, setTrending] = useState([]);
  const [popular, setPopular] = useState([]);
  const [popularType, setPopularType] = useState("all");
  const totalCount = getLocalCatalog().length;

  const refreshRecommendations = useCallback(async () => {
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
      setAiRecs({ ready: false, tasteSummary: "", items: [] });
      return;
    }

    const localRec = getPersonalizedRecommendations({ watched: merged, favorites, limit: 18 });
    if (localRec.ready) setAiRecs(localRec);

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
      if (!resp.ok) return;
      const data = await resp.json();
      if (data?.ready && Array.isArray(data.items) && data.items.length) {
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

      ${trending.length ? html`
        <section class="wrap discovery-band" aria-labelledby="trending-title">
          <div class="section-bar">
            <h2 class="section-title" id="trending-title">Trending now</h2>
            <a class="text-button" href="/search" onClick=${(e) => { e.preventDefault(); navigate("/search"); }}>
              Browse all ${totalCount} titles
            </a>
          </div>
          <div class="catalog-grid">
            ${trending.slice(0, 18).map((item) => html`<${PosterCard} key=${`tr:${item.type}:${item.tmdbId}`} item=${item} />`)}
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
