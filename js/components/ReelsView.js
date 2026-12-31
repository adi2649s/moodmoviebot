import { html, useEffect, useMemo, useRef, useState } from "../ui.js";
import { navigate } from "../router.js";
import { getStreamableCatalog, fallbackPosterDataUri } from "../tmdb.js";
import { isAnimeTitle } from "../catalogPlatforms.js";
import { openCinemaChat, setActiveChatMovie } from "../chatBus.js";
import { getSetting, subscribeSettings, updateSettings } from "../settings.js?v=3";

const REEL_FILTERS = [
  { id: "all", label: "For You" },
  { id: "movie", label: "Movies" },
  { id: "tv", label: "Shows" },
  { id: "favorites", label: "Saved" },
  { id: "Action", label: "Action" },
  { id: "Science Fiction", label: "Sci-Fi" },
  { id: "Thriller", label: "Thriller" },
  { id: "Anime", label: "Anime" },
  { id: "Comedy", label: "Comedy" },
  { id: "Drama", label: "Drama" },
  { id: "Romance", label: "Romance" },
];

const REEL_BATCH_SIZE = 30;

function normalizeMediaUrl(src) {
  const val = String(src || "").trim();
  if (!val) return "";
  if (val.startsWith("http://") || val.startsWith("https://") || val.startsWith("data:") || val.startsWith("/")) {
    return val;
  }
  return `/${val}`;
}

function userFavStorageKey() {
  const sub = window.__APP_AUTH__?.user?.sub;
  return `moodmovie.${sub ? `${String(sub).slice(0, 32)}.` : ""}favorites`;
}

function readFavoriteIds() {
  try {
    const raw = localStorage.getItem(userFavStorageKey()) || localStorage.getItem("moodmovie.favorites");
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}

function toggleFavoriteId(itemId) {
  const next = readFavoriteIds();
  const added = !next.has(itemId);
  if (added) next.add(itemId);
  else next.delete(itemId);
  const json = JSON.stringify([...next]);
  try {
    const scoped = userFavStorageKey();
    localStorage.setItem(scoped, json);
    if (scoped !== "moodmovie.favorites") localStorage.setItem("moodmovie.favorites", json);
    window.dispatchEvent(new StorageEvent("storage", { key: "moodmovie.favorites", newValue: json }));
  } catch {
    // ignore storage restrictions
  }
  return { added, set: next };
}

function shufflePool(items, seedOffset = 0) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(((Math.sin(i * 97.13 + seedOffset * 17.3 + 11.7) + 1) * 0.5) * (i + 1)) % (i + 1);
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

function buildReelsFeed(filterId, seed, pinnedTmdbId = "", favIds = null) {
  const all = getStreamableCatalog().filter((it) => Boolean(String(it.trailer || "").trim()));
  let filtered = all;
  if (filterId === "favorites") {
    filtered = all.filter((it) => favIds && favIds.has(it.id));
  } else if (filterId === "movie" || filterId === "tv") {
    filtered = all.filter((it) => it.type === filterId);
  } else if (filterId === "Anime") {
    filtered = all.filter((it) => (it.genres || []).includes("Anime") || isAnimeTitle(it));
  } else if (filterId !== "all") {
    filtered = all.filter((it) => (it.genres || []).includes(filterId));
  }

  // Mix top trending hits with high-rated picks and fresh discoveries so scrolling feels lively
  const featured = filtered.filter((it) => typeof it.trendingRank === "number" || it.trending || (it.rating || 0) >= 8.0);
  const rest = filtered.filter((it) => !featured.includes(it));

  const topMix = seed === 0
    ? shufflePool(featured.sort((a, b) => (a.trendingRank || 999) - (b.trendingRank || 999)).slice(0, 80), 3)
        .concat(featured.slice(80))
    : shufflePool(featured, seed + 2);
  const restMix = shufflePool(rest, seed + 7);

  // Interleave 2 featured hits then 1 discovery so it stays fresh like an algorithmic Reels feed
  const mixed = [];
  let fi = 0;
  let ri = 0;
  while (fi < topMix.length || ri < restMix.length) {
    if (fi < topMix.length) mixed.push(topMix[fi++]);
    if (fi < topMix.length) mixed.push(topMix[fi++]);
    if (ri < restMix.length) mixed.push(restMix[ri++]);
  }

  if (pinnedTmdbId) {
    const idx = mixed.findIndex((it) => String(it.tmdbId) === String(pinnedTmdbId));
    if (idx > 0) {
      const [found] = mixed.splice(idx, 1);
      mixed.unshift(found);
    }
  }
  return mixed;
}

function handlePosterError(e, item) {
  const img = e.currentTarget;
  const step = img.dataset.fbStep || "";
  if (step !== "still" && item?.still) {
    const stillUrl = normalizeMediaUrl(item.still);
    if (stillUrl && img.src !== stillUrl) {
      img.dataset.fbStep = "still";
      img.src = stillUrl;
      return;
    }
  }
  if (step !== "svg") {
    img.dataset.fbStep = "svg";
    img.src = fallbackPosterDataUri(item?.title || "Title", item?.type || "movie");
  }
}

function postYtCommand(iframe, func, args = []) {
  if (!iframe?.contentWindow) return;
  try {
    iframe.contentWindow.postMessage(
      JSON.stringify({ event: "command", func, args }),
      "https://www.youtube-nocookie.com"
    );
  } catch {
    // ignore cross-origin restrictions
  }
}

export function ReelsView({ initialGenre = "All", initialType = "all", initialTmdbId = "" }) {
  const hasExplicitRouteFilter = initialType === "movie" || initialType === "tv" || (initialGenre && initialGenre !== "All") || Boolean(initialTmdbId);
  const initialFilter = initialType === "movie" || initialType === "tv"
    ? initialType
    : (initialGenre && initialGenre !== "All"
      ? initialGenre
      : (hasExplicitRouteFilter ? "all" : (getSetting("reelsDefaultFeed") || "all")));

  const [activeFilter, setActiveFilter] = useState(initialFilter);
  const [pinnedId, setPinnedId] = useState(initialTmdbId || "");
  const [shuffleSeed, setShuffleSeed] = useState(0);
  const [isShuffling, setIsShuffling] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [settledIndex, setSettledIndex] = useState(0);
  const [visibleCount, setVisibleCount] = useState(REEL_BATCH_SIZE);
  const [muted, setMuted] = useState(() => Boolean(getSetting("reelsMuted")));
  const [paused, setPaused] = useState(false);
  const [fitMode, setFitMode] = useState(() => (getSetting("reelsFitMode") === "fill" ? "fill" : "wide")); // "wide" (uncropped 16:9 cinema) | "fill" (9:16 vertical crop)
  const [autoScroll, setAutoScroll] = useState(() => Boolean(getSetting("reelsAutoScroll")));
  const [nativeControls, setNativeControls] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [loadedMap, setLoadedMap] = useState({});
  const [expandedId, setExpandedId] = useState("");
  const [progress, setProgress] = useState(0);
  const [heartBursts, setHeartBursts] = useState([]);
  const [centerFlash, setCenterFlash] = useState(""); // "play" | "pause" | "mute" | "sound" | ""
  const [favSet, setFavSet] = useState(() => readFavoriteIds());
  const [favFeedSnapshot, setFavFeedSnapshot] = useState(() => readFavoriteIds());
  const [toastMsg, setToastMsg] = useState("");

  const scrollerRef = useRef(null);
  const slideMuteRef = useRef({});
  const didAdvanceRef = useRef({});
  const durationRef = useRef({});
  const lastTapRef = useRef({ time: 0, id: "" });
  const singleTapTimerRef = useRef(0);
  const settleTimerRef = useRef(0);
  const rafScrollRef = useRef(0);
  const toastTimerRef = useRef(0);
  const flashTimerRef = useRef(0);
  const shuffleTimerRef = useRef(0);
  const burstIdRef = useRef(0);

  const mutedRef = useRef(muted);
  const pausedRef = useRef(paused);
  const autoScrollRef = useRef(autoScroll);
  const activeIndexRef = useRef(activeIndex);
  const settledIndexRef = useRef(settledIndex);
  mutedRef.current = muted;
  pausedRef.current = paused;
  autoScrollRef.current = autoScroll;
  activeIndexRef.current = activeIndex;
  settledIndexRef.current = settledIndex;

  const feed = useMemo(
    () => buildReelsFeed(activeFilter, shuffleSeed, pinnedId, favFeedSnapshot),
    [activeFilter, shuffleSeed, pinnedId, favFeedSnapshot]
  );

  const feedLengthRef = useRef(feed.length);
  feedLengthRef.current = feed.length;

  const currentItem = feed[activeIndex] || feed[0] || null;

  function showToast(msg, duration = 1600) {
    clearTimeout(toastTimerRef.current);
    setToastMsg(msg);
    toastTimerRef.current = setTimeout(() => setToastMsg(""), duration);
  }

  function flashCenter(type) {
    clearTimeout(flashTimerRef.current);
    setCenterFlash(type);
    flashTimerRef.current = setTimeout(() => setCenterFlash(""), 520);
  }

  function spawnHeartBurst(clientX, clientY, slideEl) {
    const id = ++burstIdRef.current;
    let xPct = 50;
    let yPct = 46;
    if (slideEl && typeof clientX === "number" && typeof clientY === "number") {
      const rect = slideEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        xPct = Math.max(12, Math.min(88, ((clientX - rect.left) / rect.width) * 100));
        yPct = Math.max(14, Math.min(82, ((clientY - rect.top) / rect.height) * 100));
      }
    }
    const tilt = Math.round((Math.sin(id * 37.9) * 18));
    setHeartBursts((prev) => [...prev.slice(-3), { id, xPct, yPct, tilt }]);
    setTimeout(() => {
      setHeartBursts((prev) => prev.filter((b) => b.id !== id));
    }, 760);
  }

  useEffect(() => {
    return () => {
      clearTimeout(singleTapTimerRef.current);
      clearTimeout(settleTimerRef.current);
      clearTimeout(toastTimerRef.current);
      clearTimeout(flashTimerRef.current);
      clearTimeout(shuffleTimerRef.current);
      cancelAnimationFrame(rafScrollRef.current);
    };
  }, []);

  useEffect(() => {
    document.title = currentItem ? `Reels · ${currentItem.title} · MoodMovieBot` : "Reels · MoodMovieBot";
    if (currentItem) setActiveChatMovie(currentItem);
  }, [currentItem]);

  useEffect(() => {
    slideMuteRef.current = {};
    didAdvanceRef.current = {};
    durationRef.current = {};
    setActiveIndex(0);
    setSettledIndex(0);
    setVisibleCount(REEL_BATCH_SIZE);
    setPaused(false);
    setProgress(0);
    setExpandedId("");
    setMenuOpen(false);
    if (scrollerRef.current) {
      scrollerRef.current.scrollTop = 0;
    }
  }, [activeFilter, shuffleSeed]);

  // Expand batch cleanly well before hitting the end of loaded slides
  useEffect(() => {
    if (activeIndex >= visibleCount - 8 && visibleCount < feed.length) {
      setVisibleCount((v) => Math.min(feed.length, Math.max(v + REEL_BATCH_SIZE, activeIndex + REEL_BATCH_SIZE)));
    }
  }, [activeIndex, visibleCount, feed.length]);

  // Reset progress bar and close overflow menu when moving to a new reel
  useEffect(() => {
    setProgress(0);
    setMenuOpen(false);
    setPaused(false);
  }, [settledIndex]);

  function getActiveIframe() {
    return scrollerRef.current?.querySelector(`.reel-slide[data-index="${settledIndexRef.current}"] iframe`) || null;
  }

  function scrollToIndex(idx, instant = false) {
    const scroller = scrollerRef.current;
    const total = feedLengthRef.current;
    if (!scroller || total <= 0) return;
    const clamped = Math.max(0, Math.min(total - 1, idx));
    if (clamped >= visibleCount - 4 && visibleCount < total) {
      setVisibleCount((v) => Math.min(total, Math.max(v, clamped + REEL_BATCH_SIZE)));
    }
    const slideH = scroller.clientHeight || window.innerHeight;
    scroller.scrollTo({ top: clamped * slideH, behavior: instant ? "auto" : "smooth" });
  }

  // Fast, rock-solid scroll tracking so flicks & trackpad scrolls feel native like Instagram Reels
  function handleScroll() {
    cancelAnimationFrame(rafScrollRef.current);
    rafScrollRef.current = requestAnimationFrame(() => {
      const scroller = scrollerRef.current;
      if (!scroller) return;
      const h = scroller.clientHeight;
      if (h <= 0) return;
      const maxIdx = Math.max(0, feedLengthRef.current - 1);
      const idx = Math.max(0, Math.min(maxIdx, Math.round(scroller.scrollTop / h)));
      if (idx !== activeIndexRef.current) {
        setActiveIndex(idx);
        setExpandedId("");
        setMenuOpen(false);
      }
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = setTimeout(() => {
        if (idx !== settledIndexRef.current) {
          setSettledIndex(idx);
        }
      }, 90);
    });
  }

  // Forward mouse wheel scrolling when cursor rests outside the reel card on desktop
  function handleStageWheel(e) {
    const scroller = scrollerRef.current;
    if (!scroller || scroller.contains(e.target)) return;
    if (Math.abs(e.deltaY) < 4) return;
    scroller.scrollBy({ top: e.deltaY, behavior: "auto" });
  }

  // Listen for YouTube player events (readiness, progress bar, auto-scroll on trailer end)
  useEffect(() => {
    const onMessage = (e) => {
      if (e.origin !== "https://www.youtube-nocookie.com" && e.origin !== "https://www.youtube.com") return;
      let data = e.data;
      if (typeof data === "string") {
        try {
          data = JSON.parse(data);
        } catch {
          return;
        }
      }
      if (!data) return;

      const idxKey = settledIndexRef.current;
      const activeIframe = getActiveIframe();

      if (data.event === "onReady" || data.event === "initialDelivery") {
        if (activeIframe) {
          if (mutedRef.current) postYtCommand(activeIframe, "mute");
          else {
            postYtCommand(activeIframe, "unMute");
            postYtCommand(activeIframe, "setVolume", [100]);
          }
          postYtCommand(activeIframe, pausedRef.current ? "pauseVideo" : "playVideo");
        }
        return;
      }

      if (data.event === "onStateChange" && data.info === 0) {
        if (autoScrollRef.current && !didAdvanceRef.current[idxKey]) {
          didAdvanceRef.current[idxKey] = true;
          if (idxKey < feedLengthRef.current - 1) {
            scrollToIndex(idxKey + 1);
          }
        }
        return;
      }

      if (data.event === "infoDelivery" && data.info) {
        const { currentTime, duration, playerState } = data.info;
        if (typeof duration === "number" && duration > 0) {
          durationRef.current[idxKey] = duration;
        }
        const dur = durationRef.current[idxKey] || 0;
        if (typeof currentTime === "number" && dur > 1) {
          const pct = Math.max(0, Math.min(100, (currentTime / dur) * 100));
          setProgress(pct);
          if (autoScrollRef.current && dur > 10 && currentTime >= dur - 0.85 && !didAdvanceRef.current[idxKey]) {
            didAdvanceRef.current[idxKey] = true;
            if (idxKey < feedLengthRef.current - 1) {
              scrollToIndex(idxKey + 1);
            }
          }
        }
        if (playerState === 0 && autoScrollRef.current && !didAdvanceRef.current[idxKey]) {
          didAdvanceRef.current[idxKey] = true;
          if (idxKey < feedLengthRef.current - 1) {
            scrollToIndex(idxKey + 1);
          }
        }
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // Keep saved favorites synced across tabs/modals
  useEffect(() => {
    const onStorage = (e) => {
      if (!e.key || e.key.includes("favorites")) setFavSet(readFavoriteIds());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Keep Reels preferences synced live with the Settings dialog
  useEffect(() => subscribeSettings(({ settings, changedKeys }) => {
    if (changedKeys.includes("reelsAutoScroll")) {
      setAutoScroll(Boolean(settings.reelsAutoScroll));
    }
    if (changedKeys.includes("reelsFitMode")) {
      setFitMode(settings.reelsFitMode === "fill" ? "fill" : "wide");
    }
    if (changedKeys.includes("reelsMuted")) {
      const nextMuted = Boolean(settings.reelsMuted);
      setMuted(nextMuted);
      const iframe = getActiveIframe();
      if (nextMuted) postYtCommand(iframe, "mute");
      else {
        postYtCommand(iframe, "unMute");
        postYtCommand(iframe, "setVolume", [100]);
      }
    }
  }), []);

  // Close overflow menu on outside click
  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e) => {
      if (!e.target?.closest?.(".reel-more-wrap")) setMenuOpen(false);
    };
    document.addEventListener("click", onDocClick);
    return () => document.removeEventListener("click", onDocClick);
  }, [menuOpen]);

  function handleIframeLoad(key, iframeEl) {
    setLoadedMap((m) => (m[key] ? m : { ...m, [key]: true }));
    if (!iframeEl?.contentWindow) return;
    try {
      iframeEl.contentWindow.postMessage(
        JSON.stringify({ event: "listening", id: key }),
        "https://www.youtube-nocookie.com"
      );
      iframeEl.contentWindow.postMessage(
        JSON.stringify({ event: "command", func: "addEventListener", args: ["onStateChange"] }),
        "https://www.youtube-nocookie.com"
      );
    } catch {
      // ignore
    }
    setTimeout(() => {
      if (mutedRef.current) postYtCommand(iframeEl, "mute");
      else {
        postYtCommand(iframeEl, "unMute");
        postYtCommand(iframeEl, "setVolume", [100]);
      }
      if (pausedRef.current) postYtCommand(iframeEl, "pauseVideo");
    }, 100);
  }

  function selectFilter(filterId) {
    setPinnedId("");
    setMenuOpen(false);
    if (filterId === "favorites") {
      setFavFeedSnapshot(readFavoriteIds());
    }
    setActiveFilter(filterId);
  }

  function handleShuffle() {
    setPinnedId("");
    setMenuOpen(false);
    if (activeFilter === "favorites") setFavFeedSnapshot(readFavoriteIds());
    setShuffleSeed((s) => s + 1);
    setIsShuffling(true);
    clearTimeout(shuffleTimerRef.current);
    shuffleTimerRef.current = setTimeout(() => setIsShuffling(false), 420);
    showToast("Shuffled feed");
  }

  function toggleMute() {
    const next = !mutedRef.current;
    setMuted(next);
    const iframe = getActiveIframe();
    if (next) {
      postYtCommand(iframe, "mute");
    } else {
      postYtCommand(iframe, "unMute");
      postYtCommand(iframe, "setVolume", [100]);
    }
    flashCenter(next ? "mute" : "sound");
  }

  function togglePlayPause() {
    const next = !pausedRef.current;
    setPaused(next);
    postYtCommand(getActiveIframe(), next ? "pauseVideo" : "playVideo");
    flashCenter(next ? "pause" : "play");
  }

  function toggleFitMode() {
    setFitMode((prev) => {
      const next = prev === "wide" ? "fill" : "wide";
      showToast(next === "fill" ? "Full vertical fill" : "Full widescreen frame");
      return next;
    });
  }

  function toggleAutoScroll() {
    setAutoScroll((prev) => {
      const next = !prev;
      updateSettings({ reelsAutoScroll: next });
      showToast(next ? "Auto-scroll on" : "Auto-scroll off");
      return next;
    });
    setMenuOpen(false);
  }

  function toggleNativeControls() {
    setNativeControls((prev) => {
      const next = !prev;
      showToast(next ? "Trailer scrub controls on" : "Tap controls restored");
      return next;
    });
    setMenuOpen(false);
  }

  function handleLike(item, forceAddOnly = false, burstEvent = null) {
    if (!item?.id) return;
    if (burstEvent) {
      spawnHeartBurst(burstEvent.clientX, burstEvent.clientY, burstEvent.currentTarget?.closest?.(".reel-slide"));
    }
    if (forceAddOnly && favSet.has(item.id)) return;
    const res = toggleFavoriteId(item.id);
    setFavSet(new Set(res.set));
    if (res.added) {
      if (!burstEvent) spawnHeartBurst();
      showToast(`Saved ${item.title}`);
    } else {
      showToast("Removed from Saved");
    }
  }

  function handleStageTap(e, item) {
    const now = Date.now();
    const prev = lastTapRef.current;
    if (prev.id === item.id && now - prev.time < 260) {
      clearTimeout(singleTapTimerRef.current);
      lastTapRef.current = { time: 0, id: "" };
      handleLike(item, true, e);
      return;
    }
    lastTapRef.current = { time: now, id: item.id };
    clearTimeout(singleTapTimerRef.current);
    singleTapTimerRef.current = setTimeout(() => {
      togglePlayPause();
    }, 200);
  }

  async function handleShare(item) {
    const url = `${location.origin}/reels?tmdb=${encodeURIComponent(item.tmdbId)}&type=${encodeURIComponent(item.type)}`;
    try {
      await navigator.clipboard.writeText(url);
      showToast("Link copied");
    } catch {
      showToast(url, 2600);
    }
  }

  // Smooth keyboard scrolling & playback controls
  useEffect(() => {
    const onKey = (e) => {
      const tag = e.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowDown" || e.key === "j" || e.key === "J") {
        e.preventDefault();
        scrollToIndex(activeIndexRef.current + 1);
      } else if (e.key === "ArrowUp" || e.key === "k" || e.key === "K") {
        e.preventDefault();
        scrollToIndex(activeIndexRef.current - 1);
      } else if (e.key === " ") {
        e.preventDefault();
        togglePlayPause();
      } else if (e.key === "m" || e.key === "M") {
        toggleMute();
      } else if (e.key === "l" || e.key === "L") {
        if (currentItem) handleLike(currentItem, false);
      } else if (e.key === "f" || e.key === "F") {
        toggleFitMode();
      } else if (e.key === "c" || e.key === "C") {
        toggleNativeControls();
      } else if (e.key === "w" || e.key === "W") {
        if (currentItem) {
          const watchPath = currentItem.type === "tv"
            ? `/watch/tv/${currentItem.tmdbId}/1/1`
            : `/watch/movie/${currentItem.tmdbId}`;
          navigate(watchPath);
        }
      } else if (e.key === "Escape") {
        setMenuOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [feed.length, currentItem, favSet]);

  const ambientBg = currentItem
    ? normalizeMediaUrl(currentItem.still || currentItem.poster || fallbackPosterDataUri(currentItem.title, currentItem.type))
    : "";

  return html`
    <section class="reels-shell" aria-label="Trailer Reels" onWheel=${handleStageWheel}>
      ${ambientBg && html`
        <div class="reels-ambient" aria-hidden="true">
          <img
            src=${ambientBg}
            alt=""
            onError=${(e) => handlePosterError(e, currentItem)}
          />
        </div>
      `}

      <!-- Whisper-clean floating category strip -->
      <div class="reels-floating-bar">
        <div class="reels-chip-rail" role="tablist" aria-label="Filter reels">
          ${REEL_FILTERS.map((f) => html`
            <button
              key=${f.id}
              type="button"
              role="tab"
              aria-selected=${String(activeFilter === f.id)}
              class=${"reels-pill" + (activeFilter === f.id ? " is-active" : "")}
              onClick=${() => selectFilter(f.id)}
            >
              <span>${f.label}</span>
              ${f.id === "favorites" && favSet.size > 0 ? html`
                <span class="reels-pill-count">${favSet.size}</span>
              ` : null}
            </button>
          `)}
        </div>

        <button
          type="button"
          class=${"reels-mini-fab" + (isShuffling ? " is-spinning" : "")}
          onClick=${handleShuffle}
          title="Shuffle reels"
          aria-label="Shuffle reels"
        >
          <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-shuffle"></use></svg>
        </button>
      </div>

      <!-- Pure vertical Instagram Reels feed stage -->
      <div class="reels-center-stage">
        <div class="reels-card-frame">
          ${feed.length === 0 ? html`
            <div class="reels-empty">
              <div class="reels-empty-box">
                <svg class="od-icon" viewBox="0 0 24 24" style="--od-icon-size:34px;color:var(--signal);" aria-hidden="true">
                  <use href=${activeFilter === "favorites" ? "#i-heart" : "#i-reels"}></use>
                </svg>
                <h2>${activeFilter === "favorites" ? "No saved trailers yet" : "No trailers here"}</h2>
                <p>
                  ${activeFilter === "favorites"
                    ? "Double-tap any trailer while scrolling to save it here."
                    : "Try switching back to For You to browse all trailers."}
                </p>
                <button type="button" class="reels-empty-cta" onClick=${() => selectFilter("all")}>
                  Explore For You
                </button>
              </div>
            </div>
          ` : html`
            <div class="reels-scroller" ref=${scrollerRef} onScroll=${handleScroll}>
              ${feed.slice(0, visibleCount).map((item, idx) => {
                const isSettled = idx === settledIndex;
                const isNear = Math.abs(idx - activeIndex) <= 2;
                const safeId = encodeURIComponent(item.trailer);
                const watchPath = item.type === "tv"
                  ? `/watch/tv/${item.tmdbId}/1/1`
                  : `/watch/movie/${item.tmdbId}`;
                const detailPath = `/${item.type === "tv" ? "tv" : "movie"}/${item.tmdbId}`;
                const isLiked = favSet.has(item.id);
                const posterUrl = normalizeMediaUrl(item.poster || fallbackPosterDataUri(item.title, item.type));
                const stillUrl = normalizeMediaUrl(item.still || item.poster || fallbackPosterDataUri(item.title, item.type));
                const isExpanded = expandedId === `${item.id}:${idx}`;
                const frameKey = `${item.id}:${idx}:${nativeControls ? "c1" : "c0"}`;

                // Pin initial mute param per mounted slide so toggling mute on current slide NEVER reloads it,
                // while newly scrolled-to slides inherit your current sound preference immediately!
                if (isSettled && slideMuteRef.current[frameKey] === undefined) {
                  slideMuteRef.current[frameKey] = mutedRef.current ? 1 : 0;
                }
                const initialMute = slideMuteRef.current[frameKey] ?? (mutedRef.current ? 1 : 0);
                const isFrameReady = Boolean(loadedMap[frameKey]);
                const embedSrc = `https://www.youtube-nocookie.com/embed/${safeId}?autoplay=1&mute=${initialMute}&controls=${nativeControls ? 1 : 0}&rel=0&modestbranding=1&iv_load_policy=3&playsinline=1&loop=1&playlist=${safeId}&enablejsapi=1&origin=${encodeURIComponent(location.origin)}`;

                const metaParts = [
                  item.year || "",
                  Number.isFinite(item.rating) ? `★ ${item.rating.toFixed(1)}` : "",
                  item.runtime || "",
                ].filter(Boolean);

                return html`
                  <article
                    key=${`${item.type}:${item.tmdbId}:${idx}`}
                    class=${"reel-slide" + (fitMode === "fill" ? " is-fill-mode" : " is-wide-mode")}
                    data-index=${String(idx)}
                    aria-label=${`${item.title} trailer`}
                  >
                    <!-- Full-bleed blurred movie backdrop -->
                    <img
                      class="reel-backdrop-img"
                      src=${fitMode === "fill" ? posterUrl : stillUrl}
                      alt=""
                      loading=${isNear ? "eager" : "lazy"}
                      referrerPolicy="no-referrer"
                      onError=${(e) => handlePosterError(e, item)}
                    />
                    <div class="reel-vignette" aria-hidden="true"></div>

                    <!-- Poster preview frame while settling / loading -->
                    <div class=${"reel-stage-window" + (fitMode === "fill" ? " is-fill" : " is-wide")}>
                      ${fitMode === "wide" && html`
                        <img
                          class=${"reel-preview-still" + (isSettled && isFrameReady ? " is-hidden" : "")}
                          src=${stillUrl}
                          alt=""
                          loading=${isNear ? "eager" : "lazy"}
                          referrerPolicy="no-referrer"
                          onError=${(e) => handlePosterError(e, item)}
                        />
                      `}

                      ${isSettled && html`
                        <iframe
                          key=${frameKey}
                          class=${`reel-iframe${isFrameReady ? " is-loaded" : ""}${nativeControls ? " is-interactive" : ""}`}
                          src=${embedSrc}
                          title=${`${item.title} official trailer`}
                          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
                          referrerPolicy="strict-origin-when-cross-origin"
                          onLoad=${(e) => handleIframeLoad(frameKey, e.currentTarget)}
                        ></iframe>
                      `}

                      ${isSettled && !isFrameReady && html`
                        <span class="reel-buffer-dot" role="status" aria-label="Loading trailer"></span>
                      `}
                    </div>

                    <!-- Double-tap to like / single-tap to pause layer -->
                    <button
                      type="button"
                      class=${"reel-tap-surface" + (nativeControls ? " is-off" : "")}
                      aria-label=${paused ? `Play ${item.title} trailer` : `Pause ${item.title} trailer (double tap to save)`}
                      onClick=${(e) => handleStageTap(e, item)}
                    ></button>

                    <!-- Minimal top overlay inside card -->
                    <div class="reel-top-row">
                      <span class="reel-type-tag">
                        ${(typeof item.trendingRank === "number" || item.trending) && html`
                          <span class="reel-live-dot" aria-hidden="true"></span>
                        `}
                        <span>${item.type === "tv" ? "Series" : "Movie"}${item.genres?.[0] ? ` · ${item.genres[0]}` : ""}</span>
                      </span>

                      <div class="reel-top-actions">
                        <button
                          type="button"
                          class=${"reel-round-btn" + (fitMode === "fill" ? " is-active" : "")}
                          onClick=${toggleFitMode}
                          title=${fitMode === "wide" ? "Switch to full vertical crop (F)" : "Switch to full widescreen trailer (F)"}
                          aria-label=${fitMode === "wide" ? "Zoom trailer to vertical fill" : "Show full widescreen trailer"}
                        >
                          <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-aspect"></use></svg>
                        </button>
                        <button
                          type="button"
                          class=${"reel-round-btn" + (!muted ? " is-active" : "")}
                          onClick=${toggleMute}
                          aria-pressed=${String(!muted)}
                          title=${muted ? "Unmute sound (M)" : "Mute sound (M)"}
                          aria-label=${muted ? "Unmute trailer" : "Mute trailer"}
                        >
                          <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true">
                            <use href=${muted ? "#i-volume-off" : "#i-volume"}></use>
                          </svg>
                        </button>
                      </div>
                    </div>

                    <!-- Center pause / sound feedback pulse -->
                    ${isSettled && (paused || centerFlash) && html`
                      <div class="reel-center-pulse" aria-hidden="true">
                        <svg class="od-icon" viewBox="0 0 24 24" style="--od-icon-size:28px;">
                          <use href=${
                            centerFlash === "mute"
                              ? "#i-volume-off"
                              : centerFlash === "sound"
                                ? "#i-volume"
                                : (paused ? "#i-play" : "#i-pause")
                          }></use>
                        </svg>
                      </div>
                    `}

                    <!-- Instagram-style positioned double-tap heart burst -->
                    ${isSettled && heartBursts.map((b) => html`
                      <span
                        key=${b.id}
                        class="reel-heart-pop"
                        style=${`left:${b.xPct}%;top:${b.yPct}%;--burst-tilt:${b.tilt}deg;`}
                        aria-hidden="true"
                      >
                        <svg viewBox="0 0 24 24" width="84" height="84"><use href="#i-heart-fill"></use></svg>
                      </span>
                    `)}

                    <!-- Right-side Instagram-style action rail -->
                    <div class="reel-rail">
                      <button
                        type="button"
                        class=${"reel-rail-btn" + (isLiked ? " is-liked" : "")}
                        onClick=${() => handleLike(item, false)}
                        aria-label=${isLiked ? `Remove ${item.title} from Saved` : `Save ${item.title}`}
                        title="Save (L)"
                      >
                        <span class="reel-rail-icon">
                          <svg class="od-icon" viewBox="0 0 24 24"><use href=${isLiked ? "#i-heart-fill" : "#i-heart"}></use></svg>
                        </span>
                        <span class="reel-rail-txt">${isLiked ? "Saved" : "Save"}</span>
                      </button>

                      <button
                        type="button"
                        class="reel-rail-btn"
                        onClick=${() => navigate(detailPath)}
                        aria-label=${`Details for ${item.title}`}
                        title="Title details"
                      >
                        <span class="reel-rail-icon">
                          <svg class="od-icon" viewBox="0 0 24 24"><use href="#i-info"></use></svg>
                        </span>
                        <span class="reel-rail-txt">Info</span>
                      </button>

                      <button
                        type="button"
                        class="reel-rail-btn"
                        onClick=${() => openCinemaChat(item)}
                        aria-label=${`Ask Film Bot about ${item.title}`}
                        title="Ask Film Bot"
                      >
                        <span class="reel-rail-icon">
                          <svg class="od-icon" viewBox="0 0 24 24"><use href="#i-bulb"></use></svg>
                        </span>
                        <span class="reel-rail-txt">Bot</span>
                      </button>

                      <button
                        type="button"
                        class="reel-rail-btn"
                        onClick=${() => handleShare(item)}
                        aria-label=${`Share ${item.title}`}
                        title="Copy reel link"
                      >
                        <span class="reel-rail-icon">
                          <svg class="od-icon" viewBox="0 0 24 24"><use href="#i-share"></use></svg>
                        </span>
                        <span class="reel-rail-txt">Share</span>
                      </button>

                      <div class="reel-more-wrap">
                        <button
                          type="button"
                          class=${"reel-rail-btn" + (menuOpen && isSettled ? " is-open" : "")}
                          onClick=${(e) => { e.stopPropagation(); setMenuOpen((o) => !o); }}
                          aria-expanded=${String(menuOpen && isSettled)}
                          aria-label="More reel options"
                          title="More options"
                        >
                          <span class="reel-rail-icon">
                            <svg class="od-icon" viewBox="0 0 24 24"><use href="#i-more"></use></svg>
                          </span>
                        </button>

                        ${menuOpen && isSettled && html`
                          <div class="reel-more-menu" role="menu">
                            <button type="button" role="menuitem" onClick=${toggleAutoScroll}>
                              <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron-down"></use></svg>
                              <span>Auto-scroll: ${autoScroll ? "On" : "Off"}</span>
                            </button>
                            <button type="button" role="menuitem" onClick=${toggleNativeControls}>
                              <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-sliders"></use></svg>
                              <span>Player controls: ${nativeControls ? "On" : "Off"}</span>
                            </button>
                            <button type="button" role="menuitem" onClick=${() => { toggleFitMode(); setMenuOpen(false); }}>
                              <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-aspect"></use></svg>
                              <span>Frame: ${fitMode === "wide" ? "16:9 Fit" : "9:16 Fill"}</span>
                            </button>
                            <a
                              role="menuitem"
                              href=${`https://www.youtube.com/watch?v=${safeId}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick=${() => setMenuOpen(false)}
                            >
                              <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-external"></use></svg>
                              <span>Open on YouTube</span>
                            </a>
                          </div>
                        `}
                      </div>
                    </div>

                    <!-- Bottom-left Instagram-style creator/title caption & primary Watch action -->
                    <div class="reel-bottom-info">
                      <a
                        class="reel-identity"
                        href=${detailPath}
                        onClick=${(e) => { e.preventDefault(); navigate(detailPath); }}
                      >
                        <img
                          class="reel-avatar-poster"
                          src=${posterUrl}
                          alt=""
                          width="38"
                          height="52"
                          referrerPolicy="no-referrer"
                          onError=${(e) => handlePosterError(e, item)}
                        />
                        <span class="reel-id-text">
                          <span class="reel-name od-truncate">${item.title}</span>
                          <span class="reel-submeta">${metaParts.join(" · ")}</span>
                        </span>
                      </a>

                      ${item.plot && html`
                        <p
                          class=${"reel-desc" + (isExpanded ? " is-expanded" : "")}
                          onClick=${() => setExpandedId(isExpanded ? "" : `${item.id}:${idx}`)}
                          title=${isExpanded ? "Collapse" : "Read more"}
                        >
                          ${item.plot}
                        </p>
                      `}

                      <div class="reel-cta-row">
                        <a
                          class="reel-watch-btn"
                          href=${watchPath}
                          onClick=${(e) => { e.preventDefault(); navigate(watchPath); }}
                        >
                          <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-play"></use></svg>
                          <span>Watch Now</span>
                        </a>
                        ${nativeControls && html`
                          <button type="button" class="reel-exit-controls" onClick=${toggleNativeControls}>
                            Done scrubbing
                          </button>
                        `}
                      </div>
                    </div>

                    <!-- Bottom hairline live trailer progress bar -->
                    ${isSettled && html`
                      <div class="reel-progress-bar" aria-hidden="true">
                        <div class="reel-progress-fill" style=${`width:${progress.toFixed(1)}%`}></div>
                      </div>
                    `}
                  </article>
                `;
              })}

              <!-- End of feed catch-up card -->
              ${visibleCount >= feed.length && feed.length > 0 && html`
                <article class="reel-slide reel-end-slide" data-index=${String(feed.length)}>
                  <div class="reels-empty-box">
                    <svg class="od-icon" viewBox="0 0 24 24" style="--od-icon-size:32px;color:var(--signal);" aria-hidden="true">
                      <use href="#i-check"></use>
                    </svg>
                    <h2>You watched them all</h2>
                    <p>Remix the feed to discover another wave of movie and show trailers.</p>
                    <button type="button" class="reels-empty-cta" onClick=${handleShuffle}>
                      Shuffle & Replay
                    </button>
                  </div>
                </article>
              `}
            </div>
          `}
        </div>

        <!-- Subtle floating desktop arrow buttons beside the reel card (no dashboard panel!) -->
        ${feed.length > 1 && html`
          <div class="reels-desk-arrows" aria-label="Scroll reels">
            <button
              type="button"
              class="reels-desk-btn"
              disabled=${activeIndex <= 0}
              onClick=${() => scrollToIndex(activeIndex - 1)}
              aria-label="Previous reel"
              title="Previous (↑)"
            >
              <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron-up"></use></svg>
            </button>
            <button
              type="button"
              class="reels-desk-btn"
              disabled=${activeIndex >= feed.length - 1}
              onClick=${() => scrollToIndex(activeIndex + 1)}
              aria-label="Next reel"
              title="Next (↓)"
            >
              <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron-down"></use></svg>
            </button>
          </div>
        `}
      </div>

      ${toastMsg ? html`<div class="reels-toast" role="status">${toastMsg}</div>` : null}
    </section>
  `;
}
