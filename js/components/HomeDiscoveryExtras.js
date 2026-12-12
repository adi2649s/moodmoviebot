import { html, useState, useEffect } from "../ui.js";
import { navigate } from "../router.js";
import { getTrendingTitles, getPopularTitles, getLocalCatalog } from "../tmdb.js";
import { getContinueWatching, removeContinueWatching } from "../storage.js";
import { getProvider } from "../providers.js";
import { PosterCard } from "./PosterCard.js";

export function HomeDiscoveryExtras() {
  const [continueList, setContinueList] = useState(() => getContinueWatching());
  const [trending, setTrending] = useState([]);
  const [popular, setPopular] = useState([]);
  const [popularType, setPopularType] = useState("all");
  const totalCount = getLocalCatalog().length;

  useEffect(() => {
    setContinueList(getContinueWatching());
    getTrendingTitles().then(setTrending);
  }, []);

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
            <span class="server-panel-note">Saved locally per title</span>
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
