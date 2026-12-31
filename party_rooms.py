"""Thread-safe Watch Together room store & real-time event broadcaster.

Uses Python standard library primitives so MoodMovieBot runs identically locally
and on single-instance Render deployments with zero external dependencies.
"""

from __future__ import annotations

import hmac
import secrets
import threading
import time
from typing import Iterator

CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
ALLOWED_REACTIONS = {"❤️", "😂", "😮", "🔥", "👏", "🍿"}
ROOM_IDLE_TTL_SEC = 2 * 3600
CLOSED_KEEP_SEC = 300
MAX_MEMBERS_PER_ROOM = 40
MAX_MESSAGES = 60


def _now_ms() -> int:
    return int(time.time() * 1000)


def normalize_code(raw: str) -> str:
    cleaned = "".join(ch for ch in str(raw or "").upper() if ch.isalnum())
    return cleaned[:10]


def _clean_text(value: object, limit: int, fallback: str = "") -> str:
    text = " ".join(str(value or "").split()).strip()
    if not text:
        return fallback
    return text[:limit]


def _coerce_int(value: object, default: int, minimum: int = 1, maximum: int = 9999) -> int:
    try:
        num = int(value)
    except (TypeError, ValueError):
        return default
    return max(minimum, min(maximum, num))


def _coerce_float(value: object, default: float, minimum: float = 0.0, maximum: float = 43200.0) -> float:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    return max(minimum, min(maximum, num))


class _Room:
    def __init__(self, code: str, admin_token: str, admin_sub: str, admin_member: dict, media: dict):
        self.code = code
        self.admin_token = admin_token
        self.admin_sub = admin_sub
        self.created_at = _now_ms()
        self.last_activity = time.monotonic()
        self.closed = False
        self.closed_at: float | None = None
        self.version = 1
        self.cond = threading.Condition()

        self.media = {
            "type": "tv" if str(media.get("type")) == "tv" else "movie",
            "tmdbId": _clean_text(media.get("tmdbId"), 32),
            "title": _clean_text(media.get("title"), 140, "Movie Night"),
            "year": _clean_text(media.get("year"), 12),
            "poster": _clean_text(media.get("poster"), 400),
            "still": _clean_text(media.get("still"), 400),
            "season": _coerce_int(media.get("season"), 1, 1, 200),
            "episode": _coerce_int(media.get("episode"), 1, 1, 5000),
            "serverId": _clean_text(media.get("serverId"), 40, "vidy"),
        }
        now_ms = _now_ms()
        self.playback = {
            "status": "paused",  # "paused" | "playing" | "countdown"
            "positionSec": 0.0,
            "anchorEpochMs": now_ms,
            "countdownTargetMs": 0,
            "syncNonce": 0,
            "syncReason": "",
            "hostReportedAtMs": 0,
        }
        self.members: dict[str, dict] = {admin_member["memberId"]: admin_member}
        self.messages: list[dict] = [
            {
                "id": f"sys-{now_ms}",
                "kind": "system",
                "memberId": "",
                "name": "Room",
                "role": "system",
                "text": f"{admin_member['name']} created Watch Party {code}. Code stays {code} for everyone.",
                "emoji": "",
                "ts": now_ms,
            }
        ]
        self.seq = 1
        self.events: list[tuple[int, str, dict]] = []

    def current_position_sec(self, at_ms: int | None = None) -> float:
        now = _now_ms() if at_ms is None else at_ms
        pos = float(self.playback["positionSec"])
        status = self.playback["status"]
        if status == "playing":
            elapsed = max(0.0, (now - self.playback["anchorEpochMs"]) / 1000.0)
            return round(pos + elapsed, 2)
        if status == "countdown":
            target = self.playback["countdownTargetMs"]
            if now >= target:
                self.playback["status"] = "playing"
                self.playback["anchorEpochMs"] = target
                self.playback["countdownTargetMs"] = 0
                elapsed = max(0.0, (now - target) / 1000.0)
                return round(pos + elapsed, 2)
        return round(pos, 2)

    def to_public_dict(self) -> dict:
        now = _now_ms()
        live_pos = self.current_position_sec(now)
        status = self.playback["status"]
        anchor_ms = now if status == "playing" else self.playback["anchorEpochMs"]
        members_list = sorted(
            (
                {
                    "memberId": m["memberId"],
                    "name": m["name"],
                    "role": m["role"],
                    "connected": bool(m.get("streams", 0) > 0 or (time.monotonic() - m.get("lastSeen", 0) < 45)),
                }
                for m in self.members.values()
            ),
            key=lambda x: (0 if x["role"] == "admin" else 1, x["name"].lower()),
        )
        return {
            "code": self.code,
            "closed": self.closed,
            "version": self.version,
            "serverTimeMs": now,
            "media": dict(self.media),
            "playback": {
                "status": status,
                "positionSec": live_pos,
                "anchorEpochMs": anchor_ms,
                "countdownTargetMs": self.playback["countdownTargetMs"],
                "syncNonce": int(self.playback.get("syncNonce", 0)),
                "syncReason": str(self.playback.get("syncReason", "")),
                "hostReportedAtMs": int(self.playback.get("hostReportedAtMs", 0)),
            },
            "members": members_list,
            "messages": list(self.messages[-MAX_MESSAGES:]),
        }

    def emit(self, event_name: str, payload: dict) -> None:
        self.last_activity = time.monotonic()
        self.version += 1
        self.seq += 1
        self.events.append((self.seq, event_name, payload))
        if len(self.events) > 80:
            self.events = self.events[-60:]
        self.cond.notify_all()


class PartyManager:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._rooms: dict[str, _Room] = {}

    def _prune_expired(self) -> None:
        now = time.monotonic()
        stale_codes = []
        for code, room in self._rooms.items():
            if room.closed and room.closed_at and (now - room.closed_at) > CLOSED_KEEP_SEC:
                stale_codes.append(code)
            elif (now - room.last_activity) > ROOM_IDLE_TTL_SEC:
                stale_codes.append(code)
        for code in stale_codes:
            self._rooms.pop(code, None)

    def _generate_unique_code(self) -> str:
        for _ in range(40):
            code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(6))
            if code not in self._rooms:
                return code
        return "".join(secrets.choice(CODE_ALPHABET) for _ in range(8))

    def _append_message(self, room: _Room, kind: str, member: dict | None, text: str, emoji: str = "") -> dict:
        now_ms = _now_ms()
        msg = {
            "id": f"m-{room.seq + 1}-{now_ms}",
            "kind": kind,
            "memberId": member["memberId"] if member else "",
            "name": member["name"] if member else "Room",
            "role": member["role"] if member else "system",
            "text": text,
            "emoji": emoji,
            "ts": now_ms,
        }
        room.messages.append(msg)
        if len(room.messages) > MAX_MESSAGES:
            room.messages = room.messages[-MAX_MESSAGES:]
        return msg

    def create_room(self, *, host_name: str, host_sub: str, media: dict) -> dict:
        with self._lock:
            self._prune_expired()
            if not _clean_text(media.get("tmdbId"), 32):
                raise ValueError("A movie or show is required to create a room.")
            code = self._generate_unique_code()
            admin_token = secrets.token_urlsafe(24)
            member_id = "m_" + secrets.token_hex(8)
            admin_member = {
                "memberId": member_id,
                "name": _clean_text(host_name, 28, "Host"),
                "role": "admin",
                "sub": _clean_text(host_sub, 64),
                "lastSeen": time.monotonic(),
                "streams": 0,
            }
            room = _Room(code, admin_token, _clean_text(host_sub, 64), admin_member, media)
            self._rooms[code] = room
            return {
                "room": room.to_public_dict(),
                "adminToken": admin_token,
                "memberId": member_id,
                "role": "admin",
            }

    def join_room(
        self,
        *,
        code: str,
        member_name: str = "",
        member_sub: str = "",
        existing_member_id: str = "",
        admin_token: str = "",
    ) -> dict | None:
        norm_code = normalize_code(code)
        with self._lock:
            self._prune_expired()
            room = self._rooms.get(norm_code)
            if not room or room.closed:
                return None

        with room.cond:
            clean_sub = _clean_text(member_sub, 64)
            is_admin = bool(
                (admin_token and hmac.compare_digest(str(admin_token), room.admin_token))
                or (clean_sub and room.admin_sub and hmac.compare_digest(clean_sub, room.admin_sub))
            )

            existing = room.members.get(existing_member_id) if existing_member_id else None
            if existing:
                if member_name:
                    existing["name"] = _clean_text(member_name, 28, existing["name"])
                if is_admin:
                    existing["role"] = "admin"
                existing["lastSeen"] = time.monotonic()
                room.emit("room:state", room.to_public_dict())
                return {
                    "room": room.to_public_dict(),
                    "memberId": existing["memberId"],
                    "role": existing["role"],
                }

            # If admin reconnects from a new tab/session on the same Google account or token, reclaim admin seat
            if is_admin:
                for m in room.members.values():
                    if m["role"] == "admin":
                        if member_name:
                            m["name"] = _clean_text(member_name, 28, m["name"])
                        m["lastSeen"] = time.monotonic()
                        room.emit("room:state", room.to_public_dict())
                        return {
                            "room": room.to_public_dict(),
                            "memberId": m["memberId"],
                            "role": "admin",
                        }

            if len(room.members) >= MAX_MEMBERS_PER_ROOM:
                raise ValueError("This Watch Party room is currently full.")

            member_id = "m_" + secrets.token_hex(8)
            role = "admin" if is_admin else "viewer"
            display_name = _clean_text(member_name, 28, "Host" if is_admin else f"Guest {len(room.members)}")
            member = {
                "memberId": member_id,
                "name": display_name,
                "role": role,
                "sub": clean_sub,
                "lastSeen": time.monotonic(),
                "streams": 0,
            }
            room.members[member_id] = member
            msg = self._append_message(room, "system", member, f"{display_name} joined the party.")
            pub = room.to_public_dict()
            room.emit("room:chat", msg)
            room.emit("room:state", pub)
            return {
                "room": pub,
                "memberId": member_id,
                "role": role,
            }

    def get_snapshot(self, code: str) -> dict | None:
        norm_code = normalize_code(code)
        with self._lock:
            self._prune_expired()
            room = self._rooms.get(norm_code)
            if not room:
                return None
        with room.cond:
            return room.to_public_dict()

    def control_room(self, *, code: str, admin_token: str, user_sub: str, action: str, data: dict) -> tuple[int, dict]:
        norm_code = normalize_code(code)
        with self._lock:
            room = self._rooms.get(norm_code)
            if not room:
                return 404, {"error": "Room not found or expired."}

        with room.cond:
            valid_token = bool(admin_token and hmac.compare_digest(str(admin_token), room.admin_token))
            valid_sub = bool(user_sub and room.admin_sub and hmac.compare_digest(str(user_sub), room.admin_sub))
            if not (valid_token or valid_sub):
                return 403, {"error": "Only the room host/admin can control playback."}
            if room.closed:
                return 410, {"error": "This Watch Party room has ended."}

            now_ms = _now_ms()
            act = str(action or "").strip().lower()
            sys_text = ""

            if act == "sync":
                # Silent host timestamp heartbeat so Sync 3-2-1 & Resync reflect the host's real time.
                if "positionSec" not in data or data["positionSec"] is None:
                    return 400, {"error": "positionSec required"}
                prev_pos = room.current_position_sec(now_ms)
                pos = _coerce_float(data.get("positionSec"), prev_pos)
                room.playback["positionSec"] = pos
                room.playback["anchorEpochMs"] = now_ms
                room.playback["hostReportedAtMs"] = now_ms
                reported_status = str(data.get("status") or "").strip().lower()
                if reported_status in ("playing", "paused") and room.playback["status"] != "countdown":
                    room.playback["status"] = reported_status
                pub = room.to_public_dict()
                room.emit("room:state", pub)
                return 200, {"room": pub}

            elif act == "play":
                pos = room.current_position_sec(now_ms)
                if "positionSec" in data and data["positionSec"] is not None:
                    pos = _coerce_float(data.get("positionSec"), pos)
                    room.playback["hostReportedAtMs"] = now_ms
                room.playback["positionSec"] = pos
                room.playback["status"] = "playing"
                room.playback["anchorEpochMs"] = now_ms
                room.playback["countdownTargetMs"] = 0
                sys_text = f"Host pressed Play ({int(pos // 60):02d}:{int(pos % 60):02d})."

            elif act == "pause":
                pos = room.current_position_sec(now_ms)
                if "positionSec" in data and data["positionSec"] is not None:
                    pos = _coerce_float(data.get("positionSec"), pos)
                    room.playback["hostReportedAtMs"] = now_ms
                room.playback["positionSec"] = pos
                room.playback["status"] = "paused"
                room.playback["anchorEpochMs"] = now_ms
                room.playback["countdownTargetMs"] = 0
                sys_text = f"Host paused at {int(pos // 60):02d}:{int(pos % 60):02d}."

            elif act == "countdown":
                pos = room.current_position_sec(now_ms)
                if "positionSec" in data and data["positionSec"] is not None:
                    pos = _coerce_float(data.get("positionSec"), pos)
                    room.playback["hostReportedAtMs"] = now_ms
                target_ms = now_ms + 3300
                room.playback["positionSec"] = pos
                room.playback["status"] = "countdown"
                room.playback["anchorEpochMs"] = target_ms
                room.playback["countdownTargetMs"] = target_ms
                room.playback["syncNonce"] = int(room.playback.get("syncNonce", 0)) + 1
                room.playback["syncReason"] = "countdown"
                sys_text = f"Host started a 3-2-1 sync at {int(pos // 60):02d}:{int(pos % 60):02d}!"

            elif act == "seek":
                pos = _coerce_float(data.get("positionSec"), room.current_position_sec(now_ms))
                room.playback["positionSec"] = pos
                room.playback["anchorEpochMs"] = now_ms
                room.playback["countdownTargetMs"] = 0
                room.playback["hostReportedAtMs"] = now_ms
                room.playback["syncNonce"] = int(room.playback.get("syncNonce", 0)) + 1
                room.playback["syncReason"] = "seek"
                if room.playback["status"] == "countdown":
                    room.playback["status"] = "paused"
                sys_text = f"Host jumped timestamp to {int(pos // 60):02d}:{int(pos % 60):02d}."

            elif act == "nudge":
                delta = _coerce_float(data.get("deltaSec"), 0.0, -3600.0, 3600.0)
                if "positionSec" in data and data["positionSec"] is not None:
                    pos = _coerce_float(data.get("positionSec"), room.current_position_sec(now_ms))
                    room.playback["hostReportedAtMs"] = now_ms
                else:
                    pos = max(0.0, room.current_position_sec(now_ms) + delta)
                room.playback["positionSec"] = pos
                room.playback["anchorEpochMs"] = now_ms
                room.playback["countdownTargetMs"] = 0
                room.playback["syncNonce"] = int(room.playback.get("syncNonce", 0)) + 1
                room.playback["syncReason"] = "nudge"
                if room.playback["status"] == "countdown":
                    room.playback["status"] = "paused"
                sign = "+" if delta >= 0 else ""
                sys_text = f"Host nudged timer {sign}{int(delta)}s ({int(pos // 60):02d}:{int(pos % 60):02d})."

            elif act == "switch_server":
                server_id = _clean_text(data.get("serverId"), 40)
                if not server_id:
                    return 400, {"error": "serverId required"}
                room.media["serverId"] = server_id
                if "positionSec" in data and data["positionSec"] is not None:
                    room.playback["positionSec"] = _coerce_float(data.get("positionSec"), room.current_position_sec(now_ms))
                    room.playback["anchorEpochMs"] = now_ms
                    room.playback["hostReportedAtMs"] = now_ms
                room.playback["syncNonce"] = int(room.playback.get("syncNonce", 0)) + 1
                room.playback["syncReason"] = "switch_server"
                sys_text = f"Host switched streaming server to {server_id}."

            elif act == "switch_media":
                new_tmdb = _clean_text(data.get("tmdbId"), 32)
                if not new_tmdb:
                    return 400, {"error": "tmdbId required"}
                room.media["type"] = "tv" if str(data.get("type")) == "tv" else "movie"
                room.media["tmdbId"] = new_tmdb
                room.media["title"] = _clean_text(data.get("title"), 140, room.media["title"])
                room.media["year"] = _clean_text(data.get("year"), 12)
                room.media["poster"] = _clean_text(data.get("poster"), 400)
                room.media["still"] = _clean_text(data.get("still"), 400)
                room.media["season"] = _coerce_int(data.get("season"), 1, 1, 200)
                room.media["episode"] = _coerce_int(data.get("episode"), 1, 1, 5000)
                if data.get("serverId"):
                    room.media["serverId"] = _clean_text(data.get("serverId"), 40, room.media["serverId"])
                room.playback["positionSec"] = 0.0
                room.playback["status"] = "paused"
                room.playback["anchorEpochMs"] = now_ms
                room.playback["countdownTargetMs"] = 0
                room.playback["syncNonce"] = int(room.playback.get("syncNonce", 0)) + 1
                room.playback["syncReason"] = "switch_media"
                room.playback["hostReportedAtMs"] = 0
                ep_label = (
                    f" (S{room.media['season']}E{room.media['episode']})"
                    if room.media["type"] == "tv"
                    else ""
                )
                sys_text = f"Host loaded {room.media['title']}{ep_label}."

            elif act == "end_room":
                room.closed = True
                room.closed_at = time.monotonic()
                msg = self._append_message(room, "system", None, "Host ended this Watch Party.")
                pub = room.to_public_dict()
                room.emit("room:chat", msg)
                room.emit("room:closed", pub)
                return 200, {"room": pub}

            else:
                return 400, {"error": "Unsupported control action."}

            if sys_text:
                msg = self._append_message(room, "system", None, sys_text)
                room.emit("room:chat", msg)
            pub = room.to_public_dict()
            room.emit("room:state", pub)
            return 200, {"room": pub}

    def post_chat(self, *, code: str, member_id: str, kind: str, text: str, emoji: str = "") -> tuple[int, dict]:
        norm_code = normalize_code(code)
        with self._lock:
            room = self._rooms.get(norm_code)
            if not room or room.closed:
                return 404, {"error": "Room not found or ended."}

        with room.cond:
            member = room.members.get(member_id)
            if not member:
                return 403, {"error": "Join the room before sending messages."}
            member["lastSeen"] = time.monotonic()

            if kind == "reaction":
                safe_emoji = str(emoji or "").strip()
                if safe_emoji not in ALLOWED_REACTIONS:
                    return 400, {"error": "Unsupported reaction."}
                payload = {
                    "id": f"r-{room.seq + 1}-{_now_ms()}",
                    "memberId": member["memberId"],
                    "name": member["name"],
                    "emoji": safe_emoji,
                    "ts": _now_ms(),
                }
                room.emit("room:reaction", payload)
                return 200, {"reaction": payload}

            clean = _clean_text(text, 300)
            if not clean:
                return 400, {"error": "Message cannot be empty."}
            msg = self._append_message(room, "chat", member, clean)
            room.emit("room:chat", msg)
            return 200, {"message": msg}

    def leave_room(self, *, code: str, member_id: str) -> bool:
        norm_code = normalize_code(code)
        with self._lock:
            room = self._rooms.get(norm_code)
            if not room:
                return False
        with room.cond:
            removed = room.members.pop(member_id, None)
            if removed:
                msg = self._append_message(room, "system", removed, f"{removed['name']} left the party.")
                room.emit("room:chat", msg)
                room.emit("room:state", room.to_public_dict())
            return bool(removed)

    def stream_room_events(self, code: str, member_id: str = "") -> Iterator[tuple[str, dict]]:
        norm_code = normalize_code(code)
        with self._lock:
            room = self._rooms.get(norm_code)
        if not room:
            yield ("room:closed", {"code": norm_code, "closed": True, "error": "Room not found or expired."})
            return

        with room.cond:
            member = room.members.get(member_id) if member_id else None
            if member:
                member["streams"] = int(member.get("streams", 0)) + 1
                member["lastSeen"] = time.monotonic()
            last_seq = room.seq
            yield ("room:state", room.to_public_dict())

        try:
            while True:
                batch: list[tuple[int, str, dict]] = []
                closed_now = False
                countdown_promoted: dict | None = None
                ping_payload: dict | None = None
                with room.cond:
                    wait_timeout = 15.0
                    if room.playback["status"] == "countdown" and room.playback["countdownTargetMs"]:
                        rem = (room.playback["countdownTargetMs"] - _now_ms()) / 1000.0
                        if rem > 0:
                            wait_timeout = min(15.0, max(0.05, rem + 0.05))
                        else:
                            wait_timeout = 0.0
                    if room.seq == last_seq and not room.closed and wait_timeout > 0:
                        room.cond.wait(timeout=wait_timeout)
                    if member:
                        member["lastSeen"] = time.monotonic()
                    batch = [ev for ev in room.events if ev[0] > last_seq]
                    if batch:
                        last_seq = batch[-1][0]
                    elif room.playback["status"] == "countdown" and room.playback["countdownTargetMs"] and _now_ms() >= room.playback["countdownTargetMs"]:
                        countdown_promoted = room.to_public_dict()
                    else:
                        now_ms = _now_ms()
                        ping_payload = {
                            "ts": now_ms,
                            "serverTimeMs": now_ms,
                            "pos": room.current_position_sec(now_ms),
                            "status": room.playback["status"],
                        }
                    closed_now = room.closed

                if batch:
                    for _, ev_name, payload in batch:
                        yield (ev_name, payload)
                elif countdown_promoted is not None:
                    yield ("room:state", countdown_promoted)
                elif ping_payload is not None:
                    yield ("ping", ping_payload)

                if closed_now:
                    break
        finally:
            if member:
                with room.cond:
                    member["streams"] = max(0, int(member.get("streams", 1)) - 1)
                    member["lastSeen"] = time.monotonic()


PARTY_MANAGER = PartyManager()
