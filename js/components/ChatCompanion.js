import { html, useState, useEffect, useRef, useCallback } from "../ui.js";
import { subscribeChat, openCinemaChat, closeCinemaChat } from "../chatBus.js";
import { runLocalBrowserChat } from "../localChatbot.js";
import { navigate } from "../router.js";

const HOME_STARTERS = [
  "Mind-bending sci-fi for tonight",
  "Something cozy and bittersweet after a long day",
  "High-tension thriller with a sharp twist",
  "Hidden gem rated 8+ I probably missed"
];

const FILM_STARTERS = [
  "Argue the ending with me — was it actually worth it?",
  "That ending honestly hit me emotionally.",
  "Wait, explain that final twist cleanly!",
  "Give me a movie matching this exact vibe."
];

const BOT_BLIPS = ["Popcorn ready!", "Ooh, good pick!", "Let's talk film!", "Roll credits!"];

function readChatSession(key) {
  try {
    const raw = sessionStorage.getItem(`mmb.chat.${key}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.slice(-24) : [];
  } catch {
    return [];
  }
}

function writeChatSession(key, msgs) {
  try {
    sessionStorage.setItem(`mmb.chat.${key}`, JSON.stringify(msgs.slice(-24)));
  } catch {
    // ignore storage quota errors
  }
}

function RobotMascot({ talking = false, excited = false, compact = false }) {
  const cls = `chat-robot-svg${talking ? " is-talking" : ""}${excited ? " is-excited" : ""}${compact ? " is-compact" : ""}`;
  return html`
    <svg class=${cls} viewBox="0 0 120 124" aria-hidden="true">
      <defs>
        <radialGradient id="bot-blue-grad" cx="35%" cy="28%" r="72%">
          <stop offset="0%" stop-color="#48dcff" />
          <stop offset="55%" stop-color="#13a6e8" />
          <stop offset="100%" stop-color="#0768a3" />
        </radialGradient>
        <linearGradient id="bot-dark-grad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#4a4e54" />
          <stop offset="100%" stop-color="#1c1f24" />
        </linearGradient>
        <linearGradient id="bot-arm-grad" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#f2f6fa" />
          <stop offset="100%" stop-color="#c9d3de" />
        </linearGradient>
      </defs>

      <!-- Soft ground shadow -->
      <ellipse class="bot-shadow" cx="60" cy="116" rx="22" ry="4.5" fill="rgb(0 0 0 / 35%)" />

      <g class="bot-body-float">
        <!-- Left articulated arm + cuff + claw -->
        <g class="bot-arm-left">
          <path d="M36 82 Q24 85 20 94" fill="none" stroke="url(#bot-arm-grad)" stroke-width="8" stroke-linecap="round" />
          <rect x="13" y="89" width="12" height="9" rx="4.5" transform="rotate(24 19 93.5)" fill="url(#bot-blue-grad)" />
          <path d="M13 98 C10 103 14 108 17 104 M20 99 C22 104 18 109 16 105" fill="none" stroke="#b8c4d0" stroke-width="2.6" stroke-linecap="round" />
        </g>

        <!-- Right articulated arm + cuff + claw (gestures & waves!) -->
        <g class="bot-arm-right">
          <path d="M84 82 Q96 85 100 94" fill="none" stroke="url(#bot-arm-grad)" stroke-width="8" stroke-linecap="round" />
          <rect x="95" y="89" width="12" height="9" rx="4.5" transform="rotate(-24 101 93.5)" fill="url(#bot-blue-grad)" />
          <path d="M100 99 C98 104 102 109 104 105 M107 98 C110 103 106 108 103 104" fill="none" stroke="#b8c4d0" stroke-width="2.6" stroke-linecap="round" />
        </g>

        <!-- Tapered torso -->
        <path d="M41 78 C41 96 49 107 60 107 C71 107 79 96 79 78 Z" fill="url(#bot-blue-grad)" />

        <!-- Antenna -->
        <g class="bot-antenna">
          <ellipse cx="60" cy="31" rx="11" ry="5" fill="url(#bot-dark-grad)" />
          <rect x="57.5" y="14" width="5" height="16" rx="2.5" fill="url(#bot-dark-grad)" />
          <circle cx="60" cy="11" r="7.5" fill="#f3f6fa" />
          <circle cx="57.5" cy="9" r="2.3" fill="#ffffff" opacity="0.85" />
        </g>

        <!-- Ear muffs -->
        <ellipse cx="26" cy="56" rx="5.5" ry="11" fill="url(#bot-dark-grad)" />
        <ellipse cx="94" cy="56" rx="5.5" ry="11" fill="url(#bot-dark-grad)" />

        <!-- Rounded head shell -->
        <rect x="28" y="32" width="64" height="50" rx="16" fill="url(#bot-blue-grad)" />
        <!-- Gloss highlight -->
        <path d="M38 36 H82" stroke="#ffffff" stroke-width="2.5" stroke-linecap="round" opacity="0.35" />

        <!-- Dark visor -->
        <rect x="37" y="42" width="46" height="30" rx="10" fill="url(#bot-dark-grad)" />

        <!-- Blinking eyes -->
        <g class="bot-eyes">
          <circle cx="50" cy="57" r="6" fill="#eef4fa" />
          <circle cx="70" cy="57" r="6" fill="#eef4fa" />
        </g>
      </g>
    </svg>
  `;
}

const STARTER_PROMPTS = FILM_STARTERS;

export function ChatCompanion() {
  const [chatState, setChatState] = useState({ open: false, activeMovie: null });
  const [messages, setMessages] = useState(() => readChatSession("home"));
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [modelName, setModelName] = useState("deep");
  const [botMeta, setBotMeta] = useState({
    botFeeling: "Ready · Cinema Companion",
    webScraped: false,
    sourceLabel: "",
    sourceUrl: ""
  });
  const [statusNote, setStatusNote] = useState("");
  const [botExcited, setBotExcited] = useState(false);
  const [botBlip, setBotBlip] = useState("");
  const [copiedId, setCopiedId] = useState(null);

  const listRef = useRef(null);
  const inputRef = useRef(null);
  const panelRef = useRef(null);
  const abortRef = useRef(null);
  const contextKey = chatState.activeMovie?.tmdbId
    ? `${chatState.activeMovie.type || "movie"}:${chatState.activeMovie.tmdbId}`
    : "home";
  const prevContextKeyRef = useRef(contextKey);

  useEffect(() => subscribeChat(setChatState), []);

  // Load persisted conversation when switching titles or returning to homepage
  useEffect(() => {
    if (prevContextKeyRef.current === contextKey) return;
    prevContextKeyRef.current = contextKey;
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
    setMessages(readChatSession(contextKey));
    setInput("");
    setStatusNote("");
    setBotMeta({
      botFeeling: "Ready · Cinema Companion",
      webScraped: false,
      sourceLabel: "",
      sourceUrl: ""
    });
  }, [contextKey]);

  useEffect(() => {
    if (!streaming) writeChatSession(contextKey, messages);
  }, [contextKey, messages, streaming]);

  useEffect(() => {
    if (chatState.open) {
      setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [chatState.open]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, streaming]);

  const sendMessage = useCallback(async (overrideText = null, forceWeb = false) => {
    const text = String(overrideText ?? input).trim();
    if (!text || streaming) return;

    if (overrideText === null) setInput("");
    setStatusNote("");
    const userMsgId = `u-${Date.now()}`;
    const botMsgId = `b-${Date.now() + 1}`;

    const priorHistory = messages.slice(-8).map((m) => ({
      role: m.role,
      content: m.content
    }));

    setMessages((prev) => [
      ...prev,
      { id: userMsgId, role: "user", content: text },
      { id: botMsgId, role: "assistant", content: "", userPrompt: text, emotion: "", intent: "", trained: "" }
    ]);
    setStreaming(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const hasBackendChat = Boolean(window.__APP_CONFIG__?.hasChatApi);
      if (!hasBackendChat) {
        const localRes = await runLocalBrowserChat(text, chatState.activeMovie || null, priorHistory, forceWeb);
        setBotMeta({
          botFeeling: localRes.meta.botFeeling || "Engaged · Cinema Companion",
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
                sourceLabel: localRes.meta.sourceLabel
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
          movie: chatState.activeMovie || {},
          model: modelName,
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

      if (!res.ok || !res.body) {
        throw new Error(`Chat server responded ${res.status}`);
      }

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
          try {
            ev = JSON.parse(jsonStr);
          } catch {
            continue;
          }

          if (ev.type === "meta") {
            setBotMeta({
              botFeeling: ev.botFeeling || "Engaged · Cinema Companion",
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
      if (!receivedText.trim()) {
        throw new Error("Empty companion stream");
      }
    } catch (err) {
      if (err.name !== "AbortError") {
        try {
          const fallback = await runLocalBrowserChat(text, chatState.activeMovie || null, priorHistory, forceWeb);
          setBotMeta({
            botFeeling: fallback.meta.botFeeling || "Engaged · Cinema Companion",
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
                  sourceLabel: fallback.meta.sourceLabel,
                  recommendations: Array.isArray(fallback.meta.recommendations) ? fallback.meta.recommendations : []
                }
              : m
          )));
        } catch {
          setMessages((prev) => prev.map((m) => (
            m.id === botMsgId
              ? { ...m, content: "I hit a snag reaching the server right now. Try refreshing or ask me about another movie!" }
              : m
          )));
        }
      }
    } finally {
      abortRef.current = null;
      setStreaming(false);
    }
  }, [input, streaming, messages, chatState.activeMovie, modelName]);

  const handleStop = () => {
    abortRef.current?.abort();
    setStreaming(false);
  };

  const triggerBotBounce = () => {
    setBotExcited(true);
    setBotBlip(BOT_BLIPS[Math.floor(Math.random() * BOT_BLIPS.length)]);
    setTimeout(() => setBotExcited(false), 900);
    setTimeout(() => setBotBlip(""), 1800);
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
  const starters = activeMovie?.title ? FILM_STARTERS : HOME_STARTERS;
  const movieLabel = activeMovie?.title
    ? `${activeMovie.title}${activeMovie.type === "tv" && activeMovie.season ? ` · S${activeMovie.season}E${activeMovie.episode || 1}` : ""}`
    : "Cinema Companion";

  if (!chatState.open) {
    return html`
      <button
        type="button"
        class="chat-fab"
        onClick=${() => openCinemaChat()}
        aria-label=${activeMovie?.title ? `Discuss ${activeMovie.title} with Cinema Companion` : "Open Cinema Companion"}
      >
        <span class="chat-fab-bot">
          <${RobotMascot} compact=${true} />
        </span>
        <span>${activeMovie?.title ? "Discuss film" : "Film chat"}</span>
      </button>
    `;
  }

  return html`
    <aside
      ref=${panelRef}
      class="chat-companion-panel"
      aria-label="Cinema Companion chat"
      onPointerMove=${handlePanelPointerMove}
      onPointerLeave=${handlePanelPointerLeave}
    >
      <header class="chat-panel-head">
        <div class="chat-head-copy">
          <div class="chat-head-title-row">
            <span class="chat-live-dot" aria-hidden="true"></span>
            <h2 class="chat-panel-title od-truncate">${movieLabel}</h2>
          </div>
          <div class="chat-head-meta">
            <span class="chat-feeling-pill">${botMeta.botFeeling}</span>
            ${botMeta.webScraped && botMeta.sourceLabel ? html`
              <span class="chat-source-pill" title=${botMeta.sourceLabel}>
                Web plot synced
              </span>
            ` : null}
          </div>
        </div>

        <div class="chat-head-controls">
          ${window.__APP_CONFIG__?.hasChatApi ? html`
            <select
              class="chat-model-select"
              aria-label="Reply depth"
              value=${modelName}
              onChange=${(e) => setModelName(e.currentTarget.value)}
              title="Deep breakdown vs Fast concise reply"
            >
              <option value="deep">Deep</option>
              <option value="fast">Fast</option>
            </select>
          ` : null}
          ${messages.length ? html`
            <button
              type="button"
              class="icon-button chat-head-btn"
              onClick=${() => { setMessages([]); setStatusNote(""); }}
              title="New conversation"
              aria-label="Clear conversation"
            >
              <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 12a8 8 0 0 1 13.7-5.6L20 8.7M20 4v4.7h-4.7M20 12a8 8 0 0 1-13.7 5.6L4 15.3M4 20v-4.7h4.7" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
            </button>
          ` : null}
          <button
            type="button"
            class="icon-button chat-head-btn"
            onClick=${closeCinemaChat}
            aria-label="Close Cinema Companion"
            title="Close"
          >
            <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-x"></use></svg>
          </button>
        </div>
      </header>

      <div class="chat-messages" ref=${listRef} role="log" aria-live="polite">
        ${!messages.length ? html`
          <div class="chat-empty">
            <p class="chat-empty-lead">
              ${activeMovie?.title
                ? `Watching ${activeMovie.title}? Tell me how a scene made you feel, or challenge me on the plot and ending.`
                : "Ask me about any movie or show's story, challenge me on an ending, or tell me how you're feeling tonight."}
            </p>
            <div class="chat-starters">
              ${starters.map((prompt) => html`
                <button
                  key=${prompt}
                  type="button"
                  class="plot-chip chat-starter-chip"
                  onClick=${() => sendMessage(prompt)}
                >
                  ${prompt}
                </button>
              `)}
            </div>
          </div>
        ` : messages.map((msg) => html`
          <div key=${msg.id} class=${"chat-msg " + (msg.role === "user" ? "is-user" : "is-bot")}>
            <div class="chat-bubble">
              ${msg.content
                ? msg.content
                : (msg.role === "assistant" && streaming
                    ? html`<span class="chat-typing-dots" aria-label="Thinking"><span></span><span></span><span></span></span>`
                    : "")}
            </div>

            ${msg.role === "assistant" && msg.recommendations?.length && !streaming ? html`
              <div class="chat-rec-grid">
                ${msg.recommendations.map((rec) => html`
                  <button
                    key=${`${rec.type}:${rec.tmdbId}`}
                    type="button"
                    class="chat-rec-card"
                    onClick=${() => navigate(`/${rec.type === "tv" ? "tv" : "movie"}/${rec.tmdbId}`)}
                  >
                    <div class="chat-rec-main">
                      <span class="chat-rec-title od-truncate">${rec.title}</span>
                      <span class="chat-rec-meta">
                        ${rec.year || ""}${rec.rating ? ` · ★ ${Number(rec.rating).toFixed(1)}` : ""}${rec.genres?.length ? ` · ${rec.genres.join(", ")}` : ""}
                      </span>
                    </div>
                    <span class="chat-rec-go" aria-hidden="true">Open →</span>
                  </button>
                `)}
              </div>
            ` : null}

            ${msg.role === "assistant" && msg.content && !streaming ? html`
              <div class="chat-msg-foot">
                <span class="chat-msg-src">${msg.sourceLabel || ""}</span>
                <button
                  type="button"
                  class="text-button chat-copy-btn"
                  onClick=${() => copyReply(msg)}
                  aria-label="Copy reply"
                >
                  ${copiedId === msg.id ? "Copied" : "Copy"}
                </button>
              </div>
            ` : null}
          </div>
        `)}
      </div>

      ${statusNote ? html`<div class="chat-status-strip">${statusNote}</div>` : null}

      <div class="chat-bot-patrol-track">
        <button
          type="button"
          class=${"chat-bot-patrol-runner" + (streaming ? " is-talking" : "") + (botExcited ? " is-excited" : "")}
          onClick=${triggerBotBounce}
          title="Say hi to your Cinema Companion"
          aria-label="Interact with Cinema Companion mascot"
        >
          ${botBlip ? html`<span class="chat-bot-blip">${botBlip}</span>` : null}
          <${RobotMascot} talking=${streaming} excited=${botExcited} />
        </button>
      </div>

      <form
        class="chat-compose"
        onSubmit=${(e) => {
          e.preventDefault();
          sendMessage();
        }}
      >
        <input
          ref=${inputRef}
          type="text"
          class="text-input chat-input"
          aria-label="Message Cinema Companion"
          value=${input}
          placeholder=${activeMovie?.title ? `Debate ${activeMovie.title} or share how you feel…` : "Discuss a plot, ending, or mood…"}
          onInput=${(e) => setInput(e.currentTarget.value)}
        />
        ${streaming ? html`
          <button type="button" class="tone-button chat-send-btn" onClick=${handleStop}>Stop</button>
        ` : html`
          <button type="submit" class="solid-button chat-send-btn" disabled=${!input.trim()}>Send</button>
        `}
      </form>
    </aside>
  `;
}
