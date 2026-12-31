import { html, useState, useEffect, useRef, useMemo } from "../ui.js";
import { ORDERED_PROVIDERS, getProvider } from "../providers.js";
import {
  getSettings,
  getThemeSetting,
  setThemeSetting,
  updateSettings,
  resetAllSettings,
  subscribeSettings,
  ACCENT_THEME_OPTIONS,
  REELS_FEED_OPTIONS,
  PARTY_NAME_KEY,
} from "../settings.js?v=3";
import {
  getPreferredProvider,
  setPreferredProvider,
  getStorageStats,
  resetTitleProviders,
  clearWatchHistory,
  exportUserData,
  importUserData,
} from "../storage.js";
import { getDefaultMemberName, saveMemberName } from "../partyClient.js?v=3";

const TABS = [
  { id: "playback", label: "Playback", icon: "#i-play" },
  { id: "appearance", label: "Appearance", icon: "#i-palette" },
  { id: "reels", label: "Reels & Party", icon: "#i-reels" },
  { id: "data", label: "Data & Privacy", icon: "#i-database" },
];

let localToastTimer = 0;
function showAppToast(message) {
  const box = document.getElementById("toast");
  if (!box) return;
  clearTimeout(localToastTimer);
  box.textContent = message;
  box.hidden = false;
  localToastTimer = window.setTimeout(() => {
    box.hidden = true;
  }, 2400);
}

function readPartyDisplayName() {
  try {
    return localStorage.getItem(PARTY_NAME_KEY) || getDefaultMemberName() || "";
  } catch {
    return getDefaultMemberName() || "";
  }
}

function ToggleRow({ id, label, help, checked, onChange }) {
  return html`
    <div class="settings-row">
      <div class="settings-label-block od-field od-fill">
        <label class="settings-label" for=${id}>${label}</label>
        <p class="settings-help" id=${`${id}-help`}>${help}</p>
      </div>
      <button
        type="button"
        role="switch"
        id=${id}
        class="settings-switch od-fixed"
        aria-checked=${String(Boolean(checked))}
        aria-describedby=${`${id}-help`}
        onClick=${() => onChange(!checked)}
      ></button>
    </div>
  `;
}

function SegmentedControl({ label, value, options, onChange }) {
  return html`
    <div class="settings-segmented od-fixed" role="group" aria-label=${label}>
      ${options.map((opt) => html`
        <button
          key=${opt.value}
          type="button"
          class="settings-seg-btn"
          aria-pressed=${String(value === opt.value)}
          onClick=${() => onChange(opt.value)}
        >
          ${opt.icon ? html`<svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href=${opt.icon}></use></svg>` : null}
          <span>${opt.label}</span>
        </button>
      `)}
    </div>
  `;
}

export function SettingsDialogContent({ dialogId = "settings-dialog" }) {
  const [activeTab, setActiveTab] = useState("playback");
  const [settings, setSettings] = useState(() => getSettings());
  const [theme, setTheme] = useState(() => getThemeSetting());
  const [defaultServer, setDefaultServer] = useState(() => getPreferredProvider());
  const [partyName, setPartyName] = useState(() => readPartyDisplayName());
  const [partySavedMsg, setPartySavedMsg] = useState("");
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [stats, setStats] = useState(() => getStorageStats());
  const [statusBanner, setStatusBanner] = useState(null); // { tone: "success" | "error", text }
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);
  const [confirmResetSettings, setConfirmResetSettings] = useState(false);

  const tabRefs = useRef({});
  const accentRefs = useRef({});
  const paneRef = useRef(null);
  const fileInputRef = useRef(null);
  const clearTimerRef = useRef(0);
  const resetTimerRef = useRef(0);
  const partyMsgTimerRef = useRef(0);

  const refreshLiveState = () => {
    setSettings(getSettings());
    setTheme(getThemeSetting());
    setDefaultServer(getPreferredProvider());
    setPartyName(readPartyDisplayName());
    setStats(getStorageStats());
    setConfirmClearHistory(false);
    setConfirmResetSettings(false);
    setStatusBanner(null);
    setPartySavedMsg("");
  };

  useEffect(() => {
    const unsub = subscribeSettings(({ settings: next, changedKeys, source }) => {
      setSettings(next);
      if (changedKeys.includes("theme") || source === "storage" || source === "import") {
        setTheme(getThemeSetting());
      }
      if (changedKeys.includes("partyDisplayName") || source === "storage" || source === "import") {
        setPartyName(readPartyDisplayName());
      }
    });

    const onWatchUpdated = () => setStats(getStorageStats());
    const onFavoritesStorage = (e) => {
      if (!e.key || e.key.includes("favorites")) setStats(getStorageStats());
    };

    window.addEventListener("moodmovie:watch-updated", onWatchUpdated);
    window.addEventListener("storage", onFavoritesStorage);

    const dialogEl = document.getElementById(dialogId);
    let observer = null;
    if (dialogEl && window.MutationObserver) {
      observer = new MutationObserver(() => {
        if (dialogEl.open) refreshLiveState();
      });
      observer.observe(dialogEl, { attributes: true, attributeFilter: ["open"] });
    }

    return () => {
      unsub();
      window.removeEventListener("moodmovie:watch-updated", onWatchUpdated);
      window.removeEventListener("storage", onFavoritesStorage);
      observer?.disconnect();
      clearTimeout(clearTimerRef.current);
      clearTimeout(resetTimerRef.current);
      clearTimeout(partyMsgTimerRef.current);
    };
  }, [dialogId]);

  useEffect(() => {
    if (paneRef.current) paneRef.current.scrollTop = 0;
  }, [activeTab]);

  useEffect(() => {
    if (!confirmClearHistory) return undefined;
    clearTimerRef.current = window.setTimeout(() => setConfirmClearHistory(false), 4000);
    return () => clearTimeout(clearTimerRef.current);
  }, [confirmClearHistory]);

  useEffect(() => {
    if (!confirmResetSettings) return undefined;
    resetTimerRef.current = window.setTimeout(() => setConfirmResetSettings(false), 4000);
    return () => clearTimeout(resetTimerRef.current);
  }, [confirmResetSettings]);

  const selectedProvider = useMemo(
    () => getProvider(defaultServer) || ORDERED_PROVIDERS[0],
    [defaultServer]
  );

  function handleTabKeyDown(e, index) {
    let nextIndex = -1;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") nextIndex = (index + 1) % TABS.length;
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") nextIndex = (index - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") nextIndex = 0;
    else if (e.key === "End") nextIndex = TABS.length - 1;
    if (nextIndex >= 0) {
      e.preventDefault();
      const target = TABS[nextIndex];
      setActiveTab(target.id);
      tabRefs.current[target.id]?.focus();
    }
  }

  function setToggle(key, nextValue, toastLabel) {
    updateSettings({ [key]: Boolean(nextValue) });
    if (toastLabel) showAppToast(toastLabel);
  }

  function handleServerChange(nextId) {
    setDefaultServer(nextId);
    setPreferredProvider(nextId);
    const p = getProvider(nextId);
    showAppToast(`Default server: ${p?.name || nextId}`);
  }

  function handleThemeChange(nextTheme) {
    setTheme(nextTheme);
    setThemeSetting(nextTheme);
    showAppToast(nextTheme === "light" ? "Light theme enabled" : "Dark theme enabled");
  }

  function handleAccentChange(nextAccent) {
    updateSettings({ accentTheme: nextAccent });
    const label = ACCENT_THEME_OPTIONS.find((opt) => opt.id === nextAccent)?.label || nextAccent;
    showAppToast(`Accent color: ${label}`);
  }

  function handleAccentKeyDown(e, index) {
    let nextIndex = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") nextIndex = (index + 1) % ACCENT_THEME_OPTIONS.length;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") nextIndex = (index - 1 + ACCENT_THEME_OPTIONS.length) % ACCENT_THEME_OPTIONS.length;
    else if (e.key === "Home") nextIndex = 0;
    else if (e.key === "End") nextIndex = ACCENT_THEME_OPTIONS.length - 1;
    if (nextIndex >= 0) {
      e.preventDefault();
      const target = ACCENT_THEME_OPTIONS[nextIndex];
      handleAccentChange(target.id);
      accentRefs.current[target.id]?.focus();
    }
  }

  function handleMotionChange(mode) {
    updateSettings({ motionMode: mode });
    const label = mode === "reduced" ? "Reduced motion" : mode === "full" ? "Full motion" : "System motion";
    showAppToast(`${label} applied`);
  }

  function handlePartyNameSave(e) {
    if (e) e.preventDefault();
    const clean = partyName.trim().slice(0, 28);
    setPartyName(clean);
    if (clean) {
      saveMemberName(clean);
    } else {
      try {
        localStorage.removeItem(PARTY_NAME_KEY);
      } catch {
        // ignore
      }
    }
    try {
      window.dispatchEvent(new CustomEvent("moodmovie:settings-updated", {
        detail: { settings: getSettings(), changedKeys: ["partyDisplayName"], source: "local" },
      }));
    } catch {
      // ignore
    }
    clearTimeout(partyMsgTimerRef.current);
    setPartySavedMsg(clean ? `Saved as "${clean}"` : "Cleared saved party name");
    partyMsgTimerRef.current = window.setTimeout(() => setPartySavedMsg(""), 2500);
    showAppToast(clean ? "Party name saved" : "Party name cleared");
  }

  function handleExportData() {
    try {
      const backup = exportUserData();
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const dateStr = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `moodmoviebot-backup-${dateStr}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatusBanner({ tone: "success", text: "Backup downloaded successfully." });
      showAppToast("Data exported");
    } catch {
      setStatusBanner({ tone: "error", text: "Unable to create backup file in this browser." });
    }
  }

  async function handleImportFile(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const restored = importUserData(parsed);
      setSettings(getSettings());
      setTheme(getThemeSetting());
      setDefaultServer(getPreferredProvider());
      setPartyName(readPartyDisplayName());
      setStats(getStorageStats());
      setStatusBanner({
        tone: "success",
        text: restored.length
          ? `Restored: ${restored.join(", ")}.`
          : "Backup loaded with no changes needed.",
      });
      showAppToast("Backup imported");
    } catch (err) {
      setStatusBanner({
        tone: "error",
        text: err instanceof SyntaxError
          ? "Invalid JSON file. Choose a MoodMovieBot backup export."
          : (err?.message || "Could not import that backup file."),
      });
    }
  }

  function handleResetServerOverrides() {
    const removed = resetTitleProviders();
    setStats(getStorageStats());
    setStatusBanner({
      tone: "success",
      text: removed > 0
        ? `Cleared ${removed} per-title server override${removed === 1 ? "" : "s"}. Your default server will apply everywhere.`
        : "No per-title server overrides are currently saved.",
    });
    showAppToast(removed > 0 ? "Server picks reset" : "Nothing to reset");
  }

  function handleClearHistoryClick() {
    if (!confirmClearHistory) {
      setConfirmClearHistory(true);
      return;
    }
    setConfirmClearHistory(false);
    clearWatchHistory();
    setStats(getStorageStats());
    setStatusBanner({
      tone: "success",
      text: "Watch history and signals cleared. Favorites and settings were kept.",
    });
    showAppToast("Watch history cleared");
  }

  function handleResetAllSettingsClick() {
    if (!confirmResetSettings) {
      setConfirmResetSettings(true);
      return;
    }
    setConfirmResetSettings(false);
    const defaults = resetAllSettings();
    setSettings(defaults);
    setStatusBanner({
      tone: "success",
      text: "All preferences restored to their defaults.",
    });
    showAppToast("Settings reset to defaults");
  }

  function handleOpenPrivacy() {
    const settingsDialog = document.getElementById(dialogId);
    const privacyDialog = document.getElementById("privacy-dialog");
    if (settingsDialog?.open) settingsDialog.close();
    if (privacyDialog && !privacyDialog.open) privacyDialog.showModal();
  }

  return html`
    <div class="settings-shell">
      <nav class="settings-rail" role="tablist" aria-label="Settings categories" aria-orientation="vertical">
        ${TABS.map((tab, idx) => html`
          <button
            key=${tab.id}
            ref=${(el) => { tabRefs.current[tab.id] = el; }}
            type="button"
            role="tab"
            id=${`settings-tab-${tab.id}`}
            class="settings-tab"
            aria-selected=${String(activeTab === tab.id)}
            aria-controls=${`settings-panel-${tab.id}`}
            tabIndex=${activeTab === tab.id ? 0 : -1}
            onClick=${() => setActiveTab(tab.id)}
            onKeyDown=${(e) => handleTabKeyDown(e, idx)}
          >
            <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href=${tab.icon}></use></svg>
            <span>${tab.label}</span>
          </button>
        `)}
        <p class="settings-rail-note">All preferences save automatically in this browser with no API key required.</p>
      </nav>

      <div class="settings-pane" ref=${paneRef}>
        ${activeTab === "playback" ? html`
          <section
            class="settings-section"
            role="tabpanel"
            id="settings-panel-playback"
            aria-labelledby="settings-tab-playback"
          >
            <div class="settings-section-head">
              <h3>Playback</h3>
              <p>Control default streaming servers, failover behavior, and watch player layout.</p>
            </div>

            <div class="settings-row is-stacked">
              <div class="settings-label-block od-field">
                <label class="settings-label" for="default-server-select">Preferred default server</label>
                <p class="settings-help">Used first whenever you start a movie or show without a saved per-title pick.</p>
              </div>
              <select
                class="settings-select"
                id="default-server-select"
                value=${defaultServer}
                onChange=${(e) => handleServerChange(e.currentTarget.value)}
              >
                ${ORDERED_PROVIDERS.map((p, idx) => html`
                  <option key=${p.id} value=${p.id}>
                    ${idx + 1}. ${p.name} (${p.quality})
                  </option>
                `)}
              </select>
              <div class="settings-meta-note">
                <span class=${`settings-badge ${selectedProvider.sandboxCompatible ? "is-safe" : "is-warn"}`}>
                  ${selectedProvider.sandboxCompatible ? "Sandbox safe" : "Direct frame"}
                </span>
                <span>
                  ${selectedProvider.startupNote
                    || selectedProvider.clickNote
                    || `Quality: ${selectedProvider.qualityDetail || selectedProvider.quality}`}
                </span>
              </div>
            </div>

            <${ToggleRow}
              id="setting-auto-switch"
              label="Auto-switch on server error"
              help="Automatically try the next working server if a stream fails or takes too long to load."
              checked=${settings.autoSwitchServer}
              onChange=${(val) => setToggle("autoSwitchServer", val, val ? "Auto-switch enabled" : "Auto-switch paused")}
            />

            <${ToggleRow}
              id="setting-auto-check"
              label="Auto-check server availability"
              help="Test streaming providers before mounting the player. Turn off for faster startup."
              checked=${settings.autoCheckServers}
              onChange=${(val) => setToggle("autoCheckServers", val, val ? "Auto-check enabled" : "Auto-check skipped")}
            />

            <${ToggleRow}
              id="setting-theater-mode"
              label="Open player in theater mode"
              help="Start the Watch page in the expanded widescreen layout by default."
              checked=${settings.defaultTheaterMode}
              onChange=${(val) => setToggle("defaultTheaterMode", val, val ? "Default theater mode on" : "Standard player layout")}
            />

            <${ToggleRow}
              id="setting-watch-history"
              label="Track watch history"
              help="Save titles to Continue Watching and use viewing activity for recommendations."
              checked=${settings.trackWatchHistory}
              onChange=${(val) => setToggle("trackWatchHistory", val, val ? "Watch history enabled" : "Watch history paused")}
            />
          </section>
        ` : null}

        ${activeTab === "appearance" ? html`
          <section
            class="settings-section"
            role="tabpanel"
            id="settings-panel-appearance"
            aria-labelledby="settings-tab-appearance"
          >
            <div class="settings-section-head">
              <h3>Appearance</h3>
              <p>Tune lighting, animation intensity, and atmospheric effects across the dashboard.</p>
            </div>

            <div class="settings-row has-segmented">
              <div class="settings-label-block od-field od-fill">
                <span class="settings-label">Color theme</span>
                <p class="settings-help">Synced live with the sun/moon switch in the top header.</p>
              </div>
              <${SegmentedControl}
                label="Color theme"
                value=${theme}
                options=${[
                  { value: "dark", label: "Dark", icon: "#i-moon" },
                  { value: "light", label: "Light", icon: "#i-sun" },
                ]}
                onChange=${handleThemeChange}
              />
            </div>

            <div class="settings-row is-stacked">
              <div class="settings-label-block od-field">
                <span class="settings-label" id="setting-accent-label">Accent color</span>
                <p class="settings-help">Recolors buttons, active highlights, focus rings, and ambient glow across the app.</p>
              </div>
              <div class="settings-accent-grid" role="radiogroup" aria-labelledby="setting-accent-label">
                ${ACCENT_THEME_OPTIONS.map((opt, idx) => {
                  const selected = settings.accentTheme === opt.id;
                  return html`
                    <button
                      key=${opt.id}
                      ref=${(el) => { accentRefs.current[opt.id] = el; }}
                      type="button"
                      role="radio"
                      class="settings-accent-btn"
                      data-accent-option=${opt.id}
                      aria-checked=${String(selected)}
                      tabIndex=${selected ? 0 : -1}
                      onClick=${() => handleAccentChange(opt.id)}
                      onKeyDown=${(e) => handleAccentKeyDown(e, idx)}
                    >
                      <span class="settings-accent-swatch" style=${`--swatch:${opt.swatch}`} aria-hidden="true">
                        ${selected ? html`<svg class="od-icon" viewBox="0 0 24 24"><use href="#i-check"></use></svg>` : null}
                      </span>
                      <span class="settings-accent-name">${opt.label}</span>
                    </button>
                  `;
                })}
              </div>
            </div>

            <div class="settings-row has-segmented">
              <div class="settings-label-block od-field od-fill">
                <span class="settings-label">Motion & animations</span>
                <p class="settings-help">Immediately pauses ambient transitions, snow drift, and hero reel rotation when reduced.</p>
              </div>
              <${SegmentedControl}
                label="Motion and animations"
                value=${settings.motionMode}
                options=${[
                  { value: "system", label: "System" },
                  { value: "full", label: "Full" },
                  { value: "reduced", label: "Reduced" },
                ]}
                onChange=${handleMotionChange}
              />
            </div>

            <${ToggleRow}
              id="setting-snowfall"
              label="Winter snowfall effect"
              help="Show the falling snow overlay and interactive snowbank on the Discover page."
              checked=${settings.snowfall}
              onChange=${(val) => setToggle("snowfall", val, val ? "Snowfall enabled" : "Snowfall turned off")}
            />

            <${ToggleRow}
              id="setting-tv-mode"
              label="TV mode"
              help="Customize the entire website into a minimal, remote-friendly 10-foot cinema interface."
              checked=${settings.tvMode}
              onChange=${(val) => setToggle("tvMode", val, val ? "TV Mode enabled" : "Switched to standard view")}
            />

            <${ToggleRow}
              id="setting-hero-trailers"
              label="Hero background trailers"
              help="Autoplay muted preview trailers behind the featured title on the home banner."
              checked=${settings.heroTrailers}
              onChange=${(val) => setToggle("heroTrailers", val, val ? "Hero trailers on" : "Hero trailers off")}
            />
          </section>
        ` : null}

        ${activeTab === "reels" ? html`
          <section
            class="settings-section"
            role="tabpanel"
            id="settings-panel-reels"
            aria-labelledby="settings-tab-reels"
          >
            <div class="settings-section-head">
              <h3>Reels & Party</h3>
              <p>Set how trailer Reels open and keep your Watch Together name ready.</p>
            </div>

            <div class="settings-row has-segmented">
              <div class="settings-label-block od-field od-fill">
                <span class="settings-label">Reels default sound</span>
                <p class="settings-help">Choose whether trailers start muted or with sound when opening Reels.</p>
              </div>
              <${SegmentedControl}
                label="Reels default sound"
                value=${settings.reelsMuted ? "muted" : "unmuted"}
                options=${[
                  { value: "muted", label: "Muted", icon: "#i-volume-off" },
                  { value: "unmuted", label: "Unmuted", icon: "#i-volume" },
                ]}
                onChange=${(val) => {
                  const muted = val === "muted";
                  updateSettings({ reelsMuted: muted });
                  showAppToast(muted ? "Reels start muted" : "Reels start with sound");
                }}
              />
            </div>

            <${ToggleRow}
              id="setting-reels-autoscroll"
              label="Reels auto-scroll next"
              help="Automatically advance to the next trailer when the current one ends. Synced with the Reels menu."
              checked=${settings.reelsAutoScroll}
              onChange=${(val) => setToggle("reelsAutoScroll", val, val ? "Auto-scroll enabled" : "Auto-scroll off")}
            />

            <div class="settings-row has-segmented">
              <div class="settings-label-block od-field od-fill">
                <span class="settings-label">Reels default frame</span>
                <p class="settings-help">Pick full widescreen trailers (16:9) or edge-to-edge vertical fill (9:16).</p>
              </div>
              <${SegmentedControl}
                label="Reels default frame"
                value=${settings.reelsFitMode}
                options=${[
                  { value: "wide", label: "16:9 Fit" },
                  { value: "fill", label: "9:16 Fill" },
                ]}
                onChange=${(val) => {
                  updateSettings({ reelsFitMode: val });
                  showAppToast(val === "fill" ? "Default: 9:16 Fill" : "Default: 16:9 Fit");
                }}
              />
            </div>

            <div class="settings-row has-select-inline">
              <div class="settings-label-block od-field od-fill">
                <label class="settings-label" for="setting-reels-feed">Default Reels feed</label>
                <p class="settings-help">Starting filter shown when you open Reels from the top navigation.</p>
              </div>
              <select
                class="settings-select settings-select-inline od-fixed"
                id="setting-reels-feed"
                value=${settings.reelsDefaultFeed}
                onChange=${(e) => {
                  const val = e.currentTarget.value;
                  updateSettings({ reelsDefaultFeed: val });
                  const label = REELS_FEED_OPTIONS.find((o) => o.id === val)?.label || val;
                  showAppToast(`Default feed: ${label}`);
                }}
              >
                ${REELS_FEED_OPTIONS.map((opt) => html`
                  <option key=${opt.id} value=${opt.id}>${opt.label}</option>
                `)}
              </select>
            </div>

            <form class="settings-row is-stacked" onSubmit=${handlePartyNameSave}>
              <div class="settings-label-block od-field">
                <label class="settings-label" for="setting-party-name">Watch Party display name</label>
                <p class="settings-help">Shown to friends in Watch Together rooms and synced with the party lobby.</p>
              </div>
              <div class="settings-inline-form">
                <input
                  type="text"
                  id="setting-party-name"
                  class="settings-input"
                  maxLength="28"
                  placeholder="Enter your party nickname"
                  value=${partyName}
                  onInput=${(e) => setPartyName(e.currentTarget.value)}
                />
                <button type="submit" class="tone-button">Save name</button>
              </div>
              ${partySavedMsg ? html`<p class="settings-help" role="status">${partySavedMsg}</p>` : null}
            </form>

            <div class="settings-row is-stacked">
              <div class="settings-disclosure">
                <button
                  type="button"
                  class="settings-disclosure-trigger"
                  aria-expanded=${String(shortcutsOpen)}
                  aria-controls="settings-shortcuts-panel"
                  onClick=${() => setShortcutsOpen((o) => !o)}
                >
                  <span class="settings-disclosure-lead">
                    <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-keyboard"></use></svg>
                    <span>Keyboard shortcuts reference</span>
                  </span>
                  <svg class="od-icon settings-disclosure-chevron" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron-down"></use></svg>
                </button>
                ${shortcutsOpen ? html`
                  <div class="settings-shortcuts-grid" id="settings-shortcuts-panel">
                    <div class="settings-shortcut-group">
                      <h4>Search & Dialogs</h4>
                      <div class="settings-shortcut-item"><span>Focus search</span><kbd>/</kbd></div>
                      <div class="settings-shortcut-item"><span>Close dialog</span><kbd>Esc</kbd></div>
                      <div class="settings-shortcut-item"><span>TV mode</span><kbd>T</kbd></div>
                      <div class="settings-shortcut-item"><span>TV mode (on Watch)</span><kbd>Shift+T</kbd></div>
                    </div>
                    <div class="settings-shortcut-group">
                      <h4>Watch Player</h4>
                      <div class="settings-shortcut-item"><span>Next server</span><kbd>N</kbd></div>
                      <div class="settings-shortcut-item"><span>Reload player</span><kbd>R</kbd></div>
                      <div class="settings-shortcut-item"><span>Theater mode</span><kbd>T</kbd></div>
                      <div class="settings-shortcut-item"><span>Prev / next ep</span><kbd>[ / ]</kbd></div>
                    </div>
                    <div class="settings-shortcut-group">
                      <h4>Reels</h4>
                      <div class="settings-shortcut-item"><span>Prev / next reel</span><kbd>↑ / ↓</kbd></div>
                      <div class="settings-shortcut-item"><span>Vim scroll</span><kbd>J / K</kbd></div>
                      <div class="settings-shortcut-item"><span>Play / pause</span><kbd>Space</kbd></div>
                      <div class="settings-shortcut-item"><span>Mute / unmute</span><kbd>M</kbd></div>
                      <div class="settings-shortcut-item"><span>Save favorite</span><kbd>L</kbd></div>
                      <div class="settings-shortcut-item"><span>Switch frame</span><kbd>F</kbd></div>
                      <div class="settings-shortcut-item"><span>Player controls</span><kbd>C</kbd></div>
                      <div class="settings-shortcut-item"><span>Watch title</span><kbd>W</kbd></div>
                    </div>
                  </div>
                ` : null}
              </div>
            </div>
          </section>
        ` : null}

        ${activeTab === "data" ? html`
          <section
            class="settings-section"
            role="tabpanel"
            id="settings-panel-data"
            aria-labelledby="settings-tab-data"
          >
            <div class="settings-section-head">
              <h3>Data & Privacy</h3>
              <p>Inspect local storage, export or restore a JSON backup, and manage history safely.</p>
            </div>

            <div class="settings-stats" aria-label="Local data summary">
              <div class="settings-stat od-stat">
                <strong>${stats.favorites}</strong>
                <span>Saved favorites</span>
              </div>
              <div class="settings-stat od-stat">
                <strong>${stats.continueWatching}</strong>
                <span>Continue watching</span>
              </div>
              <div class="settings-stat od-stat">
                <strong>${stats.watchSignals}</strong>
                <span>Watch signals</span>
              </div>
              <div class="settings-stat od-stat">
                <strong>${stats.serverOverrides}</strong>
                <span>Server overrides</span>
              </div>
            </div>

            <div class="settings-row has-actions">
              <div class="settings-label-block od-field od-fill">
                <span class="settings-label">Backup & restore</span>
                <p class="settings-help">Export settings, favorites, watch history, watch signals, and party name as a JSON file.</p>
              </div>
              <div class="settings-action-group">
                <button type="button" class="settings-action-btn" onClick=${handleExportData}>
                  <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-download"></use></svg>
                  <span>Export my data</span>
                </button>
                <button type="button" class="settings-action-btn" onClick=${() => fileInputRef.current?.click()}>
                  <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-upload"></use></svg>
                  <span>Import backup</span>
                </button>
                <input
                  ref=${fileInputRef}
                  type="file"
                  accept="application/json,.json"
                  hidden
                  onChange=${handleImportFile}
                />
              </div>
            </div>

            <div class="settings-row has-actions">
              <div class="settings-label-block od-field od-fill">
                <span class="settings-label">Reset per-title server picks</span>
                <p class="settings-help">Clear remembered servers for individual movies and shows so your default server applies everywhere.</p>
              </div>
              <button type="button" class="settings-action-btn" onClick=${handleResetServerOverrides}>
                <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-reset"></use></svg>
                <span>Reset server picks</span>
              </button>
            </div>

            <div class="settings-row has-actions">
              <div class="settings-label-block od-field od-fill">
                <span class="settings-label">Clear watch history</span>
                <p class="settings-help">Removes Continue Watching and watch signals. Your Favorites and settings stay safe.</p>
              </div>
              <button
                type="button"
                class=${`settings-action-btn ${confirmClearHistory ? "is-confirming" : "is-danger"}`}
                onClick=${handleClearHistoryClick}
              >
                <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-trash"></use></svg>
                <span>${confirmClearHistory ? "Confirm clear?" : "Clear history"}</span>
              </button>
            </div>

            <div class="settings-row has-actions">
              <div class="settings-label-block od-field od-fill">
                <span class="settings-label">Reset all settings</span>
                <p class="settings-help">Restores default playback, appearance, and Reels preferences without deleting favorites.</p>
              </div>
              <button
                type="button"
                class=${`settings-action-btn ${confirmResetSettings ? "is-confirming" : "is-danger"}`}
                onClick=${handleResetAllSettingsClick}
              >
                <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-reset"></use></svg>
                <span>${confirmResetSettings ? "Confirm reset?" : "Reset settings"}</span>
              </button>
            </div>

            ${statusBanner ? html`
              <p class=${`settings-status is-${statusBanner.tone}`} role="status">${statusBanner.text}</p>
            ` : null}

            <div class="settings-row">
              <button type="button" class="settings-footer-link" onClick=${handleOpenPrivacy}>
                <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-shield"></use></svg>
                <span>View Privacy Policy</span>
              </button>
            </div>
          </section>
        ` : null}
      </div>
    </div>
  `;
}
