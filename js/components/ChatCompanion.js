import { html, useState, useEffect, useRef, useCallback } from "../ui.js";
import { subscribeChat, openCinemaChat, closeCinemaChat } from "../chatBus.js";
import { runLocalBrowserChat, saveLocalBrowserFeedback } from "../localChatbot.js";

const STARTER_PROMPTS = [
  "Argue the ending with me — was it actually worth it?",
  "That ending honestly hit me emotionally.",
  "Wait, explain that final twist cleanly!",
  "Give me a movie matching this exact vibe."
];

export function ChatCompanion() {
  const [chatState, setChatState] = useState({ open: false, activeMovie: null });
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [modelName, setModelName] = useState("qwen3.5:4b");
  const [botMeta, setBotMeta] = useState({
    botFeeling: "Ready · Cinema Companion",
    webScraped: false,
    sourceLabel: "",
    sourceUrl: ""
  });
  const [teachingId, setTeachingId] = useState(null);
  const [teachHint, setTeachHint] = useState("");
  const [statusNote, setStatusNote] = useState("");

  const listRef = useRef(null);
  const inputRef = useRef(null);
  const abortRef = useRef(null);
  const contextKey = chatState.activeMovie?.tmdbId
    ? `${chatState.activeMovie.type || "movie"}:${chatState.activeMovie.tmdbId}`
    : "home";
  const prevContextKeyRef = useRef(contextKey);

  useEffect(() => subscribeChat(setChatState), []);

  // Reset conversation immediately when returning to homepage or switching to a different title
  useEffect(() => {
    if (prevContextKeyRef.current === contextKey) return;
    prevContextKeyRef.current = contextKey;
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
    setMessages([]);
    setInput("");
    setTeachingId(null);
    setTeachHint("");
    setStatusNote("");
    setBotMeta({
      botFeeling: "Ready · Cinema Companion",
      webScraped: false,
      sourceLabel: "",
      sourceUrl: ""
    });
  }, [contextKey]);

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

      const res = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": window.__APP_CONFIG__?.csrfToken || ""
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

      if (!res.ok || !res.body) {
        throw new Error(`Chat server responded ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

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
              botFeeling: ev.botFeeling || "Engaged · Film Critic",
              webScraped: Boolean(ev.webScraped),
              sourceLabel: ev.sourceLabel || "",
              sourceUrl: ev.sourceUrl || ""
            });
            setMessages((prev) => prev.map((m) => (
              m.id === botMsgId
                ? { ...m, emotion: ev.emotion, intent: ev.intent, botFeeling: ev.botFeeling, sourceLabel: ev.sourceLabel }
                : m
            )));
          } else if (ev.type === "delta" && ev.text) {
            setMessages((prev) => prev.map((m) => (
              m.id === botMsgId ? { ...m, content: m.content + ev.text } : m
            )));
          }
        }
      }
    } catch (err) {
      if (err.name !== "AbortError") {
        // Seamless static/offline fallback instead of exposing server instructions
        const fallback = await runLocalBrowserChat(text, chatState.activeMovie || null, priorHistory, forceWeb);
        setBotMeta({
          botFeeling: fallback.meta.botFeeling || "Engaged · Cinema Companion",
          webScraped: Boolean(fallback.meta.webScraped),
          sourceLabel: fallback.meta.sourceLabel || "",
          sourceUrl: fallback.meta.sourceUrl || ""
        });
        setMessages((prev) => prev.map((m) => (
          m.id === botMsgId
            ? { ...m, content: fallback.reply, emotion: fallback.meta.emotion, intent: fallback.meta.intent, sourceLabel: fallback.meta.sourceLabel }
            : m
        )));
      }
    } finally {
      abortRef.current = null;
      setStreaming(false);
    }
  }, [input, streaming, messages, chatState.activeMovie, modelName]);

  const submitFeedback = useCallback(async (msg, rating, hintText = "") => {
    const entry = {
      userText: msg.userPrompt || "",
      emotion: msg.emotion || "",
      intent: msg.intent || "",
      idealHint: hintText,
      rating
    };
    saveLocalBrowserFeedback(entry);

    if (!window.__APP_CONFIG__?.hasChatApi) {
      setMessages((prev) => prev.map((m) => (
        m.id === msg.id ? { ...m, trained: rating === "up" ? "Liked" : "Saved" } : m
      )));
      setStatusNote("Saved preference for future conversations");
      setTeachingId(null);
      setTeachHint("");
      return;
    }

    try {
      const res = await fetch("/api/chat/feedback", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": window.__APP_CONFIG__?.csrfToken || ""
        },
        body: JSON.stringify(entry)
      });
      const data = await res.json();
      if (data.saved) {
        setMessages((prev) => prev.map((m) => (
          m.id === msg.id ? { ...m, trained: rating === "up" ? "Liked" : "Saved" } : m
        )));
        setStatusNote("Saved for review");
      }
    } catch {
      setStatusNote("Saved locally");
    } finally {
      setTeachingId(null);
      setTeachHint("");
    }
  }, []);

  const handleStop = () => {
    abortRef.current?.abort();
    setStreaming(false);
  };

  const activeMovie = chatState.activeMovie;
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
        <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M21 12c0 4.4-4 8-9 8a10 10 0 0 1-4.3-.9L3 20l1.3-3.7A7.4 7.4 0 0 1 3 12c0-4.4 4-8 9-8s9 3.6 9 8Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>
        </svg>
        <span>${activeMovie?.title ? "Discuss film" : "Film chat"}</span>
      </button>
    `;
  }

  return html`
    <aside class="chat-companion-panel" aria-label="Cinema Companion chat">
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
              <option value="qwen3.5:4b">Deep</option>
              <option value="qwen3.5:2b">Fast</option>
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
              ${STARTER_PROMPTS.map((prompt) => html`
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
              ${msg.content || (msg.role === "assistant" && streaming ? "Thinking through the story…" : "")}
            </div>

            ${msg.role === "assistant" && msg.content && !streaming ? html`
              <div class="chat-msg-foot">
                <div class="chat-msg-actions">
                  ${msg.trained ? html`
                    <span class="chat-trained-tag">${msg.trained}</span>
                  ` : html`
                    <button
                      type="button"
                      class="text-button chat-tiny-btn"
                      onClick=${() => submitFeedback(msg, "up")}
                      title="Reinforce this tone and argument style"
                    >
                      Good point
                    </button>
                    <button
                      type="button"
                      class="text-button chat-tiny-btn"
                      onClick=${() => { setTeachingId(teachingId === msg.id ? null : msg.id); setTeachHint(""); }}
                      title="Teach how it should reply next time"
                    >
                      Teach better
                    </button>
                  `}
                </div>
                ${msg.sourceLabel ? html`<span class="chat-msg-src">${msg.sourceLabel}</span>` : null}
              </div>

              ${teachingId === msg.id ? html`
                <form
                  class="chat-teach-form"
                  onSubmit=${(e) => {
                    e.preventDefault();
                    if (teachHint.trim()) submitFeedback(msg, "teach", teachHint);
                  }}
                >
                  <input
                    type="text"
                    class="text-input chat-teach-input"
                    aria-label="How the companion should respond"
                    value=${teachHint}
                    placeholder="e.g. Disagree harder and mention the totem clue…"
                    onInput=${(e) => setTeachHint(e.currentTarget.value)}
                  />
                  <button type="submit" class="solid-button chat-teach-save">Save</button>
                </form>
              ` : null}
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
