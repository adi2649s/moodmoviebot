import { html, useState, useEffect, useMemo } from "../ui.js";
import { navigate } from "../router.js";
import { searchTitles, getStreamableCatalog } from "../tmdb.js";
import { isAnimeTitle } from "../catalogPlatforms.js";
import { PosterCard } from "./PosterCard.js";

const GENRE_FILTERS = ["All", "Anime", "Action", "Adventure", "Animation", "Comedy", "Crime", "Documentary", "Drama", "Family", "Fantasy", "History", "Horror", "Music", "Mystery", "Romance", "Science Fiction", "Thriller", "War"];

export function SearchView({ initialQuery = "", initialType = "all", initialGenre = "All" }) {
  const [query, setQuery] = useState(initialQuery);
  const [typeFilter, setTypeFilter] = useState(initialType);
  const [genreFilter, setGenreFilter] = useState(GENRE_FILTERS.includes(initialGenre) ? initialGenre : "All");
  const [results, setResults] = useState([]);
  const [visibleCount, setVisibleCount] = useState(60);
  const [loading, setLoading] = useState(false);
  const [catalogTick, setCatalogTick] = useState(0);
  const totalCount = getStreamableCatalog().length;

  useEffect(() => {
    const onCatalogUpdated = () => setCatalogTick((n) => n + 1);
    window.addEventListener("moodmovie:catalog-updated", onCatalogUpdated);
    return () => window.removeEventListener("moodmovie:catalog-updated", onCatalogUpdated);
  }, []);

  useEffect(() => {
    setQuery(initialQuery);
    setTypeFilter(initialType || "all");
    setGenreFilter(GENRE_FILTERS.includes(initialGenre) ? initialGenre : "All");
  }, [initialQuery, initialType, initialGenre]);

  useEffect(() => {
    setVisibleCount(60);
  }, [query, typeFilter, genreFilter]);

  useEffect(() => {
    const params = new URLSearchParams();
    if (query.trim()) params.set("q", query.trim());
    if (typeFilter !== "all") params.set("type", typeFilter);
    if (genreFilter !== "All") params.set("genre", genreFilter);
    const nextSearch = params.toString();
    const nextUrl = `/search${nextSearch ? `?${nextSearch}` : ""}`;
    if (location.pathname !== "/search" || location.search !== (nextSearch ? `?${nextSearch}` : "")) {
      history.replaceState(null, "", nextUrl);
    }
    const headerInput = document.getElementById("header-search-input");
    if (headerInput) headerInput.value = query;
  }, [query, typeFilter, genreFilter]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    document.title = query ? `Catalog: ${query} · MoodMovieBot` : "Catalog · MoodMovieBot";
    searchTitles(query, typeFilter).then((items) => {
      if (!active) return;
      setResults(items);
      setLoading(false);
    });
    return () => { active = false; };
  }, [query, typeFilter, catalogTick]);

  const filteredResults = useMemo(() => {
    if (genreFilter === "All") return results;
    if (genreFilter === "Anime") return results.filter((item) => (Array.isArray(item.genres) && item.genres.includes("Anime")) || isAnimeTitle(item));
    return results.filter((item) => Array.isArray(item.genres) && item.genres.includes(genreFilter));
  }, [results, genreFilter]);

  const handleSubmit = (e) => {
    e.preventDefault();
    const qs = new URLSearchParams();
    if (query.trim()) qs.set("q", query.trim());
    if (typeFilter !== "all") qs.set("type", typeFilter);
    navigate(`/search${qs.toString() ? "?" + qs.toString() : ""}`, { replace: true, scroll: false });
  };

  return html`
    <section class="wrap search-page" aria-labelledby="search-page-title">
      <div class="search-page-head">
        <div>
          <a class="back-link" href="/" onClick=${(e) => { e.preventDefault(); navigate("/"); }}>
            <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron-left"></use></svg>
            <span>Discover</span>
          </a>
          <h1 class="section-title" id="search-page-title">Catalog</h1>
          <p class="server-panel-note">
            ${totalCount.toLocaleString("en-US")} curated movies and series in the catalog.
          </p>
        </div>

        <form class="search-page-form" onSubmit=${handleSubmit}>
          <div class="search-wrap">
            <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-search"></use></svg>
            <input
              type="search"
              class="text-input"
              aria-label="Search catalog titles"
              value=${query}
              placeholder="Search title or genre…"
              onInput=${(e) => setQuery(e.currentTarget.value)}
            />
          </div>
          <div class="segmented-bar" role="group" aria-label="Filter results by type">
            ${["all", "movie", "tv", "new"].map((t) => html`
              <button
                key=${t}
                type="button"
                class=${"seg-btn" + (typeFilter === t ? " is-active" : "")}
                onClick=${() => setTypeFilter(t)}
              >
                ${t === "all" ? "All" : t === "movie" ? "Movies" : t === "tv" ? "TV Shows" : "Newly Added"}
              </button>
            `)}
          </div>
        </form>
      </div>

      <div class="catalog-genre-bar" role="group" aria-label="Filter by genre">
        ${GENRE_FILTERS.map((g) => html`
          <button
            key=${g}
            type="button"
            class=${"plot-chip" + (genreFilter === g ? " is-active" : "")}
            aria-pressed=${String(genreFilter === g)}
            onClick=${() => setGenreFilter(g)}
          >
            ${g === "Science Fiction" ? "Sci-Fi" : g}
          </button>
        `)}
      </div>

      ${loading ? html`
        <p class="detail-loading">Searching titles…</p>
      ` : filteredResults.length ? html`
        <p class="search-count">
          ${filteredResults.length} ${filteredResults.length === 1 ? "title" : "titles"}
          ${filteredResults.length > visibleCount ? ` (showing ${visibleCount})` : ""}
        </p>
        <div class="catalog-grid">
          ${filteredResults.slice(0, visibleCount).map((item) => html`<${PosterCard} key=${`${item.type}:${item.tmdbId}`} item=${item} />`)}
        </div>
        ${filteredResults.length > visibleCount ? html`
          <div style=${{ marginTop: "24px", display: "flex", justifyContent: "center" }}>
            <button
              type="button"
              class="tone-button"
              onClick=${() => setVisibleCount((c) => c + 60)}
            >
              Show more (${filteredResults.length - visibleCount} remaining)
            </button>
          </div>
        ` : null}
      ` : html`
        <div class="empty-state">
          <h3>No matching titles</h3>
          <p>Try another keyword or reset the filters.</p>
          <button type="button" class="tone-button" onClick=${() => { setQuery(""); setTypeFilter("all"); setGenreFilter("All"); }}>
            Reset search
          </button>
        </div>
      `}
    </section>
  `;
}
