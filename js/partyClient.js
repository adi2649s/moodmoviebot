/**
 * Client-side Watch Together state + SSE subscription wrapper.
 * Persists room membership & host adminToken in sessionStorage so refreshes
 * keep admin authority intact without rotating the immutable room code.
 */

const PARTY_NAME_KEY = "moodmovie.party.displayName";

export const PARTY_REACTIONS = ["❤️", "😂", "😮", "🔥", "👏", "🍿"];

export function normalizePartyCode(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";

  // Extract from invite or watch URLs (e.g. /party/K7M9TX, #/party/K7M9TX, ?party=K7M9TX)
  const queryMatch = text.match(/[?&]party=([a-z0-9_-]{2,12})/i);
  if (queryMatch) {
    return queryMatch[1].toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10);
  }
  const pathMatch = text.match(/\/party\/([a-z0-9_-]{2,12})/i);
  if (pathMatch) {
    return pathMatch[1].toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10);
  }

  // Extract from copied snippets (e.g. "CODE: K7M9TX", "Room code: k7m-9tx")
  const snippetMatch = text.match(/(?:room\s*)?code\s*[:=]\s*([a-z0-9]{2,5}-[a-z0-9]{2,5}|[a-z0-9]{3}\s[a-z0-9]{3}|[a-z0-9]{2,10})\b/i);
  if (snippetMatch) {
    return snippetMatch[1].toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10);
  }

  return text
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 10);
}

export function getDefaultMemberName() {
  const user = window.__APP_AUTH__?.user;
  if (user?.name) return String(user.name).trim().slice(0, 28);
  try {
    const saved = localStorage.getItem(PARTY_NAME_KEY);
    if (saved) return saved.slice(0, 28);
  } catch {
    // ignore
  }
  return "";
}

export function saveMemberName(name) {
  const clean = String(name || "").trim().slice(0, 28);
  if (!clean) return;
  try {
    localStorage.setItem(PARTY_NAME_KEY, clean);
  } catch {
    // ignore
  }
}

function credStorageKey(code) {
  return `moodmovie.party.${normalizePartyCode(code)}`;
}

export function getStoredPartyCreds(code) {
  const norm = normalizePartyCode(code);
  if (!norm) return null;
  try {
    const raw = sessionStorage.getItem(credStorageKey(norm));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveStoredPartyCreds(code, creds) {
  const norm = normalizePartyCode(code);
  if (!norm) return;
  try {
    const prev = getStoredPartyCreds(norm) || {};
    sessionStorage.setItem(
      credStorageKey(norm),
      JSON.stringify({
        code: norm,
        memberId: creds.memberId || prev.memberId || "",
        adminToken: creds.adminToken !== undefined ? creds.adminToken : (prev.adminToken || ""),
        role: creds.role || prev.role || "viewer",
        name: creds.name || prev.name || "",
      })
    );
  } catch {
    // ignore
  }
}

export function clearStoredPartyCreds(code) {
  const norm = normalizePartyCode(code);
  if (!norm) return;
  try {
    sessionStorage.removeItem(credStorageKey(norm));
  } catch {
    // ignore
  }
}

async function ensureCsrfToken(forceRefresh = false) {
  if (!forceRefresh && window.__APP_CONFIG__?.csrfToken) {
    return window.__APP_CONFIG__.csrfToken;
  }
  const resp = await fetch("/api/auth/session", { credentials: "same-origin" });
  const data = await resp.json();
  if (data.csrfToken && window.__APP_CONFIG__) {
    window.__APP_CONFIG__.csrfToken = data.csrfToken;
  }
  return data.csrfToken || "";
}

async function partyPost(url, body) {
  let token = await ensureCsrfToken(false);
  let resp = await fetch(url, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": token,
    },
    body: JSON.stringify(body),
  });
  if (resp.status === 403) {
    const clone = resp.clone();
    const errBody = await clone.json().catch(() => ({}));
    if (String(errBody?.error || "").toLowerCase().includes("security token")) {
      token = await ensureCsrfToken(true);
      resp = await fetch(url, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": token,
        },
        body: JSON.stringify(body),
      });
    }
  }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `Request failed (${resp.status})`);
  }
  return data;
}

export async function createPartyRoom({ name, media }) {
  const cleanName = String(name || "").trim() || getDefaultMemberName() || "Host";
  saveMemberName(cleanName);
  const res = await partyPost("/api/party/create", { name: cleanName, media });
  if (res?.room?.code) {
    saveStoredPartyCreds(res.room.code, {
      memberId: res.memberId,
      adminToken: res.adminToken,
      role: "admin",
      name: cleanName,
    });
  }
  return res;
}

export async function fetchPartyState(code) {
  const norm = normalizePartyCode(code);
  const resp = await fetch(`/api/party/state?code=${encodeURIComponent(norm)}`, {
    credentials: "same-origin",
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || "Room not found or expired.");
  }
  return data.room;
}

export async function fetchPartyStateSynced(code) {
  const norm = normalizePartyCode(code);
  const t0 = Date.now();
  const resp = await fetch(`/api/party/state?code=${encodeURIComponent(norm)}`, {
    credentials: "same-origin",
    cache: "no-store",
  });
  const t1 = Date.now();
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.room) {
    throw new Error(data.error || "Room not found or expired.");
  }
  const serverMs = Number(data.room.serverTimeMs);
  const offsetMs = Number.isFinite(serverMs) && serverMs > 0
    ? serverMs - Math.round((t0 + t1) / 2)
    : 0;
  return { room: data.room, offsetMs, rttMs: Math.max(0, t1 - t0) };
}

export async function joinPartyRoom({ code, name }) {
  const norm = normalizePartyCode(code);
  const existing = getStoredPartyCreds(norm) || {};
  const cleanName = String(name || "").trim() || existing.name || getDefaultMemberName() || "";
  if (cleanName) saveMemberName(cleanName);
  const res = await partyPost("/api/party/join", {
    code: norm,
    name: cleanName,
    memberId: existing.memberId || "",
    adminToken: existing.adminToken || "",
  });
  saveStoredPartyCreds(norm, {
    memberId: res.memberId,
    adminToken: existing.adminToken || "",
    role: res.role || "viewer",
    name: cleanName || existing.name || "",
  });
  return res;
}

export async function controlPartyRoom({ code, action, data = {} }) {
  const norm = normalizePartyCode(code);
  const creds = getStoredPartyCreds(norm) || {};
  return partyPost("/api/party/control", {
    code: norm,
    adminToken: creds.adminToken || "",
    action,
    data,
  });
}

export async function sendPartyChat({ code, kind = "chat", text = "", emoji = "" }) {
  const norm = normalizePartyCode(code);
  const creds = getStoredPartyCreds(norm) || {};
  return partyPost("/api/party/chat", {
    code: norm,
    memberId: creds.memberId || "",
    kind,
    text,
    emoji,
  });
}

export async function leavePartyRoom(code) {
  const norm = normalizePartyCode(code);
  const creds = getStoredPartyCreds(norm);
  clearStoredPartyCreds(norm);
  if (!norm || !creds?.memberId) return { ok: true };
  try {
    return await partyPost("/api/party/leave", {
      code: norm,
      memberId: creds.memberId,
    });
  } catch {
    return { ok: false };
  }
}

export function subscribePartyEvents(code, memberId, handlers = {}) {
  const norm = normalizePartyCode(code);
  const url = `/api/party/events?code=${encodeURIComponent(norm)}&memberId=${encodeURIComponent(memberId || "")}`;
  const es = new EventSource(url);

  const parseJson = (e) => {
    try {
      return JSON.parse(e.data);
    } catch {
      return null;
    }
  };

  es.addEventListener("room:state", (e) => {
    const data = parseJson(e);
    if (data && handlers.onState) handlers.onState(data);
  });
  es.addEventListener("room:chat", (e) => {
    const data = parseJson(e);
    if (data && handlers.onChat) handlers.onChat(data);
  });
  es.addEventListener("room:reaction", (e) => {
    const data = parseJson(e);
    if (data && handlers.onReaction) handlers.onReaction(data);
  });
  es.addEventListener("room:closed", (e) => {
    const data = parseJson(e);
    if (handlers.onClosed) handlers.onClosed(data || { closed: true });
    es.close();
  });
  es.addEventListener("ping", (e) => {
    const data = parseJson(e);
    if (data && handlers.onPing) handlers.onPing(data);
  });
  es.addEventListener("error", (e) => {
    if (handlers.onError) handlers.onError(e);
  });

  return () => es.close();
}

export function computeLivePlaybackSec(playback, serverOffsetMs = 0) {
  if (!playback) return 0;
  const nowServer = Date.now() + serverOffsetMs;
  const base = Number(playback.positionSec) || 0;
  if (playback.status === "playing") {
    const anchor = Number(playback.anchorEpochMs) || nowServer;
    return Math.max(0, base + (nowServer - anchor) / 1000);
  }
  if (playback.status === "countdown") {
    const target = Number(playback.countdownTargetMs) || nowServer;
    if (nowServer >= target) {
      return Math.max(0, base + (nowServer - target) / 1000);
    }
  }
  return Math.max(0, base);
}

export function formatPartyClock(totalSec) {
  const sec = Math.max(0, Math.floor(Number(totalSec) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function parsePartyClock(input) {
  const raw = String(input || "").trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const sec = Number(raw);
    return Number.isFinite(sec) && sec >= 0 && sec <= 43200 ? sec : null;
  }
  const parts = raw.split(":");
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !/^\d{1,2}$/.test(p))) {
    return null;
  }
  const nums = parts.map(Number);
  if (parts.length === 2) {
    const [m, s] = nums;
    if (s >= 60) return null;
    const total = m * 60 + s;
    return total <= 43200 ? total : null;
  }
  const [h, m, s] = nums;
  if (m >= 60 || s >= 60) return null;
  const total = h * 3600 + m * 60 + s;
  return total <= 43200 ? total : null;
}

export function watchPathForRoom(room) {
  const m = room?.media || {};
  const serverPart = m.serverId ? `server=${encodeURIComponent(m.serverId)}&` : "";
  const base = m.type === "tv"
    ? `/watch/tv/${encodeURIComponent(m.tmdbId)}/${m.season || 1}/${m.episode || 1}`
    : `/watch/movie/${encodeURIComponent(m.tmdbId)}`;
  return `${base}?${serverPart}party=${encodeURIComponent(room.code)}`;
}
