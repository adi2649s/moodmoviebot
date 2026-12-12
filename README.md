# MoodMovieBot — Mood Discovery & Multi-Provider TMDB Player

A responsive cinema discovery and streaming embed app powered by **Preact + HTM** (zero-build ES modules) and TMDB IDs. It pairs MoodMovieBot's 3D poster reel and mood-based recommendation engine with dedicated movie/TV detail pages, a season & episode browser, search, continue-watching tracking, and a 13-provider embed player with automatic failover.

## Features

- **339-Title Expanded Catalog + Optional Live TMDB API**: Ships with 339 curated movies and TV shows (including Hollywood, global, and Indian cinema & web series with verified TMDB IDs, real poster/backdrop artwork, and TV seasons/episodes) out of the box, plus optional live TMDB v3/v4 integration.
- **13-Provider Embed Roster (`js/providers.js`)**: All providers use TMDB IDs exclusively, separated cleanly from TMDB metadata.
- **Exact Embed URL Builder (`js/embedBuilder.js`)**: `buildEmbedUrl(provider, type, tmdbId, season, episode)` preserves exact query parameter casing (`autoPlay` vs `autoplay`), non-standard paths (`2embed`'s `&s=`), hyphenated TV paths (`bard`), and hash-fragment URLs (`vidrift`).
- **Single-Iframe Watch Player (`js/components/WatchPlayer.js`)**:
  - Mounts **only the active provider iframe** at any time (`loading="lazy"`, `allow="autoplay; fullscreen; picture-in-picture; encrypted-media"`, `allowfullscreen`, `referrerpolicy="origin"`, and always-on `sandbox="allow-scripts allow-same-origin allow-forms allow-presentation"` popup/redirect protection).
  - Compact **Server Dropdown** showing all 13 servers with name, expected quality badge, brand accent colour, and live latency/health status from `/api/providers/probe`.
  - Configurable failover priority order in `PROVIDER_PRIORITY_ORDER` and automatic best-server selection via [providerProbe.js](js/providerProbe.js).
  - Loading indicator, provider-aware startup timeout prompt (32s for Naafiri's 23–28s warm-up), error recovery overlay, **Reload**, **Next server**, **Theater** mode (`T`), and extra-click warnings for `2Embed` and `MultiEmbed`.
  - Remembers both the last successful provider per title and the viewer's overall preferred provider in `localStorage`.
  - Preserves `?server=<id>` in shareable deep links (`/watch/movie/{tmdb_id}?server=ekko`, `/watch/tv/{tmdb_id}/{season}/{episode}?server=naafiri`).
- **Responsive Design (`player.css`, `styles.css`, `winter.css`)**: Adapted for mobile, tablet, desktop, and large TV screens, plus keyboard shortcuts (`N` next server, `R` reload, `T` theater, `[` / `]` prev/next episode, `/` focus search).

## Provider Roster & URL Quirks

| Priority | Provider | Quality | Accent | URL / Quirk Notes |
| --- | --- | --- | --- | --- |
| 1 | **Vidy** | `1080p` | `#10b981` | Lowercase `autoplay=true` |
| 2 | **Vidora** | `1080p` | `#f59e0b` | Path-only TMDB URL |
| 3 | **Naafiri** | `1080p` | `#06b6d4` | CamelCase `autoPlay=true`; 23–28s startup warm-up |
| 4 | **Ekko** | `720–1080p` | `#22c55e` | TV uses `?s={season}&e={episode}&autoPlay=true` |
| 5 | **Ryze** | `1080p on some titles` | `#f97316` | `player=jw`, `autoplay=true`, TV adds `nextbutton=true` |
| 6 | **Rakan** | `720p` | `#e5484d` | CamelCase `autoPlay=true&lang=en` |
| 7 | **Xayah** | `720–802p` | `#8b5cf6` | Query `tmdb={tmdb_id}&autoplay=1` |
| 8 | **VidNest** | `536p movie / 720p TV` | `#14b8a6` | Path-based TMDB embed |
| 9 | **AnyEmbed** | `536p movie / 720p TV` | `#a855f7` | TV uses `?s={season}&e={episode}` |
| 10 | **Bard** | `480–720p` | `#d4a72c` | TV joins ID/season/episode with hyphens (`{id}-{s}-{e}`) |
| 11 | **Vidrift** | `480p movie / 720p TV` | `#dc2626` | Hash-fragment router (`#type=...`), never normalized to query string |
| 12 | **2Embed** | `Click Play required` | `#0ea5e9` | TV uses `/embedtv/{tmdb_id}&s={season}&e={episode}` (no `?`); requires clicking Play |
| 13 | **MultiEmbed** | `Click Play required` | `#64748b` | Uses `video_id={tmdb_id}&tmdb=1`; requires clicking Play & choosing server |

> **Note:** Quality badges indicate expected resolution, not guaranteed quality; actual playback and availability depend on the selected provider.

## Project Structure

- `index.html` — App shell, Discovery UI, modals, and SPA mount points
- `catalog.js` — Built-in 1,059-title curated movie & TV catalog (with TMDB IDs and TV seasons)
- `js/providers.js` — Single configuration file for all 13 providers and `PROVIDER_PRIORITY_ORDER`
- `js/embedBuilder.js` — Reusable `buildEmbedUrl(provider, type, tmdbId, season, episode)`
- `js/tmdb.js` — Built-in keyless catalog adapter (trending, popular, search, title details, and season/episode lists)
- `js/storage.js` — Provider preferences, per-title memory, continue-watching persistence
- `js/router.js` — History API & hash fallback SPA router
- `js/components/` — Preact components (`WatchPlayer.js`, `DetailView.js`, `SearchView.js`, `HomeDiscoveryExtras.js`, `PosterCard.js`)
- `player.css`, `styles.css`, `winter.css` — Responsive stylesheets
- `server.py` — Local Python dev/preview server with SPA routing and live `/api/providers/probe` server checker

## Setup & Running Locally

No Node.js build step or TMDB API key is required. Python 3 is enough:

```bash
python3 server.py
```

Open `http://127.0.0.1:5500/`.

## Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `PORT` | Optional | Port for `server.py` (defaults to `5500`). |

## Deployment

- **Vercel**: Included `vercel.json` rewrites `/watch/*`, `/movie/*`, `/tv/*`, and `/search` to `/index.html`.
- **Netlify / Cloudflare Pages**: Configure a `_redirects` rule (`/* /index.html 200`) so deep links resolve to `index.html`.
- **Static File Hosts (without rewrite rules)**: Hash routes (e.g. `/#/watch/movie/693134?server=vidy`) work automatically.
