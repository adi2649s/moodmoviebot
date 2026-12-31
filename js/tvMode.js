/**
 * TV Mode controller & spatial D-Pad / remote navigation engine for MoodMovieBot.
 * Keeps desktop & mobile completely untouched when TV Mode is off.
 * When active, transforms the interface into a 10-foot cinema experience with
 * arrow-key spatial navigation, smooth overscan-safe scrolling, Back/Escape
 * navigation, fullscreen integration, live hero CTA sync, and a quiet hint pill.
 */

import {
  getSetting,
  setTvMode,
  toggleTvMode,
  subscribeSettings,
  isEffectiveReducedMotion,
} from "./settings.js?v=3";
import { parseRoute, navigate, subscribeRoute } from "./router.js";

const FOCUSABLE_SELECTOR = [
  "a[href]:not([tabindex='-1'])",
  "button:not([disabled]):not([tabindex='-1'])",
  "input:not([disabled]):not([type='hidden']):not([tabindex='-1'])",
  "select:not([disabled]):not([tabindex='-1'])",
  "textarea:not([disabled]):not([tabindex='-1'])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

const ARROW_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

let hintToastTimer = 0;
let hintIdleTimer = 0;
let hintDismissed = false;
let lastFocusedEl = null;

function showToast(message, duration = 2200) {
  const box = document.getElementById("toast");
  if (!box) return;
  clearTimeout(hintToastTimer);
  box.textContent = message;
  box.hidden = false;
  hintToastTimer = window.setTimeout(() => {
    box.hidden = true;
  }, duration);
}

function isEditableElement(el) {
  if (!el || el.nodeType !== 1) return false;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (el.getAttribute("type") || "text").toLowerCase();
    return !["button", "checkbox", "radio", "submit", "reset"].includes(type);
  }
  return Boolean(el.isContentEditable);
}

function isVisible(el) {
  if (!el || !el.isConnected) return false;
  if (el.hidden || el.closest("[hidden]")) return false;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) === 0) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 1 && rect.height > 1;
}

function getActiveDialog() {
  const openDialogs = Array.from(document.querySelectorAll("dialog[open]"));
  return openDialogs.length ? openDialogs[openDialogs.length - 1] : null;
}

function getNavigationRoot() {
  const dialog = getActiveDialog();
  if (dialog) return dialog;
  const chatPanel = document.querySelector(".chat-companion-panel");
  if (chatPanel && isVisible(chatPanel) && chatPanel.contains(document.activeElement)) {
    return chatPanel;
  }
  return document.body;
}

function getFocusableCandidates(root) {
  if (!root) return [];
  const raw = Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR));
  return raw.filter((el) => {
    if (el.disabled) return false;
    if (el.getAttribute("aria-hidden") === "true") return false;
    if (el.closest(".tv-remote-hint")) return false;
    // Skip hidden dialogs when searching body
    if (root === document.body && el.closest("dialog:not([open])")) return false;
    // Skip off-screen carousel items outside viewport width/height unless inside a horizontal rail
    return isVisible(el);
  });
}

function isInHorizontalRail(el) {
  return Boolean(
    el?.closest(
      ".catalog-rail, .trending-rank-rail, .mood-list, .main-nav, .reels-chip-rail, .provider-pills, .segmented-bar, .hero-actions, .feature-actions, .detail-actions, .header-tools"
    )
  );
}

function centerOf(rect) {
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  };
}

function overlapLength(aStart, aEnd, bStart, bEnd) {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

function findNextFocusable(current, direction, root) {
  const candidates = getFocusableCandidates(root).filter((el) => el !== current);
  if (!candidates.length) return null;

  if (!current || !isVisible(current) || !root.contains(current)) {
    return candidates[0];
  }

  const curRect = current.getBoundingClientRect();
  const curCenter = centerOf(curRect);
  const currentRail = current.closest(
    ".catalog-rail, .trending-rank-rail, .mood-list, .main-nav, .provider-pills, .segmented-bar, .hero-actions, .feature-actions, .detail-actions, .header-tools, .reel-arrows"
  );

  // Horizontal moves inside a shared strip prefer siblings in that same strip first.
  const sameRowPool = (direction === "ArrowLeft" || direction === "ArrowRight") && currentRail
    ? candidates.filter((el) => currentRail.contains(el))
    : [];

  const scoreCandidate = (el) => {
    const rect = el.getBoundingClientRect();
    const c = centerOf(rect);
    let primary = 0;
    let secondary = 0;
    let hasOverlap = false;

    if (direction === "ArrowRight") {
      primary = c.x - curCenter.x;
      if (primary <= 6) return Infinity;
      secondary = Math.abs(c.y - curCenter.y);
      hasOverlap = overlapLength(curRect.top, curRect.bottom, rect.top, rect.bottom) > 6;
    } else if (direction === "ArrowLeft") {
      primary = curCenter.x - c.x;
      if (primary <= 6) return Infinity;
      secondary = Math.abs(c.y - curCenter.y);
      hasOverlap = overlapLength(curRect.top, curRect.bottom, rect.top, rect.bottom) > 6;
    } else if (direction === "ArrowDown") {
      primary = c.y - curCenter.y;
      if (primary <= 6) return Infinity;
      secondary = Math.abs(c.x - curCenter.x);
      hasOverlap = overlapLength(curRect.left, curRect.right, rect.left, rect.right) > 8;
    } else if (direction === "ArrowUp") {
      primary = curCenter.y - c.y;
      if (primary <= 6) return Infinity;
      secondary = Math.abs(c.x - curCenter.x);
      hasOverlap = overlapLength(curRect.left, curRect.right, rect.left, rect.right) > 8;
    }

    // Strongly favor aligned items in the pressed direction.
    const orthoWeight = hasOverlap ? 0.45 : (direction === "ArrowLeft" || direction === "ArrowRight" ? 3.2 : 1.65);
    let score = primary + secondary * orthoWeight;

    // Slight bonus for items that overlap along the orthogonal axis.
    if (hasOverlap) score *= 0.88;

    return score;
  };

  const pickBest = (pool) => {
    let best = null;
    let bestScore = Infinity;
    for (const el of pool) {
      const score = scoreCandidate(el);
      if (score < bestScore) {
        bestScore = score;
        best = el;
      }
    }
    return best;
  };

  if (sameRowPool.length) {
    const inside = pickBest(sameRowPool);
    if (inside) return inside;
  }

  return pickBest(candidates);
}

function clearTvFocusMark() {
  if (lastFocusedEl) {
    lastFocusedEl.removeAttribute("data-tv-focus");
    lastFocusedEl = null;
  }
}

function markTvFocus(el) {
  if (lastFocusedEl && lastFocusedEl !== el) {
    lastFocusedEl.removeAttribute("data-tv-focus");
  }
  if (el && el.nodeType === 1) {
    el.setAttribute("data-tv-focus", "true");
    lastFocusedEl = el;
  }
}

function scrollTargetIntoSafeView(el) {
  if (!el || !el.isConnected) return;
  const behavior = isEffectiveReducedMotion() ? "auto" : "smooth";

  // Keep horizontal rails centered comfortably.
  const rail = el.closest(".catalog-rail, .trending-rank-rail, .reels-chip-rail, .provider-pills");
  if (rail && rail.scrollWidth > rail.clientWidth) {
    const rRect = rail.getBoundingClientRect();
    const eRect = el.getBoundingClientRect();
    const pad = 48;
    if (eRect.left < rRect.left + pad) {
      rail.scrollBy({ left: eRect.left - rRect.left - pad, behavior });
    } else if (eRect.right > rRect.right - pad) {
      rail.scrollBy({ left: eRect.right - rRect.right + pad, behavior });
    }
  }

  // Only scroll window when not inside a fixed modal dialog.
  if (el.closest("dialog[open], .chat-companion-panel")) {
    el.scrollIntoView({ block: "nearest", inline: "nearest", behavior });
    return;
  }

  const header = document.querySelector(".site-header");
  const headerBottom = header ? header.getBoundingClientRect().bottom : 84;
  const topSafe = Math.max(headerBottom + 32, 112);
  const bottomSafe = 96;
  const rect = el.getBoundingClientRect();
  const vh = window.innerHeight;

  if (rect.top < topSafe) {
    const delta = rect.top - topSafe;
    window.scrollBy({ top: delta, behavior });
  } else if (rect.bottom > vh - bottomSafe) {
    const delta = Math.min(rect.bottom - (vh - bottomSafe), rect.top - topSafe);
    window.scrollBy({ top: delta, behavior });
  }
}

function syncHeaderButton(active) {
  const btn = document.getElementById("tv-toggle");
  if (!btn) return;
  btn.setAttribute("aria-pressed", String(active));
  btn.setAttribute("aria-label", active ? "Exit TV Mode" : "Switch to TV Mode");
  btn.title = active ? "Exit TV Mode (T)" : "Switch to TV Mode (T)";
  btn.classList.toggle("is-active", active);
  const label = btn.querySelector(".tv-toggle-label");
  if (label) label.textContent = active ? "Exit TV" : "TV";
}

function ensureRemoteHint() {
  let hint = document.getElementById("tv-remote-hint");
  if (hint) return hint;
  hint = document.createElement("aside");
  hint.id = "tv-remote-hint";
  hint.className = "tv-remote-hint";
  hint.setAttribute("aria-label", "TV remote controls");
  hint.hidden = true;
  hint.innerHTML = `
    <span class="tv-hint-item"><kbd>Arrows</kbd><span>Move</span></span>
    <span class="tv-hint-item"><kbd>OK</kbd><span>Open</span></span>
    <span class="tv-hint-item"><kbd>Back</kbd><span>Return</span></span>
    <span class="tv-hint-item"><kbd>T</kbd><span>Exit TV</span></span>
    <button type="button" class="tv-hint-close" id="tv-hint-close" aria-label="Hide remote hints" title="Hide remote hints">
      <svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-x"></use></svg>
    </button>
  `;
  document.body.appendChild(hint);
  hint.querySelector("#tv-hint-close")?.addEventListener("click", () => {
    hintDismissed = true;
    hint.hidden = true;
  });
  return hint;
}

function wakeRemoteHint() {
  const hint = document.getElementById("tv-remote-hint");
  if (!hint || hintDismissed || !getSetting("tvMode")) return;
  const route = parseRoute();
  const hideForSurface = route.view === "reels" || route.view === "watch";
  hint.hidden = hideForSurface;
  if (hideForSurface) return;
  hint.classList.remove("is-dim");
  clearTimeout(hintIdleTimer);
  hintIdleTimer = window.setTimeout(() => {
    hint.classList.add("is-dim");
  }, 5500);
}

function syncHeroTvActions() {
  const feature = document.getElementById("feature");
  const titleEl = document.getElementById("welcome");
  const watchBtn = document.getElementById("hero-watch-now");
  const detailBtn = document.getElementById("hero-open-details");
  if (!watchBtn || !detailBtn) return;

  const tmdbId = feature?.dataset.tmdbId;
  const type = feature?.dataset.type || "movie";
  const movieTitle = (titleEl?.textContent || "").trim();
  const empty = !tmdbId || Boolean(feature?.hidden);

  watchBtn.disabled = empty;
  detailBtn.disabled = empty;

  if (!empty) {
    watchBtn.href = type === "tv"
      ? `/watch/tv/${encodeURIComponent(tmdbId)}/1/1`
      : `/watch/movie/${encodeURIComponent(tmdbId)}`;
    watchBtn.setAttribute("aria-label", movieTitle ? `Watch ${movieTitle}` : "Watch now");
    detailBtn.href = `/${type === "tv" ? "tv" : "movie"}/${encodeURIComponent(tmdbId)}`;
    detailBtn.setAttribute("aria-label", movieTitle ? `View details for ${movieTitle}` : "View details");
  } else {
    watchBtn.removeAttribute("href");
    detailBtn.removeAttribute("href");
  }
}

export function initTvMode() {
  const initialActive = Boolean(getSetting("tvMode"));
  document.documentElement.dataset.tv = initialActive ? "on" : "off";
  document.body?.classList.toggle("is-tv", initialActive);
  syncHeaderButton(initialActive);
  ensureRemoteHint();
  if (initialActive) {
    hintDismissed = false;
    wakeRemoteHint();
  }

  // Wire header TV Mode button
  const tvToggleBtn = document.getElementById("tv-toggle");
  if (tvToggleBtn) {
    tvToggleBtn.addEventListener("click", () => {
      const next = toggleTvMode({ source: "header", requestFullscreen: true });
      if (next) {
        hintDismissed = false;
        showToast("TV Mode on · Use arrow keys or remote");
        window.setTimeout(() => {
          const heroStage = document.getElementById("hero-watch-now");
          if (parseRoute().view === "home" && heroStage && isVisible(heroStage)) {
            heroStage.focus({ preventScroll: true });
            markTvFocus(heroStage);
          }
        }, 80);
      } else {
        showToast("Switched back to standard view");
      }
    });
  }

  // Wire compact TV Search button in header (jumps to /search)
  const tvSearchBtn = document.getElementById("tv-search-btn");
  if (tvSearchBtn) {
    tvSearchBtn.addEventListener("click", () => {
      navigate("/search");
    });
  }

  // Wire TV Hero Watch now & Details buttons
  const heroWatchBtn = document.getElementById("hero-watch-now");
  const heroDetailBtn = document.getElementById("hero-open-details");
  heroWatchBtn?.addEventListener("click", (e) => {
    e.preventDefault();
    const feature = document.getElementById("feature");
    const tmdbId = feature?.dataset.tmdbId;
    const type = feature?.dataset.type || "movie";
    if (!tmdbId) return;
    navigate(type === "tv" ? `/watch/tv/${tmdbId}/1/1` : `/watch/movie/${tmdbId}`);
  });
  heroDetailBtn?.addEventListener("click", (e) => {
    e.preventDefault();
    const feature = document.getElementById("feature");
    const tmdbId = feature?.dataset.tmdbId;
    const type = feature?.dataset.type || "movie";
    if (!tmdbId) return;
    navigate(`/${type === "tv" ? "tv" : "movie"}/${tmdbId}`);
  });

  // Keep TV hero CTAs synced live with the hero poster roll
  syncHeroTvActions();
  const featureNode = document.getElementById("feature");
  if (featureNode && window.MutationObserver) {
    const observer = new MutationObserver(syncHeroTvActions);
    observer.observe(featureNode, { attributes: true, attributeFilter: ["data-tmdb-id", "data-type", "hidden"] });
  }
  const welcomeNode = document.getElementById("welcome");
  if (welcomeNode && window.MutationObserver) {
    const titleObserver = new MutationObserver(syncHeroTvActions);
    titleObserver.observe(welcomeNode, { childList: true, characterData: true, subtree: true });
  }

  // Subscribe to settings changes (Settings dialog, header button, another tab)
  subscribeSettings(({ settings, changedKeys, source }) => {
    if (!changedKeys.includes("tvMode") && source !== "reset" && source !== "import" && source !== "storage") {
      return;
    }
    const active = Boolean(settings.tvMode);
    document.body?.classList.toggle("is-tv", active);
    syncHeaderButton(active);
    if (active) {
      hintDismissed = false;
      wakeRemoteHint();
      syncHeroTvActions();
    } else {
      clearTvFocusMark();
      const hint = document.getElementById("tv-remote-hint");
      if (hint) hint.hidden = true;
      clearTimeout(hintIdleTimer);
    }
    // Trigger resize so the 3D hero poster roll recalculates its layout immediately.
    window.dispatchEvent(new Event("resize"));
    window.setTimeout(() => window.dispatchEvent(new Event("resize")), 180);
  });

  subscribeRoute(() => {
    if (getSetting("tvMode")) wakeRemoteHint();
  });

  // Track focus highlight only while TV Mode is active
  document.addEventListener("focusin", (e) => {
    if (!getSetting("tvMode")) return;
    if (e.target && e.target.nodeType === 1 && e.target !== document.body) {
      markTvFocus(e.target);
    }
  });
  document.addEventListener("pointerdown", () => {
    if (getSetting("tvMode")) clearTvFocusMark();
  }, { passive: true });

  // Global keyboard shortcuts & spatial D-Pad engine
  window.addEventListener("keydown", (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    const editable = isEditableElement(target);
    const active = Boolean(getSetting("tvMode"));
    const route = parseRoute();
    const keyLower = event.key.toLowerCase();

    // Quick toggle shortcut:
    // - "T" toggles TV Mode everywhere except Watch page (where plain "T" toggles Theater mode).
    // - "Shift+T" toggles TV Mode everywhere including Watch page.
    if (!editable && keyLower === "t") {
      const onWatchPage = route.view === "watch";
      if (!onWatchPage || event.shiftKey) {
        event.preventDefault();
        const next = setTvMode(!active, { source: "shortcut", requestFullscreen: false });
        showToast(next ? "TV Mode on · Arrows move · T exits" : "TV Mode off");
        return;
      }
    }

    if (!active) return;

    wakeRemoteHint();

    // Back / Return handling on TV remote Back button (Backspace / Escape)
    if (!editable && (event.key === "Backspace" || event.key === "Escape")) {
      const openDialog = getActiveDialog();
      if (openDialog) {
        if (event.key === "Backspace") {
          event.preventDefault();
          openDialog.close();
        }
        return;
      }

      const closeChatBtn = document.querySelector(".chat-companion-panel [data-chat-close], .chat-head-btn[aria-label*='Close']");
      const chatPanel = document.querySelector(".chat-companion-panel");
      if (chatPanel && isVisible(chatPanel) && closeChatBtn) {
        event.preventDefault();
        closeChatBtn.click();
        return;
      }

      if (route.view !== "home") {
        // WatchPlayer uses Escape to exit theater mode; let Escape through there unless Backspace.
        if (route.view === "watch" && event.key === "Escape") return;
        event.preventDefault();
        if (window.history.length > 1) window.history.back();
        else navigate("/");
        return;
      }

      if (event.key === "Backspace") {
        event.preventDefault();
        const heroBtn = document.getElementById("hero-watch-now");
        if (heroBtn && isVisible(heroBtn)) {
          heroBtn.focus({ preventScroll: true });
          scrollTargetIntoSafeView(heroBtn);
        }
      }
      return;
    }

    // Spatial Arrow-key / D-Pad navigation
    if (!ARROW_KEYS.has(event.key) || editable) return;

    // Reels owns ArrowUp / ArrowDown natively to flip trailers.
    if (route.view === "reels" && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      return;
    }

    // Range sliders keep Left/Right arrow adjustment natively.
    if (target?.tagName === "INPUT" && target.type === "range" && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      return;
    }

    // Hero 3D poster stage keeps Left/Right to spin posters; Up/Down exits the stage smoothly.
    const heroStage = document.getElementById("hero-exhibit");
    if (heroStage && target === heroStage && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      return;
    }

    // Let active tablists handle their own arrow switching if focused inside settings/accent grid.
    if (target?.closest(".settings-accent-grid, .settings-rail, .party-mode-tabs")) {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") return;
      if (target.closest(".settings-rail") && (event.key === "ArrowUp" || event.key === "ArrowDown")) return;
    }

    const root = getNavigationRoot();
    const current = document.activeElement && document.activeElement !== document.body
      ? document.activeElement
      : null;

    // Special horizontal convenience when inside a shelf rail
    if (current && isInHorizontalRail(current) && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      const next = findNextFocusable(current, event.key, root);
      if (next) {
        event.preventDefault();
        next.focus({ preventScroll: true });
        markTvFocus(next);
        scrollTargetIntoSafeView(next);
      }
      return;
    }

    const next = findNextFocusable(current, event.key, root);
    if (next) {
      event.preventDefault();
      next.focus({ preventScroll: true });
      markTvFocus(next);
      scrollTargetIntoSafeView(next);
    }
  });
}
