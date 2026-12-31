import { html, useState, useEffect, useRef, useCallback } from "../ui.js";
import { subscribeChat, openCinemaChat, closeCinemaChat } from "../chatBus.js";
import { runLocalBrowserChat, saveLocalBrowserFeedback } from "../localChatbot.js?v=2";
import { navigate } from "../router.js";

const STARTERS_BY_MODE = {
  recommend: {
    home: [
      "Mind-bending sci-fi for tonight",
      "Got any movies with aliens?",
      "Cozy feel-good film after a long day",
      "Hidden gem rated 8+ I probably missed"
    ],
    film: [
      "Movies with this exact same vibe",
      "A darker, tenser pick like this",
      "Show me 90s thrillers rated 8+",
      "Clever heist movies with big twists"
    ]
  },
  discuss: {
    home: [
      "Unpack Inception without spoilers",
      "Compare Interstellar and Arrival on time",
      "Tell me about the cast of Dune: Part Two",
      "What makes Parasite such a tight script?"
    ],
    film: [
      "Give me a spoiler-free recap of the setup",
      "Who directed this and who's in the cast?",
      "What themes stand out so far?",
      "How does this compare to similar films?"
    ]
  },
  debate: {
    home: [
      "Hot take: Blade Runner 2049 beats the original",
      "Was Paul Atreides a hero or villain?",
      "Spot a plot hole in a famous heist movie",
      "Convince me slow-burn thrillers are worth it"
    ],
    film: [
      "Did the ending actually earn its payoff?",
      "Spot any plot holes people overlook here",
      "Defend the antagonist's point of view",
      "Hot take — was this overhyped or timeless?"
    ]
  }
};

const MODES = [
  { id: "recommend", label: "Recommend" },
  { id: "discuss", label: "Discuss" },
  { id: "debate", label: "Debate" }
];

function readSession(key, fallback) {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeSession(key, value) {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

function normalizePosterSrc(poster) {
  const p = String(poster || "").trim();
  if (!p) return "";
  if (/^https?:\/\//i.test(p) || p.startsWith("/")) return p;
  return `/${p}`;
}

function OrbitalCore({ active = false, compact = false, idSuffix = "panel" }) {
  const ringGradId = `orb-ring-${idSuffix}`;
  const irisGradId = `orb-iris-${idSuffix}`;
  const cls = `orb-core-svg${active ? " is-active" : ""}${compact ? " is-compact" : ""}`;
  return html`
    <svg class=${cls} viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <linearGradient id=${ringGradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" style="stop-color: var(--signal);" />
          <stop offset="55%" style="stop-color: var(--brand-hi);" />
          <stop offset="100%" style="stop-color: var(--brand-deep);" />
        </linearGradient>
        <radialGradient id=${irisGradId} cx="38%" cy="32%" r="68%">
          <stop offset="0%" style="stop-color: #ffffff; stop-opacity: 0.92;" />
          <stop offset="28%" style="stop-color: var(--signal); stop-opacity: 0.95;" />
          <stop offset="68%" style="stop-color: var(--brand); stop-opacity: 0.92;" />
          <stop offset="100%" style="stop-color: #09090d; stop-opacity: 1;" />
        </radialGradient>
      </defs>

      <!-- Outer calibrated telemetry ring -->
      <g class="orb-ring-outer">
        <circle cx="32" cy="32" r="28" fill="none" stroke="currentColor" stroke-opacity="0.22" stroke-width="1.5" />
        <path d="M32 4 A28 28 0 0 1 56 18" fill="none" stroke=${`url(#${ringGradId})`} stroke-width="2.4" stroke-linecap="round" />
        <path d="M32 60 A28 28 0 0 1 8 46" fill="none" stroke=${`url(#${ringGradId})`} stroke-width="2.4" stroke-linecap="round" />
        <circle cx="32" cy="4" r="2" style="fill: var(--signal);" />
      </g>

      <!-- Inner counter-rotating reticle -->
      <g class="orb-ring-inner">
        <circle cx="32" cy="32" r="20.5" fill="none" stroke="currentColor" stroke-opacity="0.32" stroke-width="1.2" stroke-dasharray="5 6" />
        <line x1="32" y1="8.5" x2="32" y2="12.5" style="stroke: var(--signal);" stroke-width="1.6" stroke-linecap="round" />
        <line x1="32" y1="51.5" x2="32" y2="55.5" style="stroke: var(--signal);" stroke-width="1.6" stroke-linecap="round" />
      </g>

      <!-- Dark recessed optical socket -->
      <circle cx="32" cy="32" r="15.5" fill="#0b0b10" stroke="rgb(255 255 255 / 18%)" stroke-width="1" />

      <!-- Reactive cursor-tracking iris -->
      <g class="orb-iris">
        <circle cx="32" cy="32" r="10.2" fill=${`url(#${irisGradId})`} />
        <circle cx="32" cy="32" r="4.1" fill="#09090d" />
        <circle cx="29.4" cy="29.2" r="2.1" fill="#ffffff" fill-opacity="0.88" />
      </g>
    </svg>
  `;
}

function SpoilerChip({ text, defaultRevealed = false }) {
  const [revealed, setRevealed] = useState(defaultRevealed);
  useEffect(() => {
    if (defaultRevealed) setRevealed(true);
  }, [defaultRevealed]);

  if (revealed) {
    return html`<span class="chat-spoiler is-revealed">${text}</span>`;
  }
  return html`
    <button
      type="button"
      class="chat-spoiler"
      onClick=${() => setRevealed(true)}
      aria-label="Reveal hidden spoiler"
      title="Tap to reveal spoiler"
    >
      <span class="chat-spoiler-blur" aria-hidden="true">${text}</span>
      <span class="chat-spoiler-label">Spoiler · tap</span>
    </button>
  `;
}

function renderInline(line, spoilerFree, keyPrefix) {
  const parts = [];
  const regex = /(\|\|[^|]+\|\||\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match;
  let idx = 0;

  while ((match = regex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      parts.push(line.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("||") && token.endsWith("||")) {
      parts.push(html`<${SpoilerChip} key=${`${keyPrefix}-s-${idx}`} text=${token.slice(2, -2)} defaultRevealed=${!spoilerFree} />`);
    } else if (token.startsWith("**") && token.endsWith("**")) {
      parts.push(html`<strong key=${`${keyPrefix}-b-${idx}`}>${token.slice(2, -2)}</strong>`);
    } else if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(html`<code key=${`${keyPrefix}-c-${idx}`} class="chat-inline-code">${token.slice(1, -1)}</code>`);
    } else if (token.startsWith("*") && token.endsWith("*")) {
      parts.push(html`<em key=${`${keyPrefix}-i-${idx}`}>${token.slice(1, -1)}</em>`);
    } else {
      parts.push(token);
    }
    lastIndex = regex.lastIndex;
    idx += 1;
  }
  if (lastIndex < line.length) {
    parts.push(line.slice(lastIndex));
  }
  return parts;
}

function RichMessage({ text, spoilerFree }) {
  const lines = String(text || "").split("\n");
  const blocks = [];
  let listItems = [];

  const flushList = (key) => {
    if (!listItems.length) return;
    blocks.push(html`<ul key=${`ul-${key}`} class="chat-md-list">${listItems}</ul>`);
    listItems = [];
  };

  lines.forEach((rawLine, i) => {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushList(i);
      return;
    }
    const bulletMatch = trimmed.match(/^(?:[-*•]|\d+\.)\s+(.*)$/);
    if (bulletMatch) {
      listItems.push(html`<li key=${`li-${i}`}>${renderInline(bulletMatch[1], spoilerFree, `li-${i}`)}</li>`);
      return;
    }
    flushList(i);
    blocks.push(html`<p key=${`p-${i}`} class="chat-md-p">${renderInline(trimmed, spoilerFree, `p-${i}`)}</p>`);
  });
  flushList("end");

  return html`<div class="chat-md">${blocks}</div>`;
}

export function ChatCompanion() {
  const [chatState, setChatState] = useState({ open: false, activeMovie: null });
  const [chatMode, setChatMode] = useState(() => readSession("mmb.chat.mode", "discuss"));
  const [spoilerFree, setSpoilerFree] = useState(() => readSession("mmb.chat.spoilerFree", true));
  const [expanded, setExpanded] = useState(() => readSession("mmb.chat.expanded", false));
  const [focusLocked, setFocusLocked] = useState(true);
  const [modelName, setModelName] = useState("deep");

  const contextKey = chatState.activeMovie?.tmdbId && focusLocked
    ? `${chatState.activeMovie.type || "movie"}:${chatState.activeMovie.tmdbId}`
    : "home";
  const [messages, setMessages] = useState(() => readSession(`mmb.chat.log.${contextKey}`, []));
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [listening, setListening] = useState(false);
  const [copiedId, setCopiedId] = useState(null);
  const [feedbackMap, setFeedbackMap] = useState({});
  const [statusNote, setStatusNote] = useState("");
  const [botMeta, setBotMeta] = useState({
    botFeeling: "Online · Ready",
    activeTitle: "",
    activePoster: "",
    webScraped: false,
    sourceLabel: "",
    sourceUrl: ""
  });

  const listRef = useRef(null);
  const inputRef = useRef(null);
  const panelRef = useRef(null);
  const abortRef = useRef(null);
  const recogRef = useRef(null);
  const prevContextKeyRef = useRef(contextKey);
  const hasSpeech = typeof window !== "undefined" && Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);

  useEffect(() => subscribeChat(setChatState), []);

  // Smart default mode when opening on home vs film
  useEffect(() => {
    if (chatState.activeMovie?.title) {
      setFocusLocked(true);
    } else if (chatMode === "discuss") {
      // keep user choice, no forced flip
    }
  }, [chatState.activeMovie?.tmdbId, chatState.activeMovie?.type]);

  useEffect(() => { writeSession("mmb.chat.mode", chatMode); }, [chatMode]);
  useEffect(() => { writeSession("mmb.chat.spoilerFree", spoilerFree); }, [spoilerFree]);
  useEffect(() => { writeSession("mmb.chat.expanded", expanded); }, [expanded]);

  useEffect(() => {
    if (prevContextKeyRef.current === contextKey) return;
    prevContextKeyRef.current = contextKey;
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
    setMessages(readSession(`mmb.chat.log.${contextKey}`, []));
    setStatusNote("");
    setBotMeta({
      botFeeling: "Online · Ready",
      activeTitle: "",
      activePoster: "",
      webScraped: false,
      sourceLabel: "",
      sourceUrl: ""
    });
  }, [contextKey]);

  useEffect(() => {
    if (!streaming) writeSession(`mmb.chat.log.${contextKey}`, messages.slice(-28));
  }, [contextKey, messages, streaming]);

  useEffect(() => {
    if (chatState.open) {
      setTimeout(() => inputRef.current?.focus(), 70);
    }
  }, [chatState.open]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, streaming]);

  useEffect(() => {
    const ta = inputRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(112, Math.max(40, ta.scrollHeight))}px`;
  }, [input]);

  // Escape closes panel
  useEffect(() => {
    if (!chatState.open) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeCinemaChat();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [chatState.open]);

  const sendMessage = useCallback(async (overrideText = null, forceWeb = false, reuseHistory = null) => {
    const text = String(overrideText ?? input).trim();
    if (!text || streaming) return;

    if (overrideText === null) setInput("");
    setStatusNote("");
    const userMsgId = `u-${Date.now()}`;
    const botMsgId = `b-${Date.now() + 1}`;
    const activeMoviePayload = focusLocked ? (chatState.activeMovie || {}) : {};

    const priorHistory = (reuseHistory || messages).slice(-8).map((m) => ({
      role: m.role,
      content: m.content
    }));

    setMessages((prev) => [
      ...prev,
      { id: userMsgId, role: "user", content: text },
      { id: botMsgId, role: "assistant", content: "", userPrompt: text, emotion: "", intent: "", spoilerFree }
    ]);
    setStreaming(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const hasBackendChat = Boolean(window.__APP_CONFIG__?.hasChatApi);
      if (!hasBackendChat) {
        const localRes = await runLocalBrowserChat(
          text,
          activeMoviePayload.title ? activeMoviePayload : null,
          priorHistory,
          forceWeb,
          { mode: chatMode, spoilerFree }
        );
        setBotMeta({
          botFeeling: localRes.meta.botFeeling || "Online · Ready",
          activeTitle: localRes.meta.activeTitle || "",
          activePoster: localRes.meta.activePoster || "",
          webScraped: Boolean(localRes.meta.webScraped),
          sourceLabel: localRes.meta.sourceLabel || "",
          sourceUrl: localRes.meta.sourceUrl || ""
        });
        setMessages((prev) => prev.map((m) => (
          m.id === botMsgId
            ? {
                ...m,
                content: localRes.reply,
                emotion: localRes.meta.emotion,
                intent: localRes.meta.intent,
                sourceLabel: localRes.meta.sourceLabel,
                spoilerFree: Boolean(localRes.meta.spoilerFree),
                recommendations: Array.isArray(localRes.meta.recommendations) ? localRes.meta.recommendations : []
              }
            : m
        )));
        return;
      }

      const postChat = (csrf) => fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrf
        },
        signal: controller.signal,
        body: JSON.stringify({
          message: text,
          history: priorHistory,
          movie: activeMoviePayload,
          model: modelName,
          mode: chatMode,
          spoilerFree,
          forceWeb
        })
      });

      let res = await postChat(window.__APP_CONFIG__?.csrfToken || "");
      if (res.status === 403) {
        const s = await fetch("/api/auth/session").then((r) => r.json()).catch(() => null);
        if (s?.csrfToken) {
          if (window.__APP_CONFIG__) window.__APP_CONFIG__.csrfToken = s.csrfToken;
          res = await postChat(s.csrfToken);
        }
      }

      if (!res.ok || !res.body) throw new Error(`Chat server responded ${res.status}`);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let receivedText = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) continue;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr) continue;
          let ev;
          try { ev = JSON.parse(jsonStr); } catch { continue; }

          if (ev.type === "meta") {
            setBotMeta({
              botFeeling: ev.botFeeling || "Online · Ready",
              activeTitle: ev.activeTitle || "",
              activePoster: ev.activePoster || "",
              webScraped: Boolean(ev.webScraped),
              sourceLabel: ev.sourceLabel || "",
              sourceUrl: ev.sourceUrl || ""
            });
            setMessages((prev) => prev.map((m) => (
              m.id === botMsgId
                ? {
                    ...m,
                    emotion: ev.emotion,
                    intent: ev.intent,
                    botFeeling: ev.botFeeling,
                    spoilerFree: Boolean(ev.spoilerFree),
                    sourceLabel: ev.sourceLabel,
                    recommendations: Array.isArray(ev.recommendations) ? ev.recommendations : []
                  }
                : m
            )));
          } else if (ev.type === "delta" && ev.text) {
            receivedText += ev.text;
            setMessages((prev) => prev.map((m) => (
              m.id === botMsgId ? { ...m, content: m.content + ev.text } : m
            )));
          }
        }
      }
      if (!receivedText.trim()) throw new Error("Empty companion stream");
    } catch (err) {
      if (err.name !== "AbortError") {
        try {
          const fallback = await runLocalBrowserChat(
            text,
            activeMoviePayload.title ? activeMoviePayload : null,
            priorHistory,
            forceWeb,
            { mode: chatMode, spoilerFree }
          );
          setBotMeta({
            botFeeling: fallback.meta.botFeeling || "Online · Ready",
            activeTitle: fallback.meta.activeTitle || "",
            activePoster: fallback.meta.activePoster || "",
            webScraped: Boolean(fallback.meta.webScraped),
            sourceLabel: fallback.meta.sourceLabel || "",
            sourceUrl: fallback.meta.sourceUrl || ""
          });
          setMessages((prev) => prev.map((m) => (
            m.id === botMsgId
              ? {
                  ...m,
                  content: fallback.reply,
                  emotion: fallback.meta.emotion,
                  intent: fallback.meta.intent,
                  spoilerFree: Boolean(fallback.meta.spoilerFree),
                  sourceLabel: fallback.meta.sourceLabel,
                  recommendations: Array.isArray(fallback.meta.recommendations) ? fallback.meta.recommendations : []
                }
              : m
          )));
        } catch {
          setMessages((prev) => prev.map((m) => (
            m.id === botMsgId
              ? { ...m, content: "Signal interrupted. Try again or pivot to another title." }
              : m
          )));
        }
      }
    } finally {
      abortRef.current = null;
      setStreaming(false);
    }
  }, [input, streaming, messages, chatState.activeMovie, focusLocked, modelName, chatMode, spoilerFree]);

  const handleRegenerate = (msg, forceWeb = false) => {
    if (!msg.userPrompt || streaming) return;
    const idx = messages.findIndex((m) => m.id === msg.id);
    const trimmed = idx > 1 ? messages.slice(0, idx - 1) : [];
    setMessages(trimmed);
    setTimeout(() => sendMessage(msg.userPrompt, forceWeb, trimmed), 0);
  };

  const handleFeedback = async (msg, rating) => {
    if (!msg.userPrompt || feedbackMap[msg.id] === rating) return;
    setFeedbackMap((prev) => ({ ...prev, [msg.id]: rating }));
    const payload = {
      userText: msg.userPrompt,
      emotion: msg.emotion || "",
      intent: msg.intent || "",
      rating
    };
    try {
      const hasApi = Boolean(window.__APP_CONFIG__?.hasChatApi);
      if (hasApi) {
        const res = await fetch("/api/chat/feedback", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": window.__APP_CONFIG__?.csrfToken || ""
          },
          body: JSON.stringify(payload)
        });
        if (!res.ok) saveLocalBrowserFeedback(payload);
      } else {
        saveLocalBrowserFeedback(payload);
      }
      setStatusNote(rating === "up" ? "Feedback logged — thanks!" : "Noted — I'll aim sharper next time.");
      setTimeout(() => setStatusNote(""), 2200);
    } catch {
      saveLocalBrowserFeedback(payload);
    }
  };

  const toggleVoice = () => {
    if (!hasSpeech) return;
    if (listening && recogRef.current) {
      recogRef.current.stop();
      setListening(false);
      return;
    }
    try {
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      const rec = new SpeechRec();
      rec.lang = "en-US";
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      rec.onresult = (e) => {
        const transcript = e.results?.[0]?.[0]?.transcript || "";
        if (transcript) {
          setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
        }
      };
      rec.onerror = () => setListening(false);
      rec.onend = () => setListening(false);
      recogRef.current = rec;
      setListening(true);
      rec.start();
    } catch {
      setListening(false);
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
    setStreaming(false);
  };

  const handleModeKeyDown = (e) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const curIdx = MODES.findIndex((m) => m.id === chatMode);
    let nextIdx = curIdx;
    if (e.key === "ArrowRight") nextIdx = (curIdx + 1) % MODES.length;
    else if (e.key === "ArrowLeft") nextIdx = (curIdx - 1 + MODES.length) % MODES.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = MODES.length - 1;
    setChatMode(MODES[nextIdx].id);
  };

  const handlePanelPointerMove = (e) => {
    const el = panelRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const nx = ((e.clientX - r.left) / Math.max(1, r.width) - 0.5) * 2;
    const ny = ((e.clientY - r.top) / Math.max(1, r.height) - 0.5) * 2;
    el.style.setProperty("--bot-look-x", nx.toFixed(3));
    el.style.setProperty("--bot-look-y", ny.toFixed(3));
  };

  const handlePanelPointerLeave = () => {
    panelRef.current?.style.removeProperty("--bot-look-x");
    panelRef.current?.style.removeProperty("--bot-look-y");
  };

  const copyReply = async (msg) => {
    try {
      await navigator.clipboard.writeText(msg.content);
      setCopiedId(msg.id);
      setTimeout(() => setCopiedId((cur) => (cur === msg.id ? null : cur)), 1400);
    } catch {
      // ignore clipboard errors
    }
  };

  const activeMovie = chatState.activeMovie;
  const focusTitle = focusLocked
    ? (botMeta.activeTitle || activeMovie?.title || "")
    : (botMeta.activeTitle || "");
  const focusPoster = normalizePosterSrc(
    focusLocked
      ? (botMeta.activePoster || activeMovie?.poster || "")
      : (botMeta.activePoster || "")
  );
  const episodeTag = focusLocked && activeMovie?.type === "tv" && activeMovie?.season
    ? `S${activeMovie.season}E${activeMovie.episode || 1}`
    : "";
  const starterBucket = STARTERS_BY_MODE[chatMode] || STARTERS_BY_MODE.discuss;
  const starters = focusLocked && activeMovie?.title ? starterBucket.film : starterBucket.home;
  const headerTitle = focusTitle
    ? `${focusTitle}${episodeTag ? ` · ${episodeTag}` : ""}`
    : "Cinema Companion";

  if (!chatState.open) {
    const fabText = activeMovie?.title ? activeMovie.title : "Film AI";
    return html`
      <button
        type="button"
        class="chat-fab"
        onClick=${() => openCinemaChat()}
        aria-label=${activeMovie?.title ? `Discuss ${activeMovie.title} with Cinema Companion` : "Open Cinema Companion"}
      >
        <span class="chat-fab-core">
          <${OrbitalCore} compact=${true} idSuffix="fab" />
        </span>
        <span class="chat-fab-copy">
          <span class="chat-fab-label od-truncate">${fabText}</span>
          <span class="chat-fab-sub">${activeMovie?.title ? "AI comms · open" : "Recommend · discuss"}</span>
        </span>
      </button>
    `;
  }

  return html`
    <aside
      ref=${panelRef}
      class=${"chat-companion-panel" + (expanded ? " is-expanded" : "")}
      aria-label="Cinema Companion console"
      onPointerMove=${handlePanelPointerMove}
      onPointerLeave=${handlePanelPointerLeave}
    >
      <header class="chat-panel-head">
        <div class="chat-head-top">
          <div class="chat-head-id">
            <span class=${"chat-core-wrap" + (streaming ? " is-active" : "")}>
              <${OrbitalCore} active=${streaming} idSuffix="head" />
            </span>
            <div class="chat-head-copy">
              <div class="chat-head-title-row">
                <span class=${"chat-live-dot" + (streaming ? " is-pulse" : "")} aria-hidden="true"></span>
                <h2 class="chat-panel-title od-truncate">${headerTitle}</h2>
              </div>
              <div class="chat-head-meta">
                <span class="chat-feeling-pill">${streaming ? "Analyzing…" : botMeta.botFeeling}</span>
                ${botMeta.webScraped && botMeta.sourceLabel ? html`
                  <span class="chat-source-pill" title=${botMeta.sourceLabel}>Intel synced</span>
                ` : null}
              </div>
            </div>
          </div>

          <div class="chat-head-controls">
            <button
              type="button"
              class="icon-button chat-head-btn chat-expand-btn"
              onClick=${() => setExpanded((v) => !v)}
              aria-label=${expanded ? "Dock chat panel" : "Expand chat panel"}
              title=${expanded ? "Dock width" : "Expand width"}
            >
              <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true">
                ${expanded
                  ? html`<path d="M9 3v6H3m12 12v-6h6M9 9 3 3m12 12 6 6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>`
                  : html`<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>`}
              </svg>
            </button>
            ${messages.length ? html`
              <button
                type="button"
                class="icon-button chat-head-btn"
                onClick=${() => { setMessages([]); setStatusNote(""); setFeedbackMap({}); }}
                title="New thread"
                aria-label="Clear conversation"
              >
                <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-reset"></use></svg>
              </button>
            ` : null}
            <button
              type="button"
              class="icon-button chat-head-btn"
              onClick=${closeCinemaChat}
              aria-label="Close Cinema Companion"
              title="Close (Esc)"
            >
              <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-x"></use></svg>
            </button>
          </div>
        </div>

        <div class="chat-control-rail">
          <div class="chat-mode-tabs" role="tablist" aria-label="Chat mode" onKeyDown=${handleModeKeyDown}>
            ${MODES.map((m) => html`
              <button
                key=${m.id}
                type="button"
                role="tab"
                aria-selected=${chatMode === m.id}
                tabIndex=${chatMode === m.id ? 0 : -1}
                class=${"chat-mode-tab" + (chatMode === m.id ? " is-active" : "")}
                onClick=${() => setChatMode(m.id)}
              >
                ${m.label}
              </button>
            `)}
          </div>

          <div class="chat-rail-right">
            <button
              type="button"
              class=${"chat-shield-btn" + (spoilerFree ? " is-safe" : " is-open")}
              onClick=${() => setSpoilerFree((v) => !v)}
              aria-pressed=${spoilerFree}
              title=${spoilerFree ? "Spoiler Shield ON — endings hidden" : "Spoilers unlocked — full ending breakdowns"}
            >
              <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-shield"></use></svg>
              <span>${spoilerFree ? "Safe" : "Spoilers"}</span>
            </button>

            ${window.__APP_CONFIG__?.hasChatApi ? html`
              <button
                type="button"
                class="chat-depth-btn"
                onClick=${() => setModelName((m) => (m === "deep" ? "fast" : "deep"))}
                title="Switch between deep breakdowns and fast concise replies"
                aria-label="Toggle reply depth"
              >
                ${modelName === "deep" ? "Deep" : "Fast"}
              </button>
            ` : null}
          </div>
        </div>
      </header>

      ${activeMovie?.title ? html`
        <div class="chat-focus-strip">
          ${focusPoster ? html`<img class="chat-focus-poster" src=${focusPoster} alt="" width="24" height="36" loading="lazy" />` : null}
          <div class="chat-focus-copy">
            <span class="chat-focus-eyebrow">${focusLocked ? "Locked onto screen" : "Free chat mode"}</span>
            <span class="chat-focus-title od-truncate">
              ${focusLocked ? `${activeMovie.title}${episodeTag ? ` · ${episodeTag}` : ""}` : "Ask about any movie or show"}
            </span>
          </div>
          <button
            type="button"
            class="chat-focus-toggle"
            onClick=${() => setFocusLocked((v) => !v)}
            title=${focusLocked ? "Switch to free chat about any title" : `Lock back onto ${activeMovie.title}`}
          >
            ${focusLocked ? "Any film" : "Lock film"}
          </button>
        </div>
      ` : null}

      <div class="chat-messages" ref=${listRef} role="log" aria-live="polite">
        ${!messages.length ? html`
          <div class="chat-empty">
            <p class="chat-empty-lead">
              ${chatMode === "recommend"
                ? "Name a mood, trope, decade, or rating floor — I'll pull real matches from the catalog and stay honest if none fit."
                : chatMode === "debate"
                  ? "Drop a hot take, ending critique, or plot hole. I'll spar back with story evidence."
                  : (focusLocked && activeMovie?.title
                      ? `Watching ${activeMovie.title}? Ask anything mid-watch — Spoiler Shield is ${spoilerFree ? "on" : "off"}.`
                      : "Ask about any movie, show, cast, or ending — or switch to Recommend for instant catalog picks.")}
            </p>
            <div class="chat-starters">
              ${starters.map((prompt) => html`
                <button
                  key=${prompt}
                  type="button"
                  class="chat-starter-chip"
                  onClick=${() => sendMessage(prompt)}
                >
                  <span>${prompt}</span>
                  <span class="chat-starter-arrow" aria-hidden="true">↗</span>
                </button>
              `)}
            </div>
          </div>
        ` : messages.map((msg) => html`
          <div key=${msg.id} class=${"chat-msg " + (msg.role === "user" ? "is-user" : "is-bot")}>
            <div class="chat-bubble">
              ${msg.role === "user"
                ? msg.content
                : (msg.content
                    ? html`<${RichMessage} text=${msg.content} spoilerFree=${spoilerFree} />`
                    : (streaming
                        ? html`<span class="chat-typing-dots" aria-label="Analyzing"><span></span><span></span><span></span></span>`
                        : ""))}
            </div>

            ${msg.role === "assistant" && msg.recommendations?.length && !streaming ? html`
              <div class="chat-rec-grid">
                ${msg.recommendations.map((rec) => {
                  const posterSrc = normalizePosterSrc(rec.poster);
                  const mediaType = rec.type === "tv" ? "tv" : "movie";
                  return html`
                    <div key=${`${mediaType}:${rec.tmdbId}`} class="chat-rec-card">
                      ${posterSrc
                        ? html`<img class="chat-rec-poster" src=${posterSrc} alt=${rec.title} width="44" height="66" loading="lazy" />`
                        : html`<div class="chat-rec-poster is-placeholder" aria-hidden="true"></div>`}
                      <div class="chat-rec-main">
                        <span class="chat-rec-title od-truncate">${rec.title}</span>
                        <span class="chat-rec-meta">
                          ${rec.year || ""}${rec.rating ? ` · ★ ${Number(rec.rating).toFixed(1)}` : ""}${rec.genres?.length ? ` · ${rec.genres.join(", ")}` : ""}
                        </span>
                        <div class="chat-rec-actions">
                          <button
                            type="button"
                            class="chat-rec-btn is-primary"
                            onClick=${() => navigate(`/watch/${mediaType}/${rec.tmdbId}`)}
                          >
                            Watch
                          </button>
                          <button
                            type="button"
                            class="chat-rec-btn"
                            onClick=${() => navigate(`/${mediaType}/${rec.tmdbId}`)}
                          >
                            Details
                          </button>
                        </div>
                      </div>
                    </div>
                  `;
                })}
              </div>
            ` : null}

            ${msg.role === "assistant" && msg.content && !streaming ? html`
              <div class="chat-msg-foot">
                <span class="chat-msg-src" title=${msg.sourceLabel || ""}>${msg.sourceLabel || ""}</span>
                <div class="chat-msg-actions">
                  <button type="button" class="chat-action-btn" onClick=${() => copyReply(msg)} title="Copy reply" aria-label="Copy reply">
                    ${copiedId === msg.id ? "Copied" : "Copy"}
                  </button>
                  <button type="button" class="chat-action-btn" onClick=${() => handleRegenerate(msg, false)} title="Regenerate reply" aria-label="Regenerate reply">
                    Retry
                  </button>
                  <button type="button" class="chat-action-btn" onClick=${() => handleRegenerate(msg, true)} title="Refresh live plot & trivia from the web" aria-label="Refresh web intel">
                    Web
                  </button>
                  <button
                    type="button"
                    class=${"chat-vote-btn" + (feedbackMap[msg.id] === "up" ? " is-active" : "")}
                    onClick=${() => handleFeedback(msg, "up")}
                    aria-label="Helpful reply"
                    title="Helpful"
                  >
                    <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11v9H4v-9h3Zm3 9h7.3a2 2 0 0 0 2-1.6l1.1-6.5A2 2 0 0 0 18.4 9H14l.6-3.2a2 2 0 0 0-2-2.4l-2.6 5.6V20Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>
                  </button>
                  <button
                    type="button"
                    class=${"chat-vote-btn" + (feedbackMap[msg.id] === "down" ? " is-active" : "")}
                    onClick=${() => handleFeedback(msg, "down")}
                    aria-label="Not helpful"
                    title="Needs work"
                  >
                    <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 13V4H4v9h3Zm3-9h7.3a2 2 0 0 1 2 1.6l1.1 6.5a2 2 0 0 1-2 2.4H14l.6 3.2a2 2 0 0 1-2 2.4L10 14.5V4Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>
                  </button>
                </div>
              </div>
            ` : null}
          </div>
        `)}
      </div>

      ${statusNote ? html`<div class="chat-status-strip">${statusNote}</div>` : null}

      <form
        class="chat-compose"
        onSubmit=${(e) => {
          e.preventDefault();
          sendMessage();
        }}
      >
        <div class="chat-input-well">
          <textarea
            ref=${inputRef}
            rows="1"
            class="chat-input"
            aria-label="Message Cinema Companion"
            value=${input}
            placeholder=${chatMode === "recommend"
              ? "Trope, mood, decade, or 8+ gem…"
              : (focusLocked && activeMovie?.title
                  ? `Ask about ${activeMovie.title} (Shift+Enter newline)…`
                  : "Ask about any movie, ending, or mood…")}
            onInput=${(e) => setInput(e.currentTarget.value)}
            onKeyDown=${(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                sendMessage();
              }
            }}
          />
          ${hasSpeech ? html`
            <button
              type="button"
              class=${"chat-mic-btn" + (listening ? " is-listening" : "")}
              onClick=${toggleVoice}
              aria-label=${listening ? "Stop voice input" : "Voice input"}
              title=${listening ? "Listening… tap to stop" : "Dictate message"}
            >
              <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="9" y="3" width="6" height="11" rx="3" fill="none" stroke="currentColor" stroke-width="1.9"/>
                <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3m-3 0h6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>
              </svg>
            </button>
          ` : null}
        </div>
        ${streaming ? html`
          <button type="button" class="tone-button chat-send-btn" onClick=${handleStop}>Stop</button>
        ` : html`
          <button type="submit" class="solid-button chat-send-btn" disabled=${!input.trim()}>Send</button>
        `}
      </form>
    </aside>
  `;
}
