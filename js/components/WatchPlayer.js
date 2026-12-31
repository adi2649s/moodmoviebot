import { html, useState, useEffect, useMemo, useRef, useCallback } from "../ui.js";
import { navigate } from "../router.js";
import {
  ORDERED_PROVIDERS,
  getProvider,
  getNextProviderId,
  getPreferredSyncProviderId,
  isProviderSyncCapable,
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
import { getSetting } from "../settings.js?v=3";
import { openCinemaChat, setActiveChatMovie } from "../chatBus.js";
import {
  clearStoredPartyCreds,
  computeLivePlaybackSec,
  controlPartyRoom,
  createPartyRoom,
  fetchPartyStateSynced,
  formatPartyClock,
  getStoredPartyCreds,
  joinPartyRoom,
  leavePartyRoom,
  normalizePartyCode,
  subscribePartyEvents,
  watchPathForRoom,
} from "../partyClient.js?v=3";
import {
  PartyChatSidebar,
  PartyControlStrip,
  PartyTitleSwitcherModal,
} from "./PartyPanel.js?v=6";

function originMatchesProvider(origin, provider) {
  if (!origin || !provider?.progressOrigin) return false;
  if (origin === provider.progressOrigin) return true;
  let host = "";
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return false;
  }
  const hosts = Array.isArray(provider.progressOriginHosts) && provider.progressOriginHosts.length
    ? provider.progressOriginHosts
    : (() => {
        try { return [new URL(provider.progressOrigin).hostname.toLowerCase()]; } catch { return []; }
      })();
  return hosts.some((h) => host === h || host === `www.${h}` || host.endsWith(`.${h}`));
}

function parseProviderMessage(rawData, mediaType, tmdbId, season, episode) {
  let msg = rawData;
  if (typeof msg === "string") {
    const trimmed = msg.trim();
    if (!trimmed.startsWith("{")) return null;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!msg || typeof msg !== "object") return null;

  if (typeof msg.type === "string" && msg.type.startsWith("vidrift:") && typeof msg.currentTime === "number") {
    const kind = msg.type.slice("vidrift:".length).toLowerCase();
    if (["progress", "timeupdate", "play", "pause", "seeked", "ended"].includes(kind) && Number.isFinite(msg.currentTime) && msg.currentTime >= 0 && msg.currentTime <= 43200) {
      return { sec: msg.currentTime, kind: kind === "progress" ? "timeupdate" : kind, authoritative: true };
    }
  }

  const payload = msg.data && typeof msg.data === "object" ? msg.data : msg;
  const evName = String(payload.event || msg.event || "").toLowerCase();
  if (msg.type === "PLAYER_EVENT" || evName) {
    const ct = Number(payload.currentTime ?? msg.currentTime);
    if (Number.isFinite(ct) && ct >= 0 && ct <= 43200 && (msg.type === "PLAYER_EVENT" || ["play", "pause", "seeked", "timeupdate", "ended"].includes(evName))) {
      return { sec: ct, kind: evName || "timeupdate", authoritative: true };
    }
  }

  if (msg.type === "MEDIA_DATA" && msg.data && typeof msg.data === "object") {
    const entry = msg.data[String(tmdbId)];
    if (entry && typeof entry === "object") {
      const watched = mediaType === "tv" && entry.show_progress
        ? Number(entry.show_progress[`s${season}e${episode}`]?.progress?.watched)
        : Number(entry.progress?.watched);
      if (Number.isFinite(watched) && watched >= 0 && watched <= 43200) {
        return { sec: watched, kind: "media_data", authoritative: false };
      }
    }
  }

  return null;
}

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

export function WatchPlayer({ type, tmdbId, season = 1, episode = 1, serverParam = "", partyCode = "" }) {
  const isTv = type === "tv";
  const currentSeason = isTv ? Math.max(1, Number(season) || 1) : null;
  const currentEpisode = isTv ? Math.max(1, Number(episode) || 1) : null;
  const activePartyCode = normalizePartyCode(partyCode);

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
  const [theaterMode, setTheaterMode] = useState(() => Boolean(getSetting("defaultTheaterMode")));

  const [partyRoom, setPartyRoom] = useState(null);
  const [partyRole, setPartyRole] = useState(() => getStoredPartyCreds(activePartyCode)?.role || "viewer");
  const [partyMemberId, setPartyMemberId] = useState(() => getStoredPartyCreds(activePartyCode)?.memberId || "");
  const [partyOffsetMs, setPartyOffsetMs] = useState(0);
  const [partyLiveSec, setPartyLiveSec] = useState(0);
  const [countdownSec, setCountdownSec] = useState(0);
  const [countdownGo, setCountdownGo] = useState(false);
  const [resyncState, setResyncState] = useState("idle");
  const [embedStartAtSec, setEmbedStartAtSec] = useState(0);
  const [hostTimeTracked, setHostTimeTracked] = useState(false);
  const [partyBusy, setPartyBusy] = useState(false);
  const [copiedKind, setCopiedKind] = useState("");
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [reactionBursts, setReactionBursts] = useState([]);
  const [partyBanner, setPartyBanner] = useState("");
  const [chatOpen, setChatOpen] = useState(true);
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const chatOpenRef = useRef(true);
  chatOpenRef.current = chatOpen;
  const partyOffsetMsRef = useRef(0);
  partyOffsetMsRef.current = partyOffsetMs;
  const partyRoleRef = useRef(partyRole);
  partyRoleRef.current = partyRole;
  const localPlayerSecRef = useRef({ sec: 0, ts: 0, kind: "" });
  const lastHostSyncRef = useRef({ sec: -1, ts: 0, status: "" });
  const lastAppliedSyncNonceRef = useRef(0);
  const lastPlayerOriginRef = useRef("");
  const hostSyncTimerRef = useRef(null);
  const pendingResumeSecRef = useRef(null);
  const countdownGoTimerRef = useRef(null);
  const prevCountdownTargetRef = useRef(0);
  const resyncTimerRef = useRef(null);
  const latestPartyCtxRef = useRef({});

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

  const syncDeepLink = useCallback((serverId, nextSeason = currentSeason, nextEpisode = currentEpisode, replace = true, nextPartyCode = activePartyCode) => {
    const base = isTv
      ? `/watch/tv/${encodeURIComponent(tmdbId)}/${nextSeason}/${nextEpisode}`
      : `/watch/movie/${encodeURIComponent(tmdbId)}`;
    const qs = new URLSearchParams();
    qs.set("server", serverId);
    if (nextPartyCode) qs.set("party", nextPartyCode);
    navigate(`${base}?${qs.toString()}`, { replace, scroll: false });
  }, [isTv, tmdbId, currentSeason, currentEpisode, activePartyCode]);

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
        rating: data.rating,
        poster: data.poster || "",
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

    if (pinned && activePartyCode && partyRole === "admin") {
      const data = { serverId: target.id };
      const local = localPlayerSecRef.current;
      if (local.ts > 0 && local.sec >= 0) {
        data.positionSec = Math.floor(local.sec);
      }
      controlPartyRoom({
        code: activePartyCode,
        action: "switch_server",
        data,
      }).catch(() => {});
    }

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
  }, [activeProvider.id, type, tmdbId, currentSeason, currentEpisode, syncDeepLink, details, activePartyCode, partyRole]);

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

    if (!getSetting("autoCheckServers")) {
      setProbeResults({});
      setProbeSummary(null);
      setProbeState("done");
      return () => { active = false; };
    }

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

      if (activePartyCode) {
        // Keep Watch Party rooms locked on the room's chosen/sync-capable server.
        return;
      }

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

  useEffect(() => {
    setEmbedStartAtSec(0);
    setHostTimeTracked(false);
    localPlayerSecRef.current = { sec: 0, ts: 0, kind: "" };
    lastHostSyncRef.current = { sec: -1, ts: 0, status: "" };
    pendingResumeSecRef.current = null;
  }, [type, tmdbId, currentSeason, currentEpisode]);

  useEffect(() => {
    setHostTimeTracked(false);
    localPlayerSecRef.current = { sec: 0, ts: 0, kind: "" };
    lastHostSyncRef.current = { sec: -1, ts: 0, status: "" };
    lastPlayerOriginRef.current = "";
  }, [activeProvider.id]);

  useEffect(() => {
    return () => {
      if (countdownGoTimerRef.current) clearTimeout(countdownGoTimerRef.current);
      if (resyncTimerRef.current) clearTimeout(resyncTimerRef.current);
      if (hostSyncTimerRef.current) clearTimeout(hostSyncTimerRef.current);
    };
  }, []);

  const pushHostSync = useCallback((sec, kind, immediate = false) => {
    if (!activePartyCode || partyRoleRef.current !== "admin") return;
    const rounded = Math.max(0, Math.round(Number(sec) * 10) / 10);
    const status = kind === "pause" || kind === "ended"
      ? "paused"
      : kind === "play" || kind === "timeupdate"
        ? "playing"
        : "";
    const now = Date.now();
    const last = lastHostSyncRef.current;

    if (!immediate) {
      if (now - last.ts < 4000 && Math.abs(rounded - last.sec) < 3 && status === last.status) {
        return;
      }
      if (now - last.ts < 2500 && status === last.status) {
        return;
      }
    }

    const sendNow = () => {
      lastHostSyncRef.current = { sec: rounded, ts: Date.now(), status: status || last.status };
      const data = { positionSec: rounded };
      if (status) data.status = status;
      controlPartyRoom({
        code: activePartyCode,
        action: "sync",
        data,
      }).catch(() => {});
    };

    if (hostSyncTimerRef.current) {
      clearTimeout(hostSyncTimerRef.current);
      hostSyncTimerRef.current = null;
    }
    if (immediate) {
      hostSyncTimerRef.current = setTimeout(sendNow, 180);
    } else {
      sendNow();
    }
  }, [activePartyCode]);

  const sendProviderResume = useCallback((provider, targetSec) => {
    const iframe = iframeRef.current;
    if (!iframe?.contentWindow || !provider?.resumeMessage) return false;
    const targetOrigin = lastPlayerOriginRef.current || provider.progressOrigin;
    if (!targetOrigin) return false;
    const sec = Math.max(0, Number(targetSec) || 0);
    try {
      iframe.contentWindow.postMessage({ type: provider.resumeMessage, currentTime: sec }, targetOrigin);
      return true;
    } catch {
      return false;
    }
  }, []);

  useEffect(() => {
    if (!activeProvider.progressOrigin) return undefined;
    const onMessage = (event) => {
      if (!originMatchesProvider(event.origin, activeProvider)) return;
      lastPlayerOriginRef.current = event.origin;
      const parsed = parseProviderMessage(event.data, type, tmdbId, currentSeason, currentEpisode);
      if (!parsed) return;
      if (!parsed.authoritative && localPlayerSecRef.current.ts > 0) return;

      const prevLocal = localPlayerSecRef.current;
      localPlayerSecRef.current = { sec: parsed.sec, ts: Date.now(), kind: parsed.kind };
      setHostTimeTracked(true);

      if (parsed.authoritative && activePartyCode && partyRoleRef.current === "admin") {
        const jumped = prevLocal.ts > 0 && Math.abs(parsed.sec - prevLocal.sec) >= 4;
        const isImmediate = parsed.kind === "seeked" || parsed.kind === "play" || parsed.kind === "pause" || parsed.kind === "ended" || jumped;
        pushHostSync(parsed.sec, parsed.kind, isImmediate);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [activeProvider, type, tmdbId, currentSeason, currentEpisode, activePartyCode, pushHostSync]);

  const embedUrl = useMemo(() => {
    const opts = embedStartAtSec >= 1 && activeProvider.startAtParam
      ? { startAtSec: embedStartAtSec }
      : {};
    try {
      return buildEmbedUrl(activeProvider, type, tmdbId, currentSeason, currentEpisode, opts);
    } catch {
      const fallback = ORDERED_PROVIDERS[0];
      return buildEmbedUrl(fallback, type, tmdbId, currentSeason, currentEpisode);
    }
  }, [activeProvider, type, tmdbId, currentSeason, currentEpisode, embedStartAtSec]);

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
          if (getSetting("autoSwitchServer")) {
            autoSwitchToWorkingServer(`${activeProvider.name} was slow to respond`);
          } else {
            setAutoNotice(`${activeProvider.name} is taking longer than expected — retry or switch servers.`);
          }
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
    if (pendingResumeSecRef.current !== null && activeProvider.resumeMessage) {
      const target = pendingResumeSecRef.current;
      pendingResumeSecRef.current = null;
      sendProviderResume(activeProvider, target);
      setTimeout(() => sendProviderResume(activeProvider, target), 850);
    }
  }, [type, tmdbId, activeProvider, sendProviderResume]);

  const handleIframeError = useCallback(() => {
    if (getSetting("autoSwitchServer")) {
      autoSwitchToWorkingServer(`${activeProvider.name} unavailable`);
    } else {
      setAutoNotice(`${activeProvider.name} unavailable — retry or switch servers.`);
      setFrameStatus("loading");
    }
  }, [activeProvider.name, autoSwitchToWorkingServer]);

  const goToEpisode = useCallback((sNum, eNum) => {
    if (activePartyCode && partyRole !== "admin") return;
    const qs = new URLSearchParams();
    qs.set("server", activeProvider.id);
    if (activePartyCode) {
      qs.set("party", activePartyCode);
      controlPartyRoom({
        code: activePartyCode,
        action: "switch_media",
        data: {
          type: "tv",
          tmdbId: String(tmdbId),
          title: details?.title || "",
          year: details?.year || "",
          poster: details?.poster || "",
          still: details?.still || "",
          season: sNum,
          episode: eNum,
          serverId: activeProvider.id,
        },
      }).catch(() => {});
    }
    const base = `/watch/tv/${encodeURIComponent(tmdbId)}/${sNum}/${eNum}?${qs.toString()}`;
    navigate(base, { scroll: false });
  }, [tmdbId, activeProvider.id, activePartyCode, partyRole, details]);

  latestPartyCtxRef.current = {
    selectedServerId,
    activeProvider,
    tmdbId,
    type,
    currentSeason,
    currentEpisode,
    syncDeepLink,
  };

  // Connect & stay subscribed to Watch Party SSE room when ?party=CODE is present
  useEffect(() => {
    if (!activePartyCode) {
      setPartyRoom(null);
      setPartyBanner("");
      setCountdownGo(false);
      prevCountdownTargetRef.current = 0;
      return undefined;
    }
    let alive = true;
    let stopSse = null;

    const joinT0 = Date.now();
    joinPartyRoom({ code: activePartyCode })
      .then((res) => {
        if (!alive) return;
        const joinT1 = Date.now();
        const room = res.room;
        const initialOffset = room?.serverTimeMs
          ? room.serverTimeMs - Math.round((joinT0 + joinT1) / 2)
          : 0;
        setPartyOffsetMs(initialOffset);
        partyOffsetMsRef.current = initialOffset;
        lastAppliedSyncNonceRef.current = Number(room?.playback?.syncNonce || 0);
        setPartyRoom(room);
        setPartyRole(res.role || "viewer");
        partyRoleRef.current = res.role || "viewer";
        setPartyMemberId(res.memberId || "");

        const ctx = latestPartyCtxRef.current;
        // Align initial view cleanly with room's active movie/episode/server
        if (room?.media?.tmdbId) {
          const m = room.media;
          const diffTitle = String(m.tmdbId) !== String(ctx.tmdbId) || m.type !== ctx.type;
          const diffEp = m.type === "tv" && (Number(m.season) !== Number(ctx.currentSeason) || Number(m.episode) !== Number(ctx.currentEpisode));
          if (diffTitle || diffEp) {
            navigate(watchPathForRoom(room), { replace: true, scroll: false });
          } else {
            const targetProvider = m.serverId ? getProvider(m.serverId) : ctx.activeProvider;
            if (m.serverId && m.serverId !== ctx.activeProvider.id && targetProvider) {
              setSelectedServerId(m.serverId);
              setUserPinnedServer(true);
              ctx.syncDeepLink(m.serverId, ctx.currentSeason, ctx.currentEpisode, true, activePartyCode);
            }
            const liveStart = Math.floor(computeLivePlaybackSec(room.playback, initialOffset));
            if (res.role !== "admin" && liveStart >= 5) {
              if (targetProvider?.startAtParam) {
                setEmbedStartAtSec(liveStart);
              } else if (targetProvider?.resumeMessage) {
                pendingResumeSecRef.current = liveStart;
              }
            }
          }
        }

        stopSse = subscribePartyEvents(activePartyCode, res.memberId, {
          onState: (nextRoom) => {
            if (!alive || !nextRoom) return;
            const liveCtx = latestPartyCtxRef.current;
            if (nextRoom.serverTimeMs) {
              const nextOffset = nextRoom.serverTimeMs - Date.now();
              setPartyOffsetMs(nextOffset);
              partyOffsetMsRef.current = nextOffset;
            }
            setPartyRoom(nextRoom);
            const m = nextRoom.media || {};
            let serverSwitching = false;
            if (m.tmdbId) {
              const targetPath = watchPathForRoom(nextRoom);
              const curDiffTitle = String(m.tmdbId) !== String(liveCtx.tmdbId) || m.type !== liveCtx.type;
              const curDiffEp = m.type === "tv" && (Number(m.season) !== Number(liveCtx.currentSeason) || Number(m.episode) !== Number(liveCtx.currentEpisode));
              if (curDiffTitle || curDiffEp) {
                setEmbedStartAtSec(0);
                pendingResumeSecRef.current = null;
                navigate(targetPath, { replace: true, scroll: false });
              } else if (m.serverId && m.serverId !== liveCtx.selectedServerId && getProvider(m.serverId)) {
                serverSwitching = true;
                const targetProv = getProvider(m.serverId);
                const liveStart = Math.floor(computeLivePlaybackSec(nextRoom.playback, partyOffsetMsRef.current));
                setSelectedServerId(m.serverId);
                setUserPinnedServer(true);
                if (liveStart >= 5) {
                  if (targetProv?.startAtParam) setEmbedStartAtSec(liveStart);
                  else if (targetProv?.resumeMessage) pendingResumeSecRef.current = liveStart;
                }
                liveCtx.syncDeepLink(m.serverId, liveCtx.currentSeason, liveCtx.currentEpisode, true, activePartyCode);
              }
            }
            const pb = nextRoom.playback;
            const nextSyncNonce = Number(pb?.syncNonce || 0);
            const isGuest = partyRoleRef.current !== "admin";
            if (pb && isGuest && nextSyncNonce > lastAppliedSyncNonceRef.current) {
              lastAppliedSyncNonceRef.current = nextSyncNonce;
              const reason = String(pb.syncReason || "");
              if (reason === "countdown" || reason === "seek" || reason === "nudge") {
                const targetProv = (m.serverId && getProvider(m.serverId)) || liveCtx.activeProvider;
                const targetSec = reason === "countdown"
                  ? Math.max(0, Math.floor(Number(pb.positionSec) || 0))
                  : Math.max(0, Math.floor(computeLivePlaybackSec(pb, partyOffsetMsRef.current)));
                if (targetProv?.startAtParam) {
                  setEmbedStartAtSec(targetSec);
                  if (!serverSwitching) {
                    setReloadNonce((n) => n + 1);
                  }
                } else if (targetProv?.resumeMessage) {
                  if (serverSwitching) {
                    pendingResumeSecRef.current = targetSec;
                  } else {
                    const sent = sendProviderResume(targetProv, targetSec);
                    if (!sent) {
                      pendingResumeSecRef.current = targetSec;
                      setReloadNonce((n) => n + 1);
                    } else {
                      setTimeout(() => sendProviderResume(targetProv, targetSec), 800);
                    }
                  }
                } else if (targetSec >= 5) {
                  setPartyBanner(
                    `Host synced to ${formatPartyClock(targetSec)}. ${targetProv?.name || "This server"} doesn't support auto-jump — scrub to ${formatPartyClock(targetSec)}, or ask host to click Auto-sync.`
                  );
                }
              }
            }
          },
          onPing: (ping) => {
            if (!alive || !ping) return;
            const serverMs = Number(ping.serverTimeMs || ping.ts);
            if (Number.isFinite(serverMs) && serverMs > 0) {
              const nextOffset = serverMs - Date.now();
              setPartyOffsetMs(nextOffset);
              partyOffsetMsRef.current = nextOffset;
            }
            if (ping.status === "playing") {
              setPartyRoom((prev) => {
                if (!prev?.playback || prev.playback.status === "playing") return prev;
                return {
                  ...prev,
                  playback: {
                    ...prev.playback,
                    status: "playing",
                    positionSec: Number(ping.pos) || prev.playback.positionSec,
                    anchorEpochMs: serverMs || Date.now(),
                    countdownTargetMs: 0,
                  },
                };
              });
            }
          },
          onChat: (msg) => {
            if (!alive || !msg) return;
            if (!chatOpenRef.current && msg.kind !== "system" && msg.memberId !== res.memberId) {
              setUnreadChatCount((c) => c + 1);
            }
            setPartyRoom((prev) => {
              if (!prev) return prev;
              const list = prev.messages || [];
              if (list.some((x) => x.id === msg.id)) return prev;
              return { ...prev, messages: [...list.slice(-59), msg] };
            });
          },
          onReaction: (rx) => {
            if (!alive || !rx) return;
            setReactionBursts((prev) => [...prev.slice(-6), rx]);
            setTimeout(() => {
              setReactionBursts((prev) => prev.filter((item) => item.id !== rx.id));
            }, 1900);
          },
          onClosed: () => {
            if (!alive) return;
            const liveCtx = latestPartyCtxRef.current;
            clearStoredPartyCreds(activePartyCode);
            setPartyBanner("Host ended the Watch Party. Continuing in solo mode.");
            setPartyRoom(null);
            liveCtx.syncDeepLink(liveCtx.activeProvider.id, liveCtx.currentSeason, liveCtx.currentEpisode, true, "");
          },
        });
      })
      .catch((err) => {
        if (!alive) return;
        const liveCtx = latestPartyCtxRef.current;
        setPartyBanner(err.message || "Watch Party not found or expired.");
        liveCtx.syncDeepLink(liveCtx.activeProvider.id, liveCtx.currentSeason, liveCtx.currentEpisode, true, "");
      });

    return () => {
      alive = false;
      if (stopSse) stopSse();
    };
  }, [activePartyCode, sendProviderResume]);

  // Smooth live clock & 3-2-1 countdown timer while inside Watch Party
  useEffect(() => {
    if (!partyRoom?.playback) {
      setPartyLiveSec(0);
      setCountdownSec(0);
      setCountdownGo(false);
      return undefined;
    }
    const tick = () => {
      const pb = partyRoom.playback;
      const offset = partyOffsetMsRef.current;
      const nowServer = Date.now() + offset;
      setPartyLiveSec(computeLivePlaybackSec(pb, offset));
      if (pb.status === "countdown" && pb.countdownTargetMs) {
        prevCountdownTargetRef.current = pb.countdownTargetMs;
        const remMs = pb.countdownTargetMs - nowServer;
        if (remMs > 0) {
          setCountdownSec(Math.min(5, Math.ceil(remMs / 1000)));
        } else {
          setCountdownSec(0);
          const targetMs = pb.countdownTargetMs;
          const startPos = Number(pb.positionSec) || 0;
          prevCountdownTargetRef.current = 0;
          setPartyRoom((prev) => {
            if (!prev?.playback || prev.playback.status !== "countdown") return prev;
            return {
              ...prev,
              playback: {
                ...prev.playback,
                status: "playing",
                positionSec: startPos,
                anchorEpochMs: targetMs,
                countdownTargetMs: 0,
              },
            };
          });
          setCountdownGo(true);
          if (countdownGoTimerRef.current) clearTimeout(countdownGoTimerRef.current);
          countdownGoTimerRef.current = setTimeout(() => setCountdownGo(false), 1200);
          const prov = latestPartyCtxRef.current.activeProvider;
          if (partyRoleRef.current !== "admin" && prov?.resumeMessage) {
            sendProviderResume(prov, startPos);
          }
        }
      } else {
        setCountdownSec(0);
        if (pb.status !== "playing" && prevCountdownTargetRef.current > 0) {
          prevCountdownTargetRef.current = 0;
          setCountdownGo(false);
        }
      }
    };
    tick();
    const id = setInterval(tick, 200);
    return () => clearInterval(id);
  }, [partyRoom?.playback, partyOffsetMs, sendProviderResume]);

  const isPartyActive = Boolean(activePartyCode && partyRoom && !partyRoom.closed);
  const isPartyAdmin = Boolean(isPartyActive && partyRole === "admin");

  useEffect(() => {
    document.body.classList.toggle("is-party-active", isPartyActive);
    return () => document.body.classList.remove("is-party-active");
  }, [isPartyActive]);

  async function handleStartWatchTogether() {
    if (partyBusy) return;
    setPartyBusy(true);
    try {
      const syncServerId = getPreferredSyncProviderId(activeProvider.id);
      const switchedToSync = syncServerId !== activeProvider.id;
      const startPos = !switchedToSync && localPlayerSecRef.current.ts > 0
        ? Math.floor(localPlayerSecRef.current.sec)
        : 0;
      const res = await createPartyRoom({
        media: {
          type,
          tmdbId: String(tmdbId),
          title: details?.title || `Title #${tmdbId}`,
          year: details?.year || "",
          poster: details?.poster || "",
          still: details?.still || "",
          season: currentSeason || 1,
          episode: currentEpisode || 1,
          serverId: syncServerId,
        },
      });
      if (startPos > 0) {
        controlPartyRoom({
          code: res.room.code,
          action: "sync",
          data: { positionSec: startPos, status: "paused" },
        }).catch(() => {});
      }
      if (switchedToSync) {
        const nextProv = getProvider(syncServerId);
        setSelectedServerId(syncServerId);
        setUserPinnedServer(true);
        setPartyBanner(`Room ${res.room.code} ready on ${nextProv?.name || syncServerId} — Sync 3-2-1 & Resync now jump guests to your time.`);
      } else {
        setPartyBanner(`Watch Party created! Share code ${res.room.code} with friends.`);
      }
      syncDeepLink(syncServerId, currentSeason, currentEpisode, true, res.room.code);
    } catch (err) {
      setPartyBanner(err.message || "Could not start Watch Party.");
    } finally {
      setPartyBusy(false);
    }
  }

  async function handleEnableAutoSync() {
    const syncId = getPreferredSyncProviderId("");
    const syncProv = getProvider(syncId);
    const curSec = localPlayerSecRef.current.ts > 0
      ? Math.floor(localPlayerSecRef.current.sec)
      : Math.floor(partyLiveSec);
    setSelectedServerId(syncId);
    setUserPinnedServer(true);
    setAutoNotice("");
    if (curSec >= 1 && syncProv?.startAtParam) {
      setEmbedStartAtSec(curSec);
    } else if (curSec >= 1 && syncProv?.resumeMessage) {
      pendingResumeSecRef.current = curSec;
    }
    syncDeepLink(syncId, currentSeason, currentEpisode, true, activePartyCode);
    setPartyBanner(`Switched room to ${syncProv?.name || syncId} for automatic Sync 3-2-1 & Resync timestamp jumps.`);
    if (activePartyCode && isPartyAdmin) {
      await controlPartyRoom({
        code: activePartyCode,
        action: "switch_server",
        data: { serverId: syncId, positionSec: curSec },
      }).catch(() => {});
    }
  }

  async function handlePartyControl(action, data = {}) {
    if (!activePartyCode || partyBusy) return;
    const payloadData = { ...data };
    const local = localPlayerSecRef.current;
    const hasLocal = local.ts > 0 && Number.isFinite(local.sec) && local.sec >= 0;

    if (
      (action === "play" || action === "pause" || action === "countdown") &&
      payloadData.positionSec === undefined &&
      hasLocal
    ) {
      payloadData.positionSec = Math.floor(local.sec);
    }

    if (action === "nudge" && hasLocal) {
      payloadData.positionSec = Math.max(0, Math.floor(local.sec + (Number(payloadData.deltaSec) || 0)));
    }

    setPartyBusy(true);
    const t0 = Date.now();
    try {
      const res = await controlPartyRoom({ code: activePartyCode, action, data: payloadData });
      const t1 = Date.now();
      if (action === "end_room") {
        clearStoredPartyCreds(activePartyCode);
        setPartyRoom(null);
        setSwitcherOpen(false);
        setPartyBanner("Watch Party ended.");
        syncDeepLink(activeProvider.id, currentSeason, currentEpisode, true, "");
      } else if (res?.room) {
        if (res.room.serverTimeMs) {
          const offset = res.room.serverTimeMs - Math.round((t0 + t1) / 2);
          setPartyOffsetMs(offset);
          partyOffsetMsRef.current = offset;
        }
        lastAppliedSyncNonceRef.current = Number(res.room.playback?.syncNonce || 0);
        setPartyRoom(res.room);
        if (action === "seek" || action === "nudge") {
          const nextPos = Math.max(0, Math.floor(Number(res.room.playback?.positionSec) || 0));
          setPartyBanner(`Synced room to ${formatPartyClock(nextPos)}.`);
          if (activeProvider.startAtParam) {
            setEmbedStartAtSec(nextPos);
            setReloadNonce((n) => n + 1);
          } else if (activeProvider.resumeMessage) {
            sendProviderResume(activeProvider, nextPos);
          }
        } else if (action === "countdown") {
          const syncPos = Math.max(0, Math.floor(Number(res.room.playback?.positionSec) || 0));
          setPartyBanner(`Starting everyone at ${formatPartyClock(syncPos)} in 3-2-1…`);
        }
      }
    } catch (err) {
      setPartyBanner(err.message || "Action failed.");
    } finally {
      setPartyBusy(false);
    }
  }

  async function handleResync() {
    if (!activePartyCode || resyncState === "syncing") return;
    setResyncState("syncing");
    try {
      const { room, offsetMs } = await fetchPartyStateSynced(activePartyCode);
      setPartyOffsetMs(offsetMs);
      partyOffsetMsRef.current = offsetMs;
      setPartyRoom(room);

      if (room.closed) {
        clearStoredPartyCreds(activePartyCode);
        setPartyRoom(null);
        setPartyBanner("Host ended the Watch Party. Continuing in solo mode.");
        syncDeepLink(activeProvider.id, currentSeason, currentEpisode, true, "");
        setResyncState("idle");
        return;
      }

      const m = room.media || {};
      const liveCtx = latestPartyCtxRef.current;
      const diffTitle = m.tmdbId && (String(m.tmdbId) !== String(liveCtx.tmdbId) || m.type !== liveCtx.type);
      const diffEp = m.type === "tv" && (Number(m.season) !== Number(liveCtx.currentSeason) || Number(m.episode) !== Number(liveCtx.currentEpisode));
      const targetProvider = (m.serverId && getProvider(m.serverId)) || liveCtx.activeProvider;
      const serverChanged = Boolean(m.serverId && m.serverId !== liveCtx.selectedServerId && getProvider(m.serverId));
      const targetSec = Math.floor(computeLivePlaybackSec(room.playback, offsetMs));
      const statusLabel = room.playback?.status === "playing"
        ? "Live"
        : room.playback?.status === "countdown"
          ? "Starting"
          : "Paused";

      if (diffTitle || diffEp) {
        setEmbedStartAtSec(targetProvider?.startAtParam && targetSec >= 1 ? targetSec : 0);
        if (targetProvider?.resumeMessage && targetSec >= 1) {
          pendingResumeSecRef.current = targetSec;
        }
        setPartyBanner(`Realigned to ${m.title || "room title"} at ${formatPartyClock(targetSec)} (${statusLabel}).`);
        navigate(watchPathForRoom(room), { replace: true, scroll: false });
      } else {
        if (serverChanged) {
          setSelectedServerId(targetProvider.id);
          setUserPinnedServer(true);
          liveCtx.syncDeepLink(targetProvider.id, liveCtx.currentSeason, liveCtx.currentEpisode, true, activePartyCode);
        }

        if (targetProvider?.startAtParam) {
          setEmbedStartAtSec(targetSec);
          setAutoNotice("");
          setReloadNonce((n) => n + 1);
          setPartyBanner(`Synced to ${formatPartyClock(targetSec)} (${statusLabel}) on ${targetProvider.name}.`);
        } else if (targetProvider?.resumeMessage) {
          if (serverChanged) {
            pendingResumeSecRef.current = targetSec;
          } else {
            const sent = sendProviderResume(targetProvider, targetSec);
            if (!sent) {
              pendingResumeSecRef.current = targetSec;
              setReloadNonce((n) => n + 1);
            }
          }
          setPartyBanner(`Synced to ${formatPartyClock(targetSec)} (${statusLabel}) on ${targetProvider.name}.`);
        } else if (targetSec < 5) {
          setAutoNotice("");
          setReloadNonce((n) => n + 1);
          setPartyBanner(`Synced to ${formatPartyClock(targetSec)} (${statusLabel}).`);
        } else {
          setPartyBanner(
            `Clock synced to ${formatPartyClock(targetSec)} (${statusLabel}). ${targetProvider.name} doesn't support automatic time jumps — scrub to ${formatPartyClock(targetSec)}, or ask the host to switch to Ryze.`
          );
        }
      }

      setResyncState("done");
      if (resyncTimerRef.current) clearTimeout(resyncTimerRef.current);
      resyncTimerRef.current = setTimeout(() => setResyncState("idle"), 2000);
    } catch (err) {
      setResyncState("idle");
      setPartyBanner(err.message || "Could not reach room to resync.");
    }
  }

  async function handlePartyPickTitle(item) {
    if (!item?.tmdbId || !activePartyCode) return;
    setSwitcherOpen(false);
    await handlePartyControl("switch_media", {
      type: item.type === "tv" ? "tv" : "movie",
      tmdbId: String(item.tmdbId),
      title: item.title,
      year: item.year || "",
      poster: item.poster || "",
      still: item.still || "",
      season: 1,
      episode: 1,
      serverId: activeProvider.id,
    });
  }

  async function handleLeaveParty() {
    if (!activePartyCode) return;
    await leavePartyRoom(activePartyCode);
    setPartyRoom(null);
    setPartyBanner("Left Watch Party.");
    syncDeepLink(activeProvider.id, currentSeason, currentEpisode, true, "");
  }

  const handleToggleChat = useCallback(() => {
    setChatOpen((prev) => {
      const next = !prev;
      if (next) setUnreadChatCount(0);
      return next;
    });
  }, []);

  async function handleCopyParty(kind) {
    if (!partyRoom?.code) return;
    const text = kind === "code"
      ? partyRoom.code
      : `${location.origin}/party/${encodeURIComponent(partyRoom.code)}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKind(kind);
      setTimeout(() => setCopiedKind(""), 1800);
    } catch {
      setPartyBanner(text);
    }
  }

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

  useEffect(() => {
    if (!details) return;
    setActiveChatMovie({
      tmdbId: details.tmdbId,
      type,
      title: details.title,
      year: details.year,
      rating: details.rating,
      poster: details.poster || "",
      genres: details.genres || [],
      plot: details.plot || "",
      season: currentSeason,
      episode: currentEpisode,
      episodeName: activeEpisodeMeta?.name || ""
    });
  }, [details, type, currentSeason, currentEpisode, activeEpisodeMeta]);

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
              disabled=${isPartyActive && !isPartyAdmin}
              title=${isPartyActive && !isPartyAdmin ? "Server is controlled by the Watch Party host" : "Choose streaming server"}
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
                          ${isProviderSyncCapable(provider) ? html`<span class="sync-tag">Sync</span>` : null}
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
            disabled=${probeState === "checking" || (isPartyActive && !isPartyAdmin)}
            title=${isPartyActive && !isPartyAdmin ? "Controlled by Watch Party host" : "Check all 13 providers and pick the best working stream"}
          >
            ${probeState === "checking" ? "Checking…" : "Auto-pick"}
          </button>

          ${!isPartyActive ? html`
            <button
              type="button"
              class="solid-button"
              disabled=${partyBusy}
              onClick=${handleStartWatchTogether}
              title="Start a Watch Together room and get a permanent join code"
            >
              ${partyBusy ? "Creating room…" : "Watch Together"}
            </button>
          ` : null}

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
              rating: details?.rating,
              poster: details?.poster || "",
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

          ${(!isPartyActive || isPartyAdmin) ? html`
            <button type="button" class="solid-button" onClick=${handleNextServer} title=${`Switch to ${nextProvider?.name} (N)`}>
              Next server
            </button>
          ` : null}
        </div>
      </div>

      ${partyBanner ? html`
        <div class="party-banner" role="status">
          <span>${partyBanner}</span>
          <button type="button" class="text-button" onClick=${() => setPartyBanner("")}>Dismiss</button>
        </div>
      ` : null}

      ${isPartyActive ? html`
        <${PartyControlStrip}
          room=${partyRoom}
          isAdmin=${isPartyAdmin}
          liveSec=${partyLiveSec}
          countdownSec=${countdownSec}
          countdownGo=${countdownGo}
          controlBusy=${partyBusy}
          resyncState=${resyncState}
          syncCapable=${isProviderSyncCapable(activeProvider)}
          hostTimeTracked=${hostTimeTracked || Boolean(partyRoom?.playback?.hostReportedAtMs)}
          copiedKind=${copiedKind}
          chatOpen=${chatOpen}
          unreadCount=${unreadChatCount}
          onToggleChat=${handleToggleChat}
          onCopyCode=${() => handleCopyParty("code")}
          onCopyInvite=${() => handleCopyParty("link")}
          onControl=${handlePartyControl}
          onResync=${handleResync}
          onEnableAutoSync=${handleEnableAutoSync}
          onOpenTitleSwitcher=${() => setSwitcherOpen(true)}
          onLeave=${handleLeaveParty}
        />
      ` : null}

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

      <div class=${"watch-stage-row" + (isPartyActive ? (" has-party" + (!chatOpen ? " is-chat-collapsed" : "")) : "")}>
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

            ${(countdownSec > 0 || countdownGo) ? html`
              <div class=${"party-countdown-overlay" + (countdownGo && countdownSec === 0 ? " is-go" : "")} aria-live="assertive">
                <span class="party-countdown-label">${countdownSec > 0 ? "Sync Start In" : "Everyone Press Play"}</span>
                <strong>${countdownSec > 0 ? countdownSec : "GO!"}</strong>
              </div>
            ` : null}

            ${reactionBursts.length ? html`
              <div class="party-reaction-stage" aria-hidden="true">
                ${reactionBursts.map((rx) => html`
                  <span key=${rx.id} class="party-reaction-float">
                    <span class="party-rx-emoji">${rx.emoji}</span>
                    <span class="party-rx-name">${rx.name}</span>
                  </span>
                `)}
              </div>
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

      ${isPartyActive ? html`
        <${PartyChatSidebar} room=${partyRoom} myMemberId=${partyMemberId} isOpen=${chatOpen} />
      ` : null}
      </div>

      <${PartyTitleSwitcherModal}
        open=${switcherOpen}
        busy=${partyBusy}
        onClose=${() => setSwitcherOpen(false)}
        onPickTitle=${handlePartyPickTitle}
      />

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
                disabled=${isPartyActive && !isPartyAdmin}
                onChange=${(e) => goToEpisode(Number(e.currentTarget.value), 1)}
              >
                ${seasonsList.map((s) => html`
                  <option key=${s.season} value=${s.season}>${s.name || `Season ${s.season}`}</option>
                `)}
              </select>
              <button
                type="button"
                class="tone-button"
                disabled=${currentEpisode <= 1 || (isPartyActive && !isPartyAdmin)}
                onClick=${() => goToEpisode(currentSeason, currentEpisode - 1)}
              >
                Prev ep
              </button>
              <button
                type="button"
                class="tone-button"
                disabled=${currentEpisode >= maxEpisodeInSeason || (isPartyActive && !isPartyAdmin)}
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
                  disabled=${isPartyActive && !isPartyAdmin}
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
