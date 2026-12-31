import { html, useEffect, useMemo, useRef, useState } from "../ui.js";
import { navigate } from "../router.js";
import { getStreamableCatalog, getTitleDetails, fallbackPosterDataUri } from "../tmdb.js";
import { getPreferredProvider } from "../storage.js";
import { getPreferredSyncProviderId } from "../providers.js";
import { subscribeSettings } from "../settings.js?v=3";
import {
  createPartyRoom,
  fetchPartyState,
  getDefaultMemberName,
  getStoredPartyCreds,
  joinPartyRoom,
  normalizePartyCode,
  watchPathForRoom,
} from "../partyClient.js?v=3";

function copyTextSafe(text) {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text);
  }
  return Promise.reject(new Error("Clipboard unavailable"));
}

export function PartyLobbyView({
  code = "",
  initialType = "",
  initialTmdbId = "",
  initialSeason = 1,
  initialEpisode = 1,
}) {
  const initialCode = normalizePartyCode(code);
  const [mode, setMode] = useState(() => (initialTmdbId ? "host" : "join"));
  const [joinCode, setJoinCode] = useState(initialCode);
  const [pasteNotice, setPasteNotice] = useState("");
  const [displayName, setDisplayName] = useState(() => getDefaultMemberName());

  const [previewRoom, setPreviewRoom] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(Boolean(initialCode));
  const [previewError, setPreviewError] = useState("");
  const [joinBusy, setJoinBusy] = useState(false);
  const [joinError, setJoinError] = useState("");

  const [catalogQuery, setCatalogQuery] = useState("");
  const [selectedTitle, setSelectedTitle] = useState(null);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState("");
  const [createdRoom, setCreatedRoom] = useState(null);
  const [copiedKind, setCopiedKind] = useState("");

  const joinInputRef = useRef(null);
  const hostSearchRef = useRef(null);
  const copyTimerRef = useRef(null);

  const catalog = useMemo(() => getStreamableCatalog(), []);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => subscribeSettings(({ changedKeys }) => {
    if (changedKeys.includes("partyDisplayName")) {
      setDisplayName(getDefaultMemberName());
    }
  }), []);

  useEffect(() => {
    if (createdRoom?.code) {
      document.title = `Room ${createdRoom.code} Ready · Watch Together`;
    } else if (initialCode) {
      document.title = `Join Room ${initialCode} · Watch Together`;
    } else {
      document.title = "Watch Together · MoodMovieBot";
    }
  }, [initialCode, createdRoom?.code]);

  useEffect(() => {
    if (initialTmdbId) {
      setMode("host");
      getTitleDetails(initialType === "tv" ? "tv" : "movie", initialTmdbId).then((item) => {
        if (item) setSelectedTitle(item);
      });
    } else if (!selectedTitle && catalog.length) {
      const topPick = catalog.find((m) => m.trending && m.poster) || catalog[0];
      if (topPick) setSelectedTitle(topPick);
    }
  }, [initialTmdbId, initialType, catalog]);

  useEffect(() => {
    if (!initialCode) {
      setPreviewRoom(null);
      setPreviewLoading(false);
      setPreviewError("");
      return;
    }
    let active = true;
    setPreviewLoading(true);
    setPreviewError("");
    fetchPartyState(initialCode)
      .then((room) => {
        if (!active) return;
        setPreviewRoom(room);
        setPreviewLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setPreviewError(err.message || "Room not found or has ended.");
        setPreviewLoading(false);
      });
    return () => { active = false; };
  }, [initialCode]);

  const pickerResults = useMemo(() => {
    const q = catalogQuery.trim().toLowerCase();
    if (!q) {
      return catalog
        .filter((it) => it.trending || (it.rating || 0) >= 8.0)
        .slice(0, 8);
    }
    return catalog
      .filter((it) => String(it.title || "").toLowerCase().includes(q))
      .slice(0, 12);
  }, [catalog, catalogQuery]);

  function switchMode(next) {
    setMode(next);
    setJoinError("");
    setCreateError("");
    setPasteNotice("");
    requestAnimationFrame(() => {
      if (next === "join") joinInputRef.current?.focus();
      else hostSearchRef.current?.focus();
    });
  }

  function handleTabKeyDown(e) {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      switchMode(mode === "join" ? "host" : "join");
    }
  }

  function applyPastedText(raw) {
    const cleaned = normalizePartyCode(raw);
    if (!cleaned) {
      setJoinError("Could not find a room code in that text.");
      return false;
    }
    setJoinCode(cleaned);
    setJoinError("");
    setPasteNotice("Code pasted");
    setTimeout(() => setPasteNotice(""), 1600);
    return true;
  }

  function handleCodePaste(e) {
    const raw = e.clipboardData?.getData("text") || "";
    if (!raw) return;
    e.preventDefault();
    applyPastedText(raw);
  }

  async function handlePasteButton() {
    setJoinError("");
    try {
      if (!navigator.clipboard?.readText) {
        throw new Error("Clipboard read unavailable");
      }
      const text = await navigator.clipboard.readText();
      if (!text || !text.trim()) {
        setJoinError("Your clipboard is empty. Copy a room code first.");
        return;
      }
      applyPastedText(text);
      joinInputRef.current?.focus();
    } catch {
      setJoinError("Paste blocked by browser. Click the field and press Cmd/Ctrl+V.");
      joinInputRef.current?.focus();
    }
  }

  async function handleCopyRoom(kind, codeValue) {
    const value = kind === "code"
      ? codeValue
      : `${location.origin}/party/${encodeURIComponent(codeValue)}`;
    try {
      await copyTextSafe(value);
      setCopiedKind(kind);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedKind(""), 1800);
    } catch {
      setCreateError(kind === "code" ? `Code: ${value}` : value);
    }
  }

  async function handleJoinSubmit(e) {
    e.preventDefault();
    const clean = normalizePartyCode(joinCode || initialCode);
    if (!clean || clean.length < 4) {
      setJoinError("Enter the 6-character room code shared by your host.");
      joinInputRef.current?.focus();
      return;
    }
    setJoinBusy(true);
    setJoinError("");
    try {
      const res = await joinPartyRoom({
        code: clean,
        name: displayName.trim() || undefined,
      });
      navigate(watchPathForRoom(res.room));
    } catch (err) {
      setJoinError(err.message || "Could not join that room. Check the code and try again.");
    } finally {
      setJoinBusy(false);
    }
  }

  async function handleCreateSubmit(e) {
    e.preventDefault();
    if (!selectedTitle?.tmdbId) {
      setCreateError("Select a movie or show first.");
      return;
    }
    setCreateBusy(true);
    setCreateError("");
    try {
      const res = await createPartyRoom({
        name: displayName.trim() || undefined,
        media: {
          type: selectedTitle.type === "tv" ? "tv" : "movie",
          tmdbId: String(selectedTitle.tmdbId),
          title: selectedTitle.title,
          year: selectedTitle.year || "",
          poster: selectedTitle.poster || "",
          still: selectedTitle.still || "",
          season: selectedTitle.type === "tv" ? Math.max(1, Number(initialSeason) || 1) : 1,
          episode: selectedTitle.type === "tv" ? Math.max(1, Number(initialEpisode) || 1) : 1,
          serverId: getPreferredSyncProviderId(getPreferredProvider()),
        },
      });
      setCreatedRoom(res.room);
      setCopiedKind("");
    } catch (err) {
      setCreateError(err.message || "Could not create a room right now.");
    } finally {
      setCreateBusy(false);
    }
  }

  const savedCreds = initialCode ? getStoredPartyCreds(initialCode) : null;

  // Focused Invite Landing when opening /party/<CODE>
  if (initialCode) {
    const media = previewRoom?.media || {};
    const hostMember = (previewRoom?.members || []).find((m) => m.role === "admin");
    const viewerCount = previewRoom?.members?.length || 1;

    return html`
      <section class="wrap party-lobby-wrap" aria-labelledby="party-invite-title">
        <div class="party-center-shell">
          <div class="party-card party-invite-card">
            <div class="party-card-header">
              <span class="party-eyebrow">
                <span class=${"party-status-dot" + (previewRoom ? " is-live" : "")} aria-hidden="true"></span>
                ${previewLoading ? "Checking invite" : previewRoom ? "Room invite" : "Room unavailable"}
              </span>
              <h1 class="party-title" id="party-invite-title">
                ${previewLoading
                  ? `Room ${initialCode}`
                  : previewRoom
                    ? (media.title || "Watch Together")
                    : `Room ${initialCode} ended`}
              </h1>
              <p class="party-subtitle">
                ${previewLoading
                  ? "Looking up room details…"
                  : previewRoom
                    ? `Hosted by ${hostMember?.name || "Host"} · ${viewerCount} ${viewerCount === 1 ? "viewer" : "viewers"}`
                    : (previewError || "Ask your host for a new room code or link.")}
              </p>
            </div>

            ${previewRoom ? html`
              <div class="party-invite-media">
                <img
                  class="party-invite-poster"
                  src=${media.poster || fallbackPosterDataUri(media.title, media.type)}
                  alt=""
                  width="80"
                  height="120"
                  onError=${(e) => { e.currentTarget.src = fallbackPosterDataUri(media.title, media.type); }}
                />
                <div class="party-invite-details">
                  <span class="party-code-chip">${previewRoom.code}</span>
                  <span class="party-media-meta">
                    ${media.type === "tv" ? `Series · S${media.season || 1}E${media.episode || 1}` : "Movie"}${media.year ? ` · ${media.year}` : ""}
                  </span>
                </div>
              </div>

              <form class="party-form" onSubmit=${handleJoinSubmit} novalidate>
                <div class="party-field">
                  <label class="party-label" for="party-invite-name">Your name <span class="party-optional">optional</span></label>
                  <input
                    id="party-invite-name"
                    type="text"
                    class="text-input party-input"
                    maxlength="28"
                    placeholder="Shown in room chat"
                    value=${displayName}
                    onInput=${(e) => setDisplayName(e.currentTarget.value)}
                  />
                </div>

                ${joinError ? html`<p class="party-error-msg" role="alert">${joinError}</p>` : null}

                <button type="submit" class="solid-button party-submit-btn" disabled=${joinBusy}>
                  ${joinBusy
                    ? "Joining…"
                    : savedCreds?.role === "admin"
                      ? "Rejoin as host"
                      : "Join screening"}
                </button>
              </form>

              <button
                type="button"
                class="party-link-btn"
                onClick=${() => navigate("/party")}
              >
                Enter a different code
              </button>
            ` : !previewLoading ? html`
              <button type="button" class="solid-button party-submit-btn" onClick=${() => navigate("/party")}>
                Back to Watch Together
              </button>
            ` : null}
          </div>
        </div>
      </section>
    `;
  }

  // Calm Room Ready handoff after a host creates a room in the lobby
  if (createdRoom) {
    const media = createdRoom.media || {};
    return html`
      <section class="wrap party-lobby-wrap" aria-labelledby="party-ready-title">
        <div class="party-center-shell">
          <div class="party-card party-ready-card">
            <div class="party-card-header">
              <span class="party-eyebrow">
                <span class="party-status-dot is-live" aria-hidden="true"></span>
                Room ready
              </span>
              <h1 class="party-title" id="party-ready-title">Share this code</h1>
              <p class="party-subtitle">Anyone with this code can join and watch with you.</p>
            </div>

            <div class="party-ready-code-box" aria-label=${`Room code ${createdRoom.code}`}>
              <strong class="party-ready-code">${createdRoom.code}</strong>
              <div class="party-ready-copy-row">
                <button
                  type="button"
                  class="tone-button party-copy-btn"
                  onClick=${() => handleCopyRoom("code", createdRoom.code)}
                >
                  <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href=${copiedKind === "code" ? "#i-check" : "#i-copy"}></use></svg>
                  <span>${copiedKind === "code" ? "Copied code" : "Copy code"}</span>
                </button>
                <button
                  type="button"
                  class="tone-button party-copy-btn"
                  onClick=${() => handleCopyRoom("link", createdRoom.code)}
                >
                  <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href=${copiedKind === "link" ? "#i-check" : "#i-link"}></use></svg>
                  <span>${copiedKind === "link" ? "Copied link" : "Copy link"}</span>
                </button>
              </div>
            </div>

            <div class="party-selected-preview">
              <img
                src=${media.poster || fallbackPosterDataUri(media.title, media.type)}
                alt=""
                width="44"
                height="66"
                onError=${(e) => { e.currentTarget.src = fallbackPosterDataUri(media.title, media.type); }}
              />
              <div class="party-selected-meta">
                <strong class="od-truncate">${media.title}</strong>
                <span>${media.type === "tv" ? `Series · S${media.season || 1}E${media.episode || 1}` : "Movie"}${media.year ? ` · ${media.year}` : ""}</span>
              </div>
            </div>

            ${createError ? html`<p class="party-error-msg" role="alert">${createError}</p>` : null}

            <button
              type="button"
              class="solid-button party-submit-btn"
              onClick=${() => navigate(watchPathForRoom(createdRoom))}
            >
              Enter screening room
            </button>

            <button
              type="button"
              class="party-link-btn"
              onClick=${() => {
                setCreatedRoom(null);
                setCopiedKind("");
              }}
            >
              Create another room
            </button>
          </div>
        </div>
      </section>
    `;
  }

  return html`
    <section class="wrap party-lobby-wrap" aria-labelledby="party-hub-title">
      <div class="party-center-shell">
        <div class="party-lobby-head">
          <h1 class="party-title" id="party-hub-title">Watch Together</h1>
          <p class="party-subtitle">Paste a room code to join, or host a movie and share yours.</p>
        </div>

        <div class="party-card">
          <div class="party-segmented" role="tablist" aria-label="Watch Together mode" onKeyDown=${handleTabKeyDown}>
            <button
              type="button"
              role="tab"
              id="party-tab-join"
              aria-selected=${String(mode === "join")}
              aria-controls="party-panel-join"
              tabindex=${mode === "join" ? 0 : -1}
              class=${"party-seg-btn" + (mode === "join" ? " is-active" : "")}
              onClick=${() => switchMode("join")}
            >
              Join
            </button>
            <button
              type="button"
              role="tab"
              id="party-tab-host"
              aria-selected=${String(mode === "host")}
              aria-controls="party-panel-host"
              tabindex=${mode === "host" ? 0 : -1}
              class=${"party-seg-btn" + (mode === "host" ? " is-active" : "")}
              onClick=${() => switchMode("host")}
            >
              Host
            </button>
          </div>

          <form
            id="party-panel-join"
            role="tabpanel"
            aria-labelledby="party-tab-join"
            class="party-form"
            hidden=${mode !== "join"}
            onSubmit=${handleJoinSubmit}
            novalidate
          >
            <div class="party-field">
              <div class="party-label-row">
                <label class="party-label" for="join-room-code">Room code</label>
                ${pasteNotice ? html`<span class="party-paste-status" role="status">${pasteNotice}</span>` : null}
              </div>
              <div class="party-code-input-wrap">
                <input
                  ref=${joinInputRef}
                  id="join-room-code"
                  type="text"
                  class="party-code-input"
                  maxlength="120"
                  placeholder="K7M9TX"
                  value=${joinCode}
                  onPaste=${handleCodePaste}
                  onInput=${(e) => {
                    const next = normalizePartyCode(e.currentTarget.value);
                    setJoinCode(next);
                    if (joinError) setJoinError("");
                  }}
                  autocomplete="off"
                  autocapitalize="characters"
                  spellcheck="false"
                  aria-describedby="join-code-hint"
                />
                <button
                  type="button"
                  class="party-paste-btn"
                  onClick=${handlePasteButton}
                  aria-label="Paste room code from clipboard"
                >
                  <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-paste"></use></svg>
                  <span>Paste</span>
                </button>
              </div>
              <p class="party-hint" id="join-code-hint">Works with a 6-character code or a full invite link.</p>
            </div>

            <div class="party-field">
              <label class="party-label" for="join-member-name">Your name <span class="party-optional">optional</span></label>
              <input
                id="join-member-name"
                type="text"
                class="text-input party-input"
                maxlength="28"
                placeholder="Shown in room chat"
                value=${displayName}
                onInput=${(e) => setDisplayName(e.currentTarget.value)}
              />
            </div>

            ${joinError ? html`<p class="party-error-msg" role="alert">${joinError}</p>` : null}

            <button type="submit" class="solid-button party-submit-btn" disabled=${joinBusy}>
              ${joinBusy ? "Joining…" : "Join room"}
            </button>
          </form>

          <form
            id="party-panel-host"
            role="tabpanel"
            aria-labelledby="party-tab-host"
            class="party-form"
            hidden=${mode !== "host"}
            onSubmit=${handleCreateSubmit}
            novalidate
          >
            <div class="party-field">
              <label class="party-label" for="party-title-search">Movie or show</label>
              <div class="party-search-wrap">
                <svg class="od-icon party-search-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-search"></use></svg>
                <input
                  ref=${hostSearchRef}
                  id="party-title-search"
                  type="search"
                  class="text-input party-input party-search-input"
                  placeholder="Search titles…"
                  value=${catalogQuery}
                  onInput=${(e) => setCatalogQuery(e.currentTarget.value)}
                  autocomplete="off"
                />
              </div>
            </div>

            <div class="party-picker-list" role="listbox" aria-label="Choose a movie or show">
              ${pickerResults.length ? pickerResults.map((item) => {
                const isPicked = selectedTitle && item.tmdbId === selectedTitle.tmdbId && item.type === selectedTitle.type;
                return html`
                  <button
                    key=${`${item.type}:${item.tmdbId}`}
                    type="button"
                    role="option"
                    aria-selected=${String(Boolean(isPicked))}
                    class=${"party-picker-row" + (isPicked ? " is-picked" : "")}
                    onClick=${() => {
                      setSelectedTitle(item);
                      setCreateError("");
                    }}
                  >
                    <img
                      src=${item.poster || fallbackPosterDataUri(item.title, item.type)}
                      alt=""
                      width="34"
                      height="50"
                      onError=${(e) => { e.currentTarget.src = fallbackPosterDataUri(item.title, item.type); }}
                    />
                    <span class="party-picker-meta">
                      <strong class="od-truncate">${item.title}</strong>
                      <span>${item.type === "tv" ? "Series" : "Movie"}${item.year ? ` · ${item.year}` : ""}</span>
                    </span>
                    <span class="party-picker-check" aria-hidden="true">
                      ${isPicked ? html`<svg class="od-icon" viewBox="0 0 24 24"><use href="#i-check"></use></svg>` : null}
                    </span>
                  </button>
                `;
              }) : html`
                <p class="party-picker-empty">No matching titles found.</p>
              `}
            </div>

            <div class="party-field">
              <label class="party-label" for="host-member-name">Host name <span class="party-optional">optional</span></label>
              <input
                id="host-member-name"
                type="text"
                class="text-input party-input"
                maxlength="28"
                placeholder="Host"
                value=${displayName}
                onInput=${(e) => setDisplayName(e.currentTarget.value)}
              />
            </div>

            ${createError ? html`<p class="party-error-msg" role="alert">${createError}</p>` : null}

            <button type="submit" class="solid-button party-submit-btn" disabled=${createBusy || !selectedTitle}>
              ${createBusy ? "Creating room…" : "Create room"}
            </button>
          </form>
        </div>
      </div>
    </section>
  `;
}
