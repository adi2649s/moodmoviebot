import { html, useEffect, useMemo, useRef, useState } from "../ui.js";
import { getStreamableCatalog, fallbackPosterDataUri } from "../tmdb.js";
import {
  PARTY_REACTIONS,
  formatPartyClock,
  parsePartyClock,
  sendPartyChat,
} from "../partyClient.js?v=3";

export function PartyControlStrip({
  room,
  isAdmin,
  liveSec,
  countdownSec,
  countdownGo = false,
  controlBusy,
  resyncState = "idle",
  syncCapable = true,
  hostTimeTracked = false,
  copiedKind,
  chatOpen = true,
  unreadCount = 0,
  onToggleChat,
  onCopyCode,
  onCopyInvite,
  onControl,
  onResync,
  onEnableAutoSync,
  onOpenTitleSwitcher,
  onLeave,
}) {
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [editingTime, setEditingTime] = useState(false);
  const [timeDraft, setTimeDraft] = useState("");
  const [timeErr, setTimeErr] = useState(false);
  const confirmTimerRef = useRef(null);
  const timeInputRef = useRef(null);

  useEffect(() => {
    return () => {
      if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!confirmEnd) return undefined;
    confirmTimerRef.current = setTimeout(() => setConfirmEnd(false), 3500);
    return () => {
      if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
    };
  }, [confirmEnd]);

  useEffect(() => {
    if (editingTime) {
      setTimeDraft(formatPartyClock(liveSec));
      setTimeErr(false);
      setTimeout(() => {
        timeInputRef.current?.focus();
        timeInputRef.current?.select();
      }, 0);
    }
  }, [editingTime]);

  if (!room) return null;
  const status = room.playback?.status || "paused";
  const isPlaying = status === "playing" || (status === "countdown" && countdownSec === 0);
  const viewerCount = (room.members || []).length;

  function handleEndClick() {
    if (!confirmEnd) {
      setConfirmEnd(true);
      return;
    }
    setConfirmEnd(false);
    onControl("end_room");
  }

  function handleTimeSubmit(e) {
    e.preventDefault();
    const parsed = parsePartyClock(timeDraft);
    if (parsed === null) {
      setTimeErr(true);
      return;
    }
    setTimeErr(false);
    setEditingTime(false);
    onControl("seek", { positionSec: parsed });
  }

  const resyncLabel = resyncState === "syncing"
    ? "Syncing…"
    : resyncState === "done"
      ? "Synced"
      : "Resync";

  return html`
    <div class="party-bar" role="region" aria-label="Watch Together room controls">
      <div class="party-bar-left">
        <span class="party-live-dot" aria-hidden="true"></span>

        <button
          type="button"
          class="party-code-badge"
          onClick=${onCopyCode}
          title="Copy room code"
          aria-label=${`Copy room code ${room.code}`}
        >
          <strong>${room.code}</strong>
          <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href=${copiedKind === "code" ? "#i-check" : "#i-copy"}></use></svg>
        </button>

        <button
          type="button"
          class="party-icon-chip"
          onClick=${onCopyInvite}
          title=${copiedKind === "link" ? "Invite link copied" : "Copy invite link"}
          aria-label=${copiedKind === "link" ? "Invite link copied" : "Copy invite link"}
        >
          <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href=${copiedKind === "link" ? "#i-check" : "#i-link"}></use></svg>
        </button>

        <span class="party-viewer-chip" title=${`${viewerCount} watching${isAdmin ? " (you are host)" : ""}`}>
          <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-users"></use></svg>
          <span>${viewerCount}</span>
        </span>

        ${countdownSec > 0 ? html`
          <span class="party-clock-pill is-countdown" aria-live="polite">In ${countdownSec}…</span>
        ` : countdownGo ? html`
          <span class="party-clock-pill is-countdown is-go" aria-live="assertive">Play!</span>
        ` : (isAdmin && editingTime) ? html`
          <form class="party-time-form" onSubmit=${handleTimeSubmit}>
            <input
              ref=${timeInputRef}
              type="text"
              inputmode="numeric"
              class=${"party-time-input" + (timeErr ? " is-invalid" : "")}
              value=${timeDraft}
              placeholder="MM:SS"
              aria-label="Set room timestamp (MM:SS or H:MM:SS)"
              onInput=${(e) => { setTimeDraft(e.currentTarget.value); if (timeErr) setTimeErr(false); }}
              onKeyDown=${(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setEditingTime(false);
                }
              }}
            />
            <button type="submit" class="party-time-save">Set</button>
            <button
              type="button"
              class="party-time-cancel"
              onClick=${() => setEditingTime(false)}
              aria-label="Cancel timestamp edit"
            >
              ×
            </button>
          </form>
        ` : isAdmin ? html`
          <button
            type="button"
            class=${"party-clock-pill is-editable" + (isPlaying ? " is-playing" : "") + (hostTimeTracked ? " is-tracked" : "")}
            onClick=${() => setEditingTime(true)}
            title=${hostTimeTracked
              ? "Live timestamp synced from your player. Click to set manually."
              : "Click to match room clock to your video timestamp."}
            aria-label=${`${isPlaying ? "Live" : "Paused"} ${formatPartyClock(liveSec)}. Click to set timestamp.`}
          >
            ${hostTimeTracked ? html`<span class="party-sync-dot" aria-hidden="true"></span>` : null}
            <span class="party-clock-label">${isPlaying ? "Live" : "Paused"}</span>
            <strong>${formatPartyClock(liveSec)}</strong>
          </button>
        ` : html`
          <span
            class=${"party-clock-pill" + (isPlaying ? " is-playing" : "") + (hostTimeTracked ? " is-tracked" : "")}
            title=${hostTimeTracked ? "Synced to host's live player time" : "Room clock"}
          >
            ${hostTimeTracked ? html`<span class="party-sync-dot" aria-hidden="true"></span>` : null}
            <span class="party-clock-label">${isPlaying ? "Live" : "Paused"}</span>
            <strong>${formatPartyClock(liveSec)}</strong>
          </span>
        `}
      </div>

      <div class="party-bar-actions">
        ${isAdmin ? html`
          ${(!syncCapable && onEnableAutoSync) ? html`
            <button
              type="button"
              class="tone-button party-mini-btn is-warn"
              disabled=${controlBusy}
              onClick=${onEnableAutoSync}
              title="Switch room to Ryze so guests automatically jump to your time on Sync 3-2-1 and Resync"
            >
              Auto-sync
            </button>
          ` : null}
          <button
            type="button"
            class="solid-button party-mini-btn"
            disabled=${controlBusy || countdownSec > 0}
            onClick=${() => onControl("countdown")}
            title="Start everyone together on your current time (3-2-1)"
          >
            ${countdownSec > 0 ? `Sync ${countdownSec}…` : "Sync 3-2-1"}
          </button>
          <button
            type="button"
            class="tone-button party-mini-btn"
            disabled=${controlBusy}
            onClick=${() => onControl(isPlaying ? "pause" : "play")}
            aria-label=${isPlaying ? "Pause room clock" : "Start room clock"}
            title=${isPlaying ? "Pause room clock" : "Start room clock"}
          >
            <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href=${isPlaying ? "#i-pause" : "#i-play"}></use></svg>
            <span>${isPlaying ? "Pause" : "Play"}</span>
          </button>
          <button
            type="button"
            class="tone-button party-mini-btn is-step"
            disabled=${controlBusy}
            onClick=${() => onControl("nudge", { deltaSec: -15 })}
            title="Jump room back 15 seconds"
            aria-label="Rewind room 15 seconds"
          >
            −15s
          </button>
          <button
            type="button"
            class="tone-button party-mini-btn is-step"
            disabled=${controlBusy}
            onClick=${() => onControl("nudge", { deltaSec: 15 })}
            title="Jump room forward 15 seconds"
            aria-label="Forward room 15 seconds"
          >
            +15s
          </button>
          <button
            type="button"
            class="tone-button party-mini-btn"
            disabled=${controlBusy}
            onClick=${onOpenTitleSwitcher}
          >
            Switch
          </button>
          <button
            type="button"
            class=${"tone-button party-mini-btn is-danger" + (confirmEnd ? " is-armed" : "")}
            disabled=${controlBusy}
            onClick=${handleEndClick}
            onBlur=${() => setConfirmEnd(false)}
          >
            ${confirmEnd ? "Confirm?" : "End"}
          </button>
        ` : html`
          <button
            type="button"
            class=${"solid-button party-mini-btn party-resync-btn" + (resyncState === "done" ? " is-done" : "")}
            disabled=${resyncState === "syncing"}
            onClick=${onResync}
            title=${`Jump straight to the host's time (${formatPartyClock(liveSec)})`}
            aria-label=${resyncState === "syncing" ? "Syncing to host" : `Resync to ${formatPartyClock(liveSec)}`}
          >
            <svg class=${"od-icon" + (resyncState === "syncing" ? " is-spin" : "")} viewBox="0 0 24 24" aria-hidden="true"><use href=${resyncState === "done" ? "#i-check" : "#i-reset"}></use></svg>
            <span>${resyncLabel}</span>
          </button>
          <button
            type="button"
            class="tone-button party-mini-btn"
            onClick=${onLeave}
          >
            Leave
          </button>
        `}

        ${onToggleChat ? html`
          <button
            type="button"
            class=${"tone-button party-mini-btn party-chat-toggle" + (chatOpen ? " is-active" : "")}
            aria-pressed=${String(chatOpen)}
            aria-controls="party-chat-panel"
            onClick=${onToggleChat}
            title=${chatOpen ? "Hide chat" : "Show chat"}
          >
            <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chat"></use></svg>
            <span>Chat</span>
            ${!chatOpen && unreadCount > 0 ? html`
              <span class="party-unread-dot" aria-label=${`${unreadCount} unread messages`}>${unreadCount > 9 ? "9+" : unreadCount}</span>
            ` : null}
          </button>
        ` : null}
      </div>
    </div>
  `;
}

export function PartyChatSidebar({ room, myMemberId, isOpen = true }) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [chatErr, setChatErr] = useState("");
  const [rosterOpen, setRosterOpen] = useState(false);
  const listRef = useRef(null);

  const messages = room?.messages || [];
  const members = room?.members || [];

  useEffect(() => {
    if (!isOpen) return;
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, isOpen]);

  async function handleSend(e) {
    e.preventDefault();
    const text = draft.trim();
    if (!text || !room?.code || sending) return;
    setSending(true);
    setChatErr("");
    try {
      await sendPartyChat({ code: room.code, kind: "chat", text });
      setDraft("");
    } catch (err) {
      setChatErr(err.message || "Could not send message.");
    } finally {
      setSending(false);
    }
  }

  async function handleReaction(emoji) {
    if (!room?.code) return;
    try {
      await sendPartyChat({ code: room.code, kind: "reaction", emoji });
    } catch {
      // ignore transient reaction failure
    }
  }

  return html`
    <aside
      id="party-chat-panel"
      class="party-sidebar"
      aria-label="Room chat and viewers"
      hidden=${!isOpen}
    >
      <div class="party-sidebar-head">
        <strong>Chat</strong>
        <button
          type="button"
          class="party-roster-toggle"
          aria-expanded=${String(rosterOpen)}
          onClick=${() => setRosterOpen((v) => !v)}
        >
          <span>${members.length} ${members.length === 1 ? "viewer" : "viewers"}</span>
          <svg class=${"od-icon" + (rosterOpen ? " is-flipped" : "")} viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron-down"></use></svg>
        </button>
      </div>

      <div class="party-roster" aria-label="Viewers in room" hidden=${!rosterOpen}>
        ${members.map((m) => html`
          <span
            key=${m.memberId}
            class=${"party-member-chip" + (m.role === "admin" ? " is-admin" : "") + (m.memberId === myMemberId ? " is-self" : "")}
          >
            <span class="party-member-dot" aria-hidden="true"></span>
            <span>${m.name}</span>
            ${m.role === "admin" ? html`<span class="party-host-tag">Host</span>` : null}
          </span>
        `)}
      </div>

      <div class="party-messages" ref=${listRef} role="log" aria-live="polite">
        ${messages.map((msg) => html`
          <div
            key=${msg.id}
            class=${"party-msg" + (msg.kind === "system" ? " is-system" : "") + (msg.memberId === myMemberId ? " is-mine" : "")}
          >
            ${msg.kind === "system" ? html`
              <span class="party-msg-sys">${msg.text}</span>
            ` : html`
              <span class="party-msg-author">${msg.name}${msg.role === "admin" ? " · Host" : ""}</span>
              <p class="party-msg-text">${msg.text}</p>
            `}
          </div>
        `)}
      </div>

      <div class="party-reactions" aria-label="Quick reactions">
        ${PARTY_REACTIONS.map((emoji) => html`
          <button
            key=${emoji}
            type="button"
            class="party-react-btn"
            onClick=${() => handleReaction(emoji)}
            aria-label=${`React with ${emoji}`}
          >
            ${emoji}
          </button>
        `)}
      </div>

      ${chatErr ? html`<p class="party-chat-err" role="alert">${chatErr}</p>` : null}

      <form class="party-chat-form" onSubmit=${handleSend}>
        <input
          type="text"
          class="text-input party-chat-input"
          maxlength="300"
          placeholder="Message room…"
          aria-label="Message room"
          value=${draft}
          onInput=${(e) => setDraft(e.currentTarget.value)}
        />
        <button type="submit" class="solid-button party-send-btn" disabled=${sending || !draft.trim()}>
          Send
        </button>
      </form>
    </aside>
  `;
}

export function PartyTitleSwitcherModal({ open, onClose, onPickTitle, busy }) {
  const [query, setQuery] = useState("");
  const inputRef = useRef(null);
  const catalog = useMemo(() => getStreamableCatalog(), []);

  useEffect(() => {
    if (!open) return undefined;
    setQuery("");
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? catalog.filter((it) => String(it.title || "").toLowerCase().includes(q))
      : catalog.filter((it) => it.trending || (it.rating || 0) >= 8.0);
    return list.slice(0, 14);
  }, [catalog, query]);

  if (!open) return null;

  return html`
    <div class="party-modal-backdrop" role="presentation" onClick=${onClose}>
      <div
        class="party-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="party-switch-title"
        onClick=${(e) => e.stopPropagation()}
      >
        <div class="party-modal-head">
          <h2 id="party-switch-title">Switch title</h2>
          <button type="button" class="icon-button" onClick=${onClose} aria-label="Close">
            <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-x"></use></svg>
          </button>
        </div>
        <div class="party-search-wrap">
          <svg class="od-icon party-search-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-search"></use></svg>
          <input
            ref=${inputRef}
            type="search"
            class="text-input party-input party-search-input"
            placeholder="Search movies or shows…"
            aria-label="Search movies or shows"
            value=${query}
            onInput=${(e) => setQuery(e.currentTarget.value)}
          />
        </div>
        <div class="party-modal-list">
          ${items.length ? items.map((item) => html`
            <button
              key=${`${item.type}:${item.tmdbId}`}
              type="button"
              class="party-picker-row"
              disabled=${busy}
              onClick=${() => onPickTitle(item)}
            >
              <img
                src=${item.poster || fallbackPosterDataUri(item.title, item.type)}
                alt=""
                width="36"
                height="54"
                onError=${(e) => { e.currentTarget.src = fallbackPosterDataUri(item.title, item.type); }}
              />
              <span class="party-picker-meta">
                <strong class="od-truncate">${item.title}</strong>
                <span>${item.type === "tv" ? "Series" : "Movie"}${item.year ? ` · ${item.year}` : ""}</span>
              </span>
              <span class="party-modal-action">Play</span>
            </button>
          `) : html`
            <p class="party-picker-empty">No matching titles found.</p>
          `}
        </div>
      </div>
    </div>
  `;
}
