import { html, useState, useEffect, useMemo, useRef, useCallback } from "../ui.js";
import { navigate } from "../router.js";
import {
  ORDERED_PROVIDERS,
  getProvider,
  getNextProviderId
} from "../providers.js";
import { buildEmbedUrl } from "../embedBuilder.js";
import { probeAllProviders } from "../providerProbe.js";
import {
  getTitleDetails,
  getSeasonEpisodes
} from "../tmdb.js";
import {
  resolveInitialProvider,
  setTitleProvider,
  recordContinueWatching,
  recordWatchSignal
} from "../storage.js";
import { openCinemaChat, setActiveChatMovie } from "../chatBus.js";

function pickNextWorkingProviderId(activeId, triedSet, probeResults = {}) {
  const order = ORDERED_PROVIDERS.map((p) => p.id);
  const startIdx = Math.max(0, order.indexOf(activeId));

  // Pass 1: untried reachable sandbox-compatible servers; Pass 2: any untried reachable server.
  for (let pass = 0; pass < 2; pass += 1) {
    for (let offset = 1; offset <= order.length; offset += 1) {
      const candidate = order[(startIdx + offset) % order.length];
      if (candidate === activeId || triedSet.has(candidate)) continue;
      const p = getProvider(candidate);
      const probe = probeResults[candidate];
      if (probe && (!probe.ok || probe.sandboxBlocked)) continue;
      if (pass === 0 && !p?.sandboxCompatible) continue;
      return candidate;
    }
  }
  return null;
}

export function WatchPlayer({ type, tmdbId, season = 1, episode = 1, serverParam = "" }) {
  const isTv = type === "tv";
  const currentSeason = isTv ? Math.max(1, Number(season) || 1) : null;
  const currentEpisode = isTv ? Math.max(1, Number(episode) || 1) : null;

  const [details, setDetails] = useState(null);
  const [episodes, setEpisodes] = useState([]);
  const [selectedServerId, setSelectedServerId] = useState(() =>
    resolveInitialProvider(serverParam, type, tmdbId, true)
  );
  const [userPinnedServer, setUserPinnedServer] = useState(() => Boolean(serverParam));
  const [reloadNonce, setReloadNonce] = useState(0);
  const [frameStatus, setFrameStatus] = useState("loading");
  const [failedServers, setFailedServers] = useState(() => new Set());
  const [autoNotice, setAutoNotice] = useState("");
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [theaterMode, setTheaterMode] = useState(false);

  const [probeState, setProbeState] = useState("checking");
  const [probeResults, setProbeResults] = useState({});
  const [probeSummary, setProbeSummary] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);

  const iframeRef = useRef(null);
  const dropdownRef = useRef(null);
  const manualSelectionRef = useRef(false);
  const failedServersRef = useRef(failedServers);
  const probeResultsRef = useRef(probeResults);
  const probeSummaryRef = useRef(probeSummary);
  failedServersRef.current = failedServers;
  probeResultsRef.current = probeResults;
  probeSummaryRef.current = probeSummary;

  const activeProvider = useMemo(
    () => getProvider(selectedServerId) || ORDERED_PROVIDERS[0],
    [selectedServerId]
  );

  const readyToMountIframe = Boolean(manualSelectionRef.current || probeState === "done");

  useEffect(() => {
    document.body.classList.toggle("is-theater", theaterMode);
    return () => document.body.classList.remove("is-theater");
  }, [theaterMode]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setMenuOpen(false);
      }
    };
    const onEsc = (e) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onEsc);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onEsc);
    };
  }, [menuOpen]);

  const syncDeepLink = useCallback((serverId, nextSeason = currentSeason, nextEpisode = currentEpisode, replace = true) => {
    const base = isTv
      ? `/watch/tv/${encodeURIComponent(tmdbId)}/${nextSeason}/${nextEpisode}`
      : `/watch/movie/${encodeURIComponent(tmdbId)}`;
    navigate(`${base}?server=${encodeURIComponent(serverId)}`, { replace, scroll: false });
  }, [isTv, tmdbId, currentSeason, currentEpisode]);

  useEffect(() => {
    if (!readyToMountIframe) return;
    if (!serverParam || serverParam !== activeProvider.id) {
      syncDeepLink(activeProvider.id, currentSeason, currentEpisode, true);
    }
  }, [readyToMountIframe, activeProvider.id, serverParam, currentSeason, currentEpisode, syncDeepLink]);

  useEffect(() => {
    let active = true;
    setDetails(null);
    getTitleDetails(type, tmdbId).then((data) => {
      if (!active) return;
      setDetails(data);
      document.title = `Watch ${data.title}${isTv ? ` · S${currentSeason}E${currentEpisode}` : ""} · MoodMovieBot`;
      setActiveChatMovie({
        tmdbId: data.tmdbId,
        type,
        title: data.title,
        year: data.year,
        genres: data.genres || [],
        plot: data.plot || "",
        season: currentSeason,
        episode: currentEpisode
      });
      recordContinueWatching({
        tmdbId: data.tmdbId,
        type,
        title: data.title,
        year: data.year,
        poster: data.poster,
        rating: data.rating,
        season: currentSeason,
        episode: currentEpisode,
        serverId: activeProvider.id
      });
      recordWatchSignal({
        tmdbId: data.tmdbId,
        type,
        title: data.title,
        genres: data.genres || [],
        moods: data.moods || [],
        season: currentSeason,
        episode: currentEpisode,
        secondsDelta: 10,
        incrementView: true,
        eventType: "watch"
      });
    });
    return () => { active = false; };
  }, [type, tmdbId, isTv, currentSeason, currentEpisode]);

  useEffect(() => {
    if (!details?.tmdbId) return undefined;
    const heartbeat = window.setInterval(() => {
      if (document.hidden) return;
      recordWatchSignal({
        tmdbId: details.tmdbId,
        type,
        title: details.title,
        genres: details.genres || [],
        moods: details.moods || [],
        season: currentSeason,
        episode: currentEpisode,
        secondsDelta: 20,
        incrementView: false,
        eventType: "watch"
      });
    }, 20000);
    return () => clearInterval(heartbeat);
  }, [details, type, currentSeason, currentEpisode]);

  useEffect(() => {
    if (!isTv) {
      setEpisodes([]);
      return;
    }
    let active = true;
    getSeasonEpisodes(tmdbId, currentSeason, details?.seasons || []).then((list) => {
      if (active) setEpisodes(list);
    });
    return () => { active = false; };
  }, [isTv, tmdbId, currentSeason, details]);

  const selectProvider = useCallback((providerId, { markPreviousFailed = false, pinned = true, notice = "" } = {}) => {
    const target = getProvider(providerId);
    if (!target) return;

    if (markPreviousFailed) {
      setFailedServers((prev) => {
        const next = new Set(prev);
        next.add(activeProvider.id);
        failedServersRef.current = next;
        return next;
      });
    }

    if (pinned) manualSelectionRef.current = true;
    setAutoNotice(notice);
    setUserPinnedServer(pinned);
    setMenuOpen(false);
    setSelectedServerId(target.id);
    setTitleProvider(type, tmdbId, target.id);
    syncDeepLink(target.id, currentSeason, currentEpisode, true);

    if (details) {
      recordContinueWatching({
        tmdbId: details.tmdbId,
        type,
        title: details.title,
        year: details.year,
        poster: details.poster,
        rating: details.rating,
        season: currentSeason,
        episode: currentEpisode,
        serverId: target.id
      });
    }
  }, [activeProvider.id, type, tmdbId, currentSeason, currentEpisode, syncDeepLink, details]);

  const runAutoCheck = useCallback(async (forceSelectBest = false) => {
    setProbeState("checking");
    const report = await probeAllProviders(type, tmdbId, currentSeason || 1, currentEpisode || 1);
    setProbeResults(report.byId);
    setProbeSummary({
      bestId: report.bestId,
      onlineCount: report.onlineCount,
      checkedCount: report.checkedCount
    });
    setProbeState("done");

    if (forceSelectBest || !userPinnedServer) {
      const best = getProvider(report.bestId);
      if (best) selectProvider(best.id, { pinned: false });
    }
  }, [type, tmdbId, currentSeason, currentEpisode, userPinnedServer, selectProvider]);

  useEffect(() => {
    let active = true;
    manualSelectionRef.current = false;
    setFailedServers(new Set());
    failedServersRef.current = new Set();
    setAutoNotice("");
    setProbeState("checking");

    probeAllProviders(type, tmdbId, currentSeason || 1, currentEpisode || 1).then((report) => {
      if (!active) return;
      setProbeResults(report.byId);
      setProbeSummary({
        bestId: report.bestId,
        onlineCount: report.onlineCount,
        checkedCount: report.checkedCount
      });
      setProbeState("done");

      const currentProbe = report.byId[selectedServerId];
      const currentProvider = getProvider(selectedServerId);
      const currentBroken = Boolean(
        currentProbe && (!currentProbe.ok || currentProbe.sandboxBlocked)
      ) || Boolean(currentProvider && !currentProvider.sandboxCompatible);

      if ((!manualSelectionRef.current && (!userPinnedServer || currentBroken)) || (currentProbe && !currentProbe.ok)) {
        if (report.bestId) {
          selectProvider(report.bestId, { pinned: false });
        }
      }
    });
    return () => { active = false; };
  }, [type, tmdbId, currentSeason, currentEpisode]);

  const embedUrl = useMemo(() => {
    try {
      return buildEmbedUrl(activeProvider, type, tmdbId, currentSeason, currentEpisode);
    } catch {
      const fallback = ORDERED_PROVIDERS[0];
      return buildEmbedUrl(fallback, type, tmdbId, currentSeason, currentEpisode);
    }
  }, [activeProvider, type, tmdbId, currentSeason, currentEpisode]);

  const autoSwitchToWorkingServer = useCallback((reasonLabel) => {
    const nextTried = new Set(failedServersRef.current);
    nextTried.add(activeProvider.id);
    const candidateId = pickNextWorkingProviderId(
      activeProvider.id,
      nextTried,
      probeResultsRef.current
    );

    if (candidateId) {
      const nextProv = getProvider(candidateId);
      selectProvider(candidateId, {
        markPreviousFailed: true,
        pinned: false,
        notice: `${reasonLabel} — switching to ${nextProv?.name || candidateId}…`
      });
      return;
    }

    // All reachable servers in this pass were tried; settle on best working server without error UI.
    const emptySet = new Set();
    failedServersRef.current = emptySet;
    setFailedServers(emptySet);
    const fallbackId = probeSummaryRef.current?.bestId || getProvider("ekko")?.id || ORDERED_PROVIDERS[0].id;
    if (fallbackId !== activeProvider.id) {
      selectProvider(fallbackId, { pinned: false, notice: "" });
    } else {
      setAutoNotice("");
      setFrameStatus("ready");
    }
  }, [activeProvider.id, selectProvider]);

  useEffect(() => {
    if (!readyToMountIframe) return undefined;
    setFrameStatus("loading");
    setElapsedSeconds(0);

    const start = Date.now();
    const tick = setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - start) / 1000));
    }, 1000);

    const timeoutMs = activeProvider.startupTimeoutMs || 14000;
    const timer = setTimeout(() => {
      setFrameStatus((prev) => {
        if (prev === "loading") {
          autoSwitchToWorkingServer(`${activeProvider.name} was slow to respond`);
        }
        return prev;
      });
    }, timeoutMs);

    return () => {
      clearInterval(tick);
      clearTimeout(timer);
    };
  }, [readyToMountIframe, embedUrl, reloadNonce, activeProvider, autoSwitchToWorkingServer]);

  // Cleanup timer/state handled by unmount; avoid intrusive beforeunload prompts during normal navigation.

  const nextProviderId = useMemo(
    () => pickNextWorkingProviderId(activeProvider.id, failedServers, probeResults)
      || getNextProviderId(activeProvider.id, failedServers),
    [activeProvider.id, failedServers, probeResults]
  );

  const nextProvider = useMemo(() => getProvider(nextProviderId), [nextProviderId]);

  const bestPopupSafeProvider = useMemo(() => {
    return ORDERED_PROVIDERS.find((p) => {
      const probe = probeResults[p.id];
      return p.sandboxCompatible && (!probe || (probe.ok && !probe.sandboxBlocked));
    }) || getProvider("ekko");
  }, [probeResults]);

  const handleNextServer = useCallback(() => {
    selectProvider(nextProviderId, { markPreviousFailed: true, pinned: true, notice: "" });
  }, [nextProviderId, selectProvider]);

  const handleRetry = useCallback(() => {
    setFailedServers((prev) => {
      const next = new Set(prev);
      next.delete(activeProvider.id);
      failedServersRef.current = next;
      return next;
    });
    setAutoNotice("");
    setReloadNonce((n) => n + 1);
  }, [activeProvider.id]);

  const handleIframeLoad = useCallback(() => {
    setFrameStatus("ready");
    setAutoNotice("");
    setTitleProvider(type, tmdbId, activeProvider.id);
  }, [type, tmdbId, activeProvider.id]);

  const handleIframeError = useCallback(() => {
    autoSwitchToWorkingServer(`${activeProvider.name} unavailable`);
  }, [activeProvider.name, autoSwitchToWorkingServer]);

  const goToEpisode = useCallback((sNum, eNum) => {
    const base = `/watch/tv/${encodeURIComponent(tmdbId)}/${sNum}/${eNum}?server=${encodeURIComponent(activeProvider.id)}`;
    navigate(base, { scroll: false });
  }, [tmdbId, activeProvider.id]);

  const seasonsList = useMemo(() => {
    if (details?.seasons?.length) return details.seasons;
    return [{ season: 1, name: "Season 1", episodeCount: episodes.length || 10 }];
  }, [details, episodes.length]);

  const maxEpisodeInSeason = useMemo(() => {
    const found = seasonsList.find((s) => Number(s.season) === currentSeason);
    return found?.episodeCount || episodes.length || 10;
  }, [seasonsList, currentSeason, episodes.length]);

  useEffect(() => {
    const onKeyDown = (event) => {
      const tag = event.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "n") {
        event.preventDefault();
        handleNextServer();
      } else if (key === "r") {
        event.preventDefault();
        handleRetry();
      } else if (key === "t") {
        event.preventDefault();
        setTheaterMode((v) => !v);
      } else if (key === "escape") {
        if (theaterMode) setTheaterMode(false);
      } else if (isTv && event.key === "[" && currentEpisode > 1) {
        event.preventDefault();
        goToEpisode(currentSeason, currentEpisode - 1);
      } else if (isTv && event.key === "]" && currentEpisode < maxEpisodeInSeason) {
        event.preventDefault();
        goToEpisode(currentSeason, currentEpisode + 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleNextServer, handleRetry, theaterMode, isTv, currentSeason, currentEpisode, maxEpisodeInSeason, goToEpisode]);

  const activeEpisodeMeta = useMemo(
    () => episodes.find((ep) => Number(ep.episode) === currentEpisode) || null,
    [episodes, currentEpisode]
  );

  const activeProbe = probeResults[activeProvider.id];
  const detailPath = `/${isTv ? "tv" : "movie"}/${encodeURIComponent(tmdbId)}`;

  return html`
    <section class=${"watch-shell wrap" + (theaterMode ? " is-theater-shell" : "")} aria-label="Video player">
      <div class="watch-header">
        <div class="watch-title-row">
          ${details?.poster ? html`
            <a
              class="watch-mini-case"
              href=${detailPath}
              onClick=${(e) => { e.preventDefault(); navigate(detailPath); }}
              onPointerMove=${(e) => {
                if (e.pointerType === "touch") return;
                const r = e.currentTarget.getBoundingClientRect();
                const x = (e.clientX - r.left) / r.width;
                const y = (e.clientY - r.top) / r.height;
                e.currentTarget.style.setProperty("--rx", `${((0.5 - y) * 14).toFixed(2)}deg`);
                e.currentTarget.style.setProperty("--ry", `${((x - 0.5) * 16).toFixed(2)}deg`);
              }}
              onPointerLeave=${(e) => {
                e.currentTarget.style.removeProperty("--rx");
                e.currentTarget.style.removeProperty("--ry");
              }}
              title=${`Open ${details.title} details`}
            >
              <img src=${details.poster} alt=${`${details.title} poster`} width="500" height="750" />
            </a>
          ` : null}

          <div class="watch-title-col">
            <a class="back-link" href=${detailPath} onClick=${(e) => { e.preventDefault(); navigate(detailPath); }}>
              <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron-left"></use></svg>
              <span>${details?.title || "Title details"}</span>
            </a>
            <div class="watch-heading-line">
              <h1 class="watch-title">${details?.title || `Title #${tmdbId}`}</h1>
              <span class="watch-meta-inline">
                ${isTv
                  ? `S${currentSeason} · E${currentEpisode}${activeEpisodeMeta?.name ? ` — ${activeEpisodeMeta.name}` : ""}`
                  : `${details?.year || "Movie"}${details?.runtime ? ` · ${details.runtime}` : ""}`}
              </span>
            </div>
          </div>
        </div>

        <div class="player-toolbar" style=${{ "--provider-color": activeProvider.colour }}>
          <div class="server-dropdown" ref=${dropdownRef}>
            <button
              type="button"
              class="filter-open server-dropdown-trigger"
              aria-haspopup="listbox"
              aria-expanded=${String(menuOpen)}
              onClick=${() => setMenuOpen((o) => !o)}
              style=${{ "--provider-color": activeProvider.colour }}
            >
              <span class="brand-dot" style=${{ backgroundColor: activeProvider.colour }}></span>
              <span class="dropdown-provider-name">${activeProvider.name}</span>
              <span class="dropdown-quality" style=${{ color: activeProvider.colour }}>${activeProvider.quality}</span>
              ${activeProbe?.ok ? html`<span class="dropdown-latency">${activeProbe.latencyMs}ms</span>` : null}
              <svg class="od-icon dropdown-chevron" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron-down"></use></svg>
            </button>

            ${menuOpen ? html`
              <div class="server-dropdown-menu" role="listbox" aria-label="Choose streaming server">
                <div class="dropdown-menu-header">
                  <span>
                    ${probeState === "checking"
                      ? "Checking 13 servers…"
                      : probeSummary
                        ? `${probeSummary.onlineCount}/${probeSummary.checkedCount} reachable · popups blocked`
                        : "13 servers · quality may vary"}
                  </span>
                  <button
                    type="button"
                    class="text-button"
                    onClick=${() => runAutoCheck(true)}
                  >
                    Auto-pick
                  </button>
                </div>

                <div class="dropdown-menu-list">
                  ${ORDERED_PROVIDERS.map((provider) => {
                    const isActive = provider.id === activeProvider.id;
                    const probe = probeResults[provider.id];
                    const isRecommended = probeSummary?.bestId === provider.id;
                    return html`
                      <button
                        key=${provider.id}
                        type="button"
                        role="option"
                        aria-selected=${String(isActive)}
                        class=${"dropdown-option" + (isActive ? " is-active" : "") + (probe && !probe.ok ? " is-offline" : "")}
                        style=${{ "--provider-color": provider.colour }}
                        onClick=${() => selectProvider(provider.id, { pinned: true })}
                      >
                        <span class="dropdown-opt-left">
                          <span class="brand-dot" style=${{ backgroundColor: provider.colour }}></span>
                          <span class="dropdown-opt-name">${provider.name}</span>
                          ${isRecommended ? html`<span class="best-tag">Recommended</span>` : null}
                        </span>
                        <span class="dropdown-opt-right">
                          <span class="quality-tag" style=${{ "--provider-color": provider.colour }}>${provider.quality}</span>
                          <span class=${"probe-status " + (probe ? (probe.ok ? "is-up" : "is-down") : "is-wait")}>
                            ${probeState === "checking" && !probe
                              ? "…"
                              : probe
                                ? (probe.ok ? `${probe.latencyMs}ms` : (probe.redirectedOffsite ? "Redirect" : "Down"))
                                : ""}
                          </span>
                        </span>
                      </button>
                    `;
                  })}
                </div>
              </div>
            ` : null}
          </div>

          <button
            type="button"
            class="tone-button"
            onClick=${() => runAutoCheck(true)}
            disabled=${probeState === "checking"}
            title="Check all 13 providers and pick the best working stream"
          >
            ${probeState === "checking" ? "Checking…" : "Auto-pick"}
          </button>

          <button
            type="button"
            class="tone-button"
            aria-pressed=${String(theaterMode)}
            onClick=${() => setTheaterMode((v) => !v)}
            title="Toggle Theater view (T)"
          >
            ${theaterMode ? "Exit theater" : "Theater"}
          </button>

          <button
            type="button"
            class="tone-button"
            onClick=${() => openCinemaChat({
              tmdbId: details?.tmdbId || tmdbId,
              type,
              title: details?.title || `Title #${tmdbId}`,
              year: details?.year || "",
              genres: details?.genres || [],
              plot: details?.plot || "",
              season: currentSeason,
              episode: currentEpisode,
              episodeName: activeEpisodeMeta?.name || ""
            })}
            title="Discuss plot, ending, or mood while watching"
          >
            Discuss
          </button>

          <button type="button" class="tone-button" onClick=${handleRetry} title="Reload player (R)">
            Reload
          </button>

          <button type="button" class="solid-button" onClick=${handleNextServer} title=${`Switch to ${nextProvider?.name} (N)`}>
            Next server
          </button>
        </div>
      </div>

      ${!activeProvider.sandboxCompatible ? html`
        <div class="watch-notice" role="status" style=${{ "--provider-color": activeProvider.colour }}>
          <span class="brand-dot" style=${{ backgroundColor: activeProvider.colour }}></span>
          <span class="watch-notice-text">
            <strong>${activeProvider.name}</strong> may refuse strict popup-free playback. Switch to <strong>${bestPopupSafeProvider?.name}</strong> for uninterrupted, popup-blocked streaming.
          </span>
          <button
            type="button"
            class="tone-button watch-notice-btn"
            onClick=${() => selectProvider(bestPopupSafeProvider.id, { pinned: true })}
          >
            Switch to ${bestPopupSafeProvider?.name}
          </button>
        </div>
      ` : null}

      ${activeProvider.requiresClick || activeProvider.startupNote ? html`
        <div class="watch-notice" role="status" style=${{ "--provider-color": activeProvider.colour }}>
          <span class="brand-dot" style=${{ backgroundColor: activeProvider.colour }}></span>
          <span>
            ${activeProvider.requiresClick
              ? (activeProvider.clickNote || `${activeProvider.name} requires clicking Play inside the player to start.`)
              : activeProvider.startupNote}
          </span>
        </div>
      ` : null}

      <div class="cinema-stage-wrap">
        ${details?.still ? html`
          <div class="cinema-ambilight" aria-hidden="true">
            <img src=${details.still} alt="" />
          </div>
        ` : null}

        <div class="cinema-stage" style=${{ "--provider-color": activeProvider.colour }}>
          <div class="player-frame-wrap">
            ${details?.still ? html`
              <img class="player-poster-underlay" src=${details.still} alt="" aria-hidden="true" />
            ` : null}

            ${(readyToMountIframe && embedUrl) ? html`
              <iframe
                key=${`${activeProvider.id}:${embedUrl}:${reloadNonce}`}
                ref=${iframeRef}
                class="player-iframe"
                src=${embedUrl}
                title=${`${details?.title || tmdbId} on ${activeProvider.name}`}
                allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
                allowfullscreen
                referrerpolicy="origin"
                loading="lazy"
                sandbox="allow-scripts allow-same-origin allow-forms allow-presentation"
                onLoad=${handleIframeLoad}
                onError=${handleIframeError}
              ></iframe>
            ` : null}

            ${(frameStatus === "loading" || !readyToMountIframe) ? html`
              <div class="player-overlay" aria-live="polite">
                <div class="spinner" style=${{ borderTopColor: activeProvider.colour }}></div>
                <p class="overlay-title">
                  ${probeState === "checking"
                    ? "Testing streaming platforms for working playback…"
                    : (autoNotice || `Connecting ${activeProvider.name} (${activeProvider.quality})`)}
                </p>
                <p class="overlay-sub">
                  ${activeProvider.startupNote
                    ? `${activeProvider.startupNote} (${elapsedSeconds}s)`
                    : `Popup & redirect protection active (${elapsedSeconds}s)`}
                </p>
                <div class="overlay-actions">
                  <button type="button" class="tone-button" onClick=${handleNextServer}>
                    Switch to ${nextProvider?.name}
                  </button>
                </div>
              </div>
            ` : null}
          </div>

          <div class="cinema-footer-bar">
            <div class="cinema-status-text">
              <span class="brand-dot" style=${{ backgroundColor: activeProvider.colour }}></span>
              <span>
                <strong>${activeProvider.name}</strong> · ${activeProvider.quality} · Popups & redirects blocked
                ${probeSummary ? ` · ${probeSummary.onlineCount}/${probeSummary.checkedCount} online` : ""}
              </span>
            </div>
            <div class="cinema-footer-links">
              <button type="button" class="text-button" onClick=${handleNextServer}>
                Try ${nextProvider?.name}
              </button>
            </div>
          </div>
        </div>
      </div>

      ${isTv ? html`
        <section class="watch-episodes" aria-labelledby="watch-episodes-title">
          <div class="watch-episodes-head">
            <div>
              <h2 id="watch-episodes-title">Episodes</h2>
              <p class="server-panel-note">Keeps ${activeProvider.name} active when switching episodes.</p>
            </div>
            <div class="episode-nav-controls">
              <select
                aria-label="Season"
                class="text-input season-select"
                value=${currentSeason}
                onChange=${(e) => goToEpisode(Number(e.currentTarget.value), 1)}
              >
                ${seasonsList.map((s) => html`
                  <option key=${s.season} value=${s.season}>${s.name || `Season ${s.season}`}</option>
                `)}
              </select>
              <button
                type="button"
                class="tone-button"
                disabled=${currentEpisode <= 1}
                onClick=${() => goToEpisode(currentSeason, currentEpisode - 1)}
              >
                Prev ep
              </button>
              <button
                type="button"
                class="tone-button"
                disabled=${currentEpisode >= maxEpisodeInSeason}
                onClick=${() => goToEpisode(currentSeason, currentEpisode + 1)}
              >
                Next ep
              </button>
            </div>
          </div>

          <div class="episode-grid">
            ${episodes.map((ep) => {
              const isCurrent = Number(ep.episode) === currentEpisode;
              return html`
                <button
                  key=${ep.episode}
                  type="button"
                  class=${"episode-tile" + (isCurrent ? " is-current" : "")}
                  aria-current=${isCurrent ? "true" : "false"}
                  onClick=${() => goToEpisode(currentSeason, ep.episode)}
                >
                  <span class="ep-num">E${String(ep.episode).padStart(2, "0")}</span>
                  <span class="ep-title od-truncate">${ep.name}</span>
                  ${ep.runtime ? html`<span class="ep-runtime">${ep.runtime}</span>` : null}
                </button>
              `;
            })}
          </div>
        </section>
      ` : null}

      <p class="watch-disclaimer">
        Expected quality may vary by title and provider. Shortcuts: N next server · R reload · T theater${isTv ? " · [ / ] prev & next episode" : ""}.
      </p>
    </section>
  `;
}
