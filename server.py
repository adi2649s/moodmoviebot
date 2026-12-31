#!/usr/bin/env python3
"""
MoodMovieBot static + SPA dev/preview server.
- Serves static files with proper MIME types (.mjs, .svg, .webp, etc.).
- Falls back to index.html for SPA routes (/watch/*, /movie/*, /tv/*, /search).
- Probes all 13 provider embed endpoints concurrently (/api/providers/probe) to rank
  working servers by reachability, redirect safety, and latency.
"""

import concurrent.futures
import base64
import gzip
import hashlib
import hmac
import http.client
import ipaddress
import json
import logging
import mimetypes
import os
import re
import secrets
import socket
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.cookies import SimpleCookie
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from auth_excel import (
    ensure_workbook,
    mark_logout_entry,
    record_login_entry,
)
from gsheets_sync import (
    append_login_to_google_sheet,
    mark_logout_in_google_sheet,
)
from party_rooms import PARTY_MANAGER, normalize_code

try:
    from ai.companion import (
        DEFAULT_MODEL,
        get_bundle,
        record_training_feedback,
        stream_chat_events,
    )
    from ai.recommender import recommend_for_user
    HAS_COMPANION = True
except Exception:
    HAS_COMPANION = False
    DEFAULT_MODEL = "qwen3.5:4b"

ROOT = Path(__file__).resolve().parent
SSL_CTX = ssl.create_default_context()


def _is_public_https(url: str) -> bool:
    """True only for https URLs whose host resolves to public IP addresses."""
    try:
        parsed = urllib.parse.urlparse(url)
        if parsed.scheme != "https" or not parsed.hostname:
            return False
        infos = socket.getaddrinfo(parsed.hostname, parsed.port or 443)
        return all(ipaddress.ip_address(i[4][0]).is_global for i in infos)
    except (OSError, ValueError):
        return False


class SafeRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not _is_public_https(newurl):
            raise urllib.error.URLError("unsafe redirect")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class SafeHTTPSConnection(http.client.HTTPSConnection):
    """Verify every resolved IP is globally routable at TCP connect time (blocks DNS rebinding)."""

    def connect(self):
        infos = socket.getaddrinfo(self.host, self.port, type=socket.SOCK_STREAM)
        public_infos = [
            info for info in infos
            if ipaddress.ip_address(info[4][0]).is_global
        ]
        if not public_infos or len(public_infos) != len(infos):
            raise urllib.error.URLError("blocked non-public destination IP")
        family, socktype, proto, _, sockaddr = public_infos[0]
        raw_sock = socket.socket(family, socktype, proto)
        if self.timeout is not None:
            raw_sock.settimeout(self.timeout)
        try:
            raw_sock.connect(sockaddr)
            self.sock = self._context.wrap_socket(raw_sock, server_hostname=self.host)
        except Exception:
            raw_sock.close()
            raise


class SafeHTTPSHandler(urllib.request.HTTPSHandler):
    def https_open(self, req):
        return self.do_open(SafeHTTPSConnection, req, context=self._context)


HTTP_OPENER = urllib.request.build_opener(SafeHTTPSHandler(context=SSL_CTX), SafeRedirects)
mimetypes.add_type("application/javascript", ".mjs")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("image/webp", ".webp")


def load_env(path: Path) -> dict[str, str]:
    env = {}
    if not path.exists():
        return env
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        env[key.strip()] = val.strip().strip('"').strip("'")
    return env


ENV = {**load_env(ROOT / ".env"), **os.environ}
PORT = int(ENV.get("PORT", "5500"))
HOST = ENV.get("HOST", "127.0.0.1").strip() or "127.0.0.1"
GOOGLE_CLIENT_ID = ENV.get("GOOGLE_CLIENT_ID", "").strip()
GOOGLE_CLIENT_SECRET = ENV.get("GOOGLE_CLIENT_SECRET", "").strip()
EXCEL_PATH = ROOT / "data" / "login_records.xlsx"
ensure_workbook(EXCEL_PATH)


def _runtime_env() -> dict[str, str]:
    """Read latest .env so credential updates apply without restarting server.py."""
    return {**load_env(ROOT / ".env"), **os.environ}


def _oauth_creds() -> tuple[str, str]:
    env = _runtime_env()
    cid = GOOGLE_CLIENT_ID or env.get("GOOGLE_CLIENT_ID", "").strip()
    csec = GOOGLE_CLIENT_SECRET or env.get("GOOGLE_CLIENT_SECRET", "").strip()
    return cid, csec


def _effective_public_origin(env: dict[str, str] | None = None) -> str:
    env = env if env is not None else _runtime_env()
    pub = env.get("PUBLIC_ORIGIN", "").strip().rstrip("/")
    if pub:
        return pub
    render_url = env.get("RENDER_EXTERNAL_URL", "").strip().rstrip("/")
    if render_url:
        return render_url
    railway_dom = env.get("RAILWAY_PUBLIC_DOMAIN", "").strip().strip("/")
    if railway_dom:
        return f"https://{railway_dom}"
    return ""


def _is_https_mode(headers=None) -> bool:
    env = _runtime_env()
    pub = _effective_public_origin(env).lower()
    if pub.startswith("https://"):
        return True
    if env.get("TRUST_PROXY", "").strip() == "1" and headers is not None:
        proto = (headers.get("X-Forwarded-Proto") or "").split(",")[0].strip().lower()
        return proto == "https"
    return False


def _allowed_hosts_set() -> set[str]:
    env = _runtime_env()
    hosts = set(ALLOWED_HOSTS)
    extra = env.get("ALLOWED_HOSTS", "").strip()
    if extra:
        hosts.update(h.strip().lower() for h in extra.split(",") if h.strip())
    render_host = env.get("RENDER_EXTERNAL_HOSTNAME", "").strip().lower()
    if render_host:
        hosts.add(render_host)
    railway_dom = env.get("RAILWAY_PUBLIC_DOMAIN", "").strip().lower()
    if railway_dom:
        hosts.add(railway_dom)
    pub = _effective_public_origin(env)
    if pub:
        parsed = urllib.parse.urlparse(pub)
        if parsed.netloc:
            hosts.add(parsed.netloc.lower())
    return hosts


def _is_google_user_allowed(email: str, hd: str = "") -> bool:
    env = _runtime_env()
    allowed_emails = {
        e.strip().lower()
        for e in env.get("ALLOWED_GOOGLE_EMAILS", "").split(",")
        if e.strip()
    }
    if allowed_emails and email.lower() not in allowed_emails:
        return False
    allowed_domain = env.get("ALLOWED_GOOGLE_DOMAIN", "").strip().lower()
    if allowed_domain:
        email_domain = email.rsplit("@", 1)[-1].lower() if "@" in email else ""
        if email_domain != allowed_domain and hd.lower() != allowed_domain:
            return False
    return True


def _load_session_secret() -> bytes:
    env_secret = ENV.get("SESSION_SECRET", "").strip()
    if env_secret:
        return env_secret.encode("utf-8")
    secret_file = ROOT / "data" / ".session_secret"
    secret_file.parent.mkdir(parents=True, exist_ok=True)
    if secret_file.exists():
        try:
            os.chmod(secret_file, 0o600)
        except OSError:
            pass
        val = secret_file.read_text(encoding="utf-8").strip()
        if val:
            return val.encode("utf-8")
    val = secrets.token_hex(32)
    secret_file.write_text(val, encoding="utf-8")
    try:
        os.chmod(secret_file, 0o600)
    except OSError:
        pass
    return val.encode("utf-8")


SESSION_SECRET = _load_session_secret()
SESSION_COOKIE_NAME = "mmb_session"
SESSION_TTL_SECONDS = 7 * 24 * 3600
CSRF_TTL_SECONDS = 12 * 3600
REVOKED_FILE = ROOT / "data" / ".revoked_sessions.json"
_REVOKED_LOCK = threading.Lock()
_AUTH_FAILURES: dict[str, list[float]] = {}
_AUTH_FAIL_LOCK = threading.Lock()
_REPLAYED_TOKENS: dict[str, int] = {}
_REPLAY_LOCK = threading.Lock()


def _load_revoked() -> dict[str, int]:
    if not REVOKED_FILE.exists():
        return {}
    try:
        data = json.loads(REVOKED_FILE.read_text(encoding="utf-8"))
        now = int(time.time())
        return {k: int(v) for k, v in data.items() if isinstance(v, (int, float)) and int(v) > now}
    except Exception:
        return {}


def _revoke_jti(jti: str, exp: int) -> None:
    if not jti:
        return
    with _REVOKED_LOCK:
        revoked = _load_revoked()
        revoked[jti] = int(exp)
        REVOKED_FILE.parent.mkdir(parents=True, exist_ok=True)
        REVOKED_FILE.write_text(json.dumps(revoked), encoding="utf-8")
        try:
            os.chmod(REVOKED_FILE, 0o600)
        except OSError:
            pass


def _is_revoked(jti: str) -> bool:
    if not jti:
        return True
    with _REVOKED_LOCK:
        return jti in _load_revoked()


def _ua_fingerprint(user_agent: str) -> str:
    return hashlib.sha256((user_agent or "").encode("utf-8")).hexdigest()[:16]


def _issue_csrf_token() -> str:
    ts = str(int(time.time()))
    nonce = secrets.token_urlsafe(12)
    msg = f"{ts}.{nonce}".encode("ascii")
    sig = hmac.new(SESSION_SECRET, b"csrf:" + msg, hashlib.sha256).hexdigest()
    return f"{ts}.{nonce}.{sig}"


def _verify_csrf_token(token: str) -> bool:
    if not token or token.count(".") != 2:
        return False
    ts_str, nonce, sig = token.split(".", 2)
    if not ts_str.isdigit() or not nonce:
        return False
    ts = int(ts_str)
    now = int(time.time())
    if ts > now + 60 or (now - ts) > CSRF_TTL_SECONDS:
        return False
    msg = f"{ts_str}.{nonce}".encode("ascii")
    expected = hmac.new(SESSION_SECRET, b"csrf:" + msg, hashlib.sha256).hexdigest()
    return hmac.compare_digest(sig, expected)


def _issue_gis_nonce() -> str:
    ts = str(int(time.time()))
    rand = secrets.token_urlsafe(12)
    msg = f"{ts}.{rand}".encode("ascii")
    sig = hmac.new(SESSION_SECRET, b"nonce:" + msg, hashlib.sha256).hexdigest()[:32]
    return f"{ts}.{rand}.{sig}"


def _verify_gis_nonce(nonce: str) -> bool:
    if not nonce or nonce.count(".") != 2:
        return False
    ts_str, rand, sig = nonce.split(".", 2)
    if not ts_str.isdigit() or not rand:
        return False
    ts = int(ts_str)
    now = int(time.time())
    if ts > now + 60 or (now - ts) > 900:
        return False
    msg = f"{ts_str}.{rand}".encode("ascii")
    expected = hmac.new(SESSION_SECRET, b"nonce:" + msg, hashlib.sha256).hexdigest()[:32]
    return hmac.compare_digest(sig, expected)


def _claim_one_time_token(credential: str, exp: int) -> bool:
    """Return True only on first use of a Google ID token before its exp."""
    digest = hashlib.sha256(credential.encode("utf-8")).hexdigest()[:24]
    now = int(time.time())
    with _REPLAY_LOCK:
        for k in [k for k, v in _REPLAYED_TOKENS.items() if v <= now]:
            _REPLAYED_TOKENS.pop(k, None)
        if digest in _REPLAYED_TOKENS:
            return False
        _REPLAYED_TOKENS[digest] = max(now + 60, int(exp or now + 3600))
        return True


def _auth_blocked(client_ip: str) -> bool:
    now = time.monotonic()
    with _AUTH_FAIL_LOCK:
        for key in list(_AUTH_FAILURES.keys()):
            kept = [t for t in _AUTH_FAILURES[key] if now - t < 300]
            if kept:
                _AUTH_FAILURES[key] = kept
            else:
                _AUTH_FAILURES.pop(key, None)
        return len(_AUTH_FAILURES.get(client_ip, [])) >= 10


def _record_auth_failure(client_ip: str) -> None:
    now = time.monotonic()
    with _AUTH_FAIL_LOCK:
        recent = [t for t in _AUTH_FAILURES.get(client_ip, []) if now - t < 300]
        recent.append(now)
        _AUTH_FAILURES[client_ip] = recent


def _sign_session(payload: dict) -> str:
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    b64 = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    sig = hmac.new(SESSION_SECRET, b64.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{b64}.{sig}"


def _verify_session(token: str, user_agent: str = "") -> dict | None:
    if not token or "." not in token:
        return None
    b64, sig = token.split(".", 1)
    expected = hmac.new(SESSION_SECRET, b64.encode("ascii"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        return None
    try:
        padded = b64 + "=" * (-len(b64) % 4)
        data = json.loads(base64.urlsafe_b64decode(padded).decode("utf-8"))
        if not isinstance(data, dict):
            return None
        if int(data.get("exp", 0)) < int(time.time()):
            return None
        if _is_revoked(str(data.get("jti", ""))):
            return None
        if data.get("ua") and user_agent and not hmac.compare_digest(str(data["ua"]), _ua_fingerprint(user_agent)):
            return None
        return data
    except Exception:
        return None


def _verify_google_id_token(credential: str) -> dict | None:
    client_id, _ = _oauth_creds()
    if not client_id or not credential:
        return None
    url = "https://oauth2.googleapis.com/tokeninfo?" + urllib.parse.urlencode({"id_token": credential})
    req = urllib.request.Request(url, method="GET")
    try:
        with HTTP_OPENER.open(req, timeout=8) as resp:
            if resp.status != 200:
                return None
            info = json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
        logging.warning("Google token verification failed: %s", exc)
        return None
    if info.get("aud") != client_id:
        return None
    if info.get("iss") not in ("accounts.google.com", "https://accounts.google.com"):
        return None
    if int(info.get("exp", 0) or 0) < int(time.time()):
        return None
    email = str(info.get("email") or "").strip().lower()
    email_verified = str(info.get("email_verified", "")).lower() == "true" or info.get("email_verified") is True
    if not email or not email_verified:
        return None
    hd = str(info.get("hd") or "").strip().lower()
    if not _is_google_user_allowed(email, hd):
        return None
    google_sub = str(info.get("sub") or "").strip()
    if not google_sub:
        return None
    tok_nonce = str(info.get("nonce") or "").strip()
    if not tok_nonce or not _verify_gis_nonce(tok_nonce):
        return None
    exp = int(info.get("exp", 0) or 0)
    if not _claim_one_time_token(credential, exp):
        return None
    return {
        "sub": google_sub,
        "jti": str(info.get("jti") or ""),
        "exp": exp,
        "email": email,
        "name": str(info.get("name") or email.split("@")[0]).strip(),
        "picture": str(info.get("picture") or ""),
        "emailVerified": True,
    }


def _anonymize_ip(client_ip: str) -> str:
    try:
        ip_obj = ipaddress.ip_address(client_ip)
        if isinstance(ip_obj, ipaddress.IPv4Address):
            parts = client_ip.split(".")
            return f"{parts[0]}.{parts[1]}.{parts[2]}.0/24"
        return hashlib.sha256(client_ip.encode("utf-8")).hexdigest()[:16]
    except ValueError:
        return "unknown"


SECURITY_HEADERS = {
    "Content-Security-Policy": (
        "default-src 'self'; "
        "script-src 'self' https://accounts.google.com/gsi/client; "
        "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style https://fonts.googleapis.com; "
        "img-src 'self' data: https://image.tmdb.org https://images.metahub.space https://live.metahub.space https://m.media-amazon.com https://static.tvmaze.com https://s4.anilist.co https://upload.wikimedia.org https://thumb.wikimedia.org https://*.wikimedia.org https://*.googleusercontent.com; "
        "frame-src https://www.youtube-nocookie.com https://accounts.google.com https:; "
        "connect-src 'self' https://accounts.google.com https://en.wikipedia.org https://api.tvmaze.com; "
        "font-src 'self' https://fonts.gstatic.com; "
        "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'"
    ),
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
}
ALLOWED_HOSTS = {f"127.0.0.1:{PORT}", f"localhost:{PORT}"}
# (max requests, window in seconds) per client
RATE_LIMITS = {
    "/api/providers/probe": (30, 60),
    "/api/chat": (20, 60),
    "/api/chat/feedback": (5, 60),
    "/api/recommendations": (30, 60),
    "/api/auth/google": (20, 60),
    "/api/auth/logout": (20, 60),
    "/api/party/create": (20, 60),
    "/api/party/join": (40, 60),
    "/api/party/control": (120, 60),
    "/api/party/chat": (60, 60),
    "/api/party/leave": (40, 60),
}
BODY_LIMITS = {
    "/api/providers/probe": 65536,
    "/api/chat": 131072,
    "/api/chat/feedback": 8192,
    "/api/recommendations": 32768,
    "/api/auth/google": 16384,
    "/api/auth/logout": 4096,
    "/api/party/create": 16384,
    "/api/party/join": 8192,
    "/api/party/control": 16384,
    "/api/party/chat": 4096,
    "/api/party/leave": 4096,
}
_HITS: dict = {}
_HITS_LOCK = threading.Lock()


_GZIP_CACHE: dict[tuple[str, int, int], bytes] = {}
_GZIP_LOCK = threading.Lock()
_GZIP_EXTS = {".js", ".mjs", ".css", ".html", ".json", ".svg", ".xml", ".txt"}


def _get_gzip_asset(path: Path) -> bytes | None:
    try:
        st = path.stat()
    except OSError:
        return None
    if st.st_size < 2048 or path.suffix.lower() not in _GZIP_EXTS:
        return None
    key = (str(path), st.st_mtime_ns, st.st_size)
    with _GZIP_LOCK:
        cached = _GZIP_CACHE.get(key)
        if cached is not None:
            return cached
    try:
        compressed = gzip.compress(path.read_bytes(), compresslevel=6)
    except OSError:
        return None
    with _GZIP_LOCK:
        if len(_GZIP_CACHE) > 64:
            _GZIP_CACHE.clear()
        _GZIP_CACHE[key] = compressed
    return compressed


def rate_limited(client: str, path: str) -> bool:
    limit, window = RATE_LIMITS[path]
    now = time.monotonic()
    with _HITS_LOCK:
        for key in list(_HITS.keys()):
            _, kpath = key
            kw = RATE_LIMITS.get(kpath, (limit, window))[1]
            kept = [t for t in _HITS[key] if now - t < kw]
            if kept:
                _HITS[key] = kept
            else:
                _HITS.pop(key, None)
        recent = _HITS.get((client, path), [])
        limited = len(recent) >= limit
        if not limited:
            recent = [*recent, now]
            _HITS[(client, path)] = recent
    return limited


def load_provider_patterns() -> list:
    """Only URLs matching a template in js/providers.js may be probed."""
    source = (ROOT / "js" / "providers.js").read_text(encoding="utf-8")
    patterns = []
    for template in re.findall(r'(?:movieUrl|tvUrl):\s*"([^"]+)"', source):
        pieces = re.split(r"\{(?:tmdb_id|season|episode)\}", template)
        patterns.append(re.compile(r"[0-9]{1,10}".join(re.escape(x) for x in pieces)))
    return patterns


PROVIDER_PATTERNS = load_provider_patterns()


def _base_domain(host: str) -> str:
    parts = (host or "").lower().split(".")
    return ".".join(parts[-2:]) if len(parts) >= 2 else host.lower()


def probe_single_provider(target: dict) -> dict:
    if not isinstance(target, dict):
        target = {}
    pid = str(target.get("id", ""))[:40]
    url = str(target.get("url", ""))
    if (
        not pid
        or not any(p.fullmatch(url) for p in PROVIDER_PATTERNS)
        or not _is_public_https(url)
    ):
        return {"id": pid, "ok": False, "status": 0, "latencyMs": 9999, "reason": "invalid"}

    # Strip hash fragment for HTTP request (servers never receive fragments)
    http_url = url.split("#", 1)[0]
    orig_domain = _base_domain(urllib.parse.urlparse(http_url).hostname or "")
    start = time.monotonic()

    headers = {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Referer": "https://www.themoviedb.org/"
    }

    status = 0
    final_url = http_url
    body_snippet = ""
    frame_blocked = False
    sandbox_blocked = False
    ok = False
    reason = ""

    # Inspect actual response headers and opening HTML bytes to detect frame blocks,
    # sandbox detection scripts, parking pages, and 404/unavailable streams.
    for method in ("GET", "HEAD"):
        req = urllib.request.Request(http_url, headers=dict(headers), method=method)
        try:
            with HTTP_OPENER.open(req, timeout=8.5) as resp:
                status = resp.status
                final_url = resp.geturl()
                xfo = (resp.headers.get("X-Frame-Options") or "").lower()
                csp = (resp.headers.get("Content-Security-Policy") or "").lower()
                if "deny" in xfo or "sameorigin" in xfo:
                    frame_blocked = True
                    reason = "x-frame-options"
                elif "frame-ancestors" in csp:
                    fa_part = csp.split("frame-ancestors", 1)[1].split(";", 1)[0]
                    if "'none'" in fa_part or "'self'" in fa_part:
                        frame_blocked = True
                        reason = "csp-frame-ancestors"
                if method == "GET":
                    body_snippet = resp.read(8192).decode("utf-8", errors="ignore").lower()
                ok = 200 <= status < 400
                break
        except urllib.error.HTTPError as exc:
            status = exc.code
            final_url = exc.geturl() or http_url
            if method == "GET" and status in (405, 501):
                continue
            ok = False
            reason = f"HTTP {status}"
            break
        except Exception as exc:
            logging.warning("Probe failed for %s: %s", pid, exc)
            reason = "unreachable"
            ok = False
            break

    latency_ms = int((time.monotonic() - start) * 1000)
    final_domain = _base_domain(urllib.parse.urlparse(final_url).hostname or "")
    redirected_offsite = bool(orig_domain and final_domain and orig_domain != final_domain)

    # Detect obvious "not found", unavailable, or sandbox-blocking payloads inside 200 responses
    if ok and body_snippet:
        if any(
            phrase in body_snippet
            for phrase in (
                "domain for sale",
                "account suspended",
                "video not found",
                "404 not found",
                "page not found",
                "movie not found",
                "media not found",
                "content unavailable",
                "file not found",
                "no longer available",
                "this video is unavailable"
            )
        ):
            ok = False
            reason = "unavailable"
        if any(
            marker in body_snippet
            for marker in (
                "sandbox detected",
                "sandbox disabled",
                "disable sandbox",
                "iframe sandbox",
                "sbx.js",
                "remove sandbox",
                "sandboxed"
            )
        ):
            sandbox_blocked = True
            if not reason:
                reason = "sandbox-blocked"

    is_working = ok and not redirected_offsite and not frame_blocked
    return {
        "id": pid,
        "ok": is_working,
        "status": status,
        "latencyMs": latency_ms,
        "redirectedOffsite": redirected_offsite,
        "sandboxBlocked": sandbox_blocked,
        "reason": "offsite-redirect" if redirected_offsite else reason
    }


HANDLED_ROUTE_RE = re.compile(
    r"^/(?:(?:movie|tv)/[^/.]+|watch/(?:movie|tv)/[^/.]+(?:/\d+(?:/\d+)?)?|party(?:/[^/.]+)?|search|reels|login)/?$",
    re.IGNORECASE,
)


def is_spa_route(path: str) -> bool:
    """True for routes the client-side router knows how to render."""
    if path in ("/", "/index.html"):
        return True
    return bool(HANDLED_ROUTE_RE.fullmatch(path))


class SpaHandler(SimpleHTTPRequestHandler):
    timeout = 15  # drop stalled connections

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        clean = self.path.split("?", 1)[0]
        if clean.endswith((".js", ".mjs", ".css", ".html", ".json")) or "." not in Path(clean).name:
            self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        elif clean.endswith((".webp", ".jpg", ".jpeg", ".png", ".svg", ".ttf", ".woff2")):
            self.send_header("Cache-Control", "public, max-age=86400")
        for name, value in SECURITY_HEADERS.items():
            if name == "Content-Security-Policy" and getattr(self, "_csp_override", None):
                self.send_header(name, self._csp_override)
            else:
                self.send_header(name, value)
        if _is_https_mode(self.headers):
            self.send_header("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        super().end_headers()

    def _client_ip(self) -> str:
        raw_ip = self.client_address[0] if self.client_address else "127.0.0.1"
        if _runtime_env().get("TRUST_PROXY", "").strip() == "1":
            try:
                ip_obj = ipaddress.ip_address(raw_ip)
                is_proxy_hop = ip_obj.is_loopback or ip_obj.is_private
            except ValueError:
                is_proxy_hop = raw_ip in ("127.0.0.1", "::1")
            if is_proxy_hop:
                xff_parts = [p.strip() for p in (self.headers.get("X-Forwarded-For") or "").split(",") if p.strip()]
                if xff_parts:
                    candidate = xff_parts[-1]
                    try:
                        ipaddress.ip_address(candidate)
                        return candidate[:64]
                    except ValueError:
                        pass
        return raw_ip

    def _session_cookie_header(self, value: str, max_age: int) -> str:
        secure = "; Secure" if _is_https_mode(self.headers) else ""
        return f"{SESSION_COOKIE_NAME}={value}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}{secure}"

    def _trusted_request(self) -> bool:
        host = (self.headers.get("Host") or "").lower()
        origin = self.headers.get("Origin")
        if host not in _allowed_hosts_set():
            return False
        if origin is None:
            return True
        allowed_origins = {f"http://{host}", f"https://{host}"} if _is_https_mode(self.headers) else {f"http://{host}"}
        pub = _effective_public_origin().lower()
        if pub:
            allowed_origins.add(pub)
        return origin.lower() in allowed_origins

    def do_POST(self):
        path = urllib.parse.urlparse(self.path).path
        handlers = {
            "/api/providers/probe": self._handle_provider_probe,
            "/api/chat": self._handle_chat_stream,
            "/api/chat/feedback": self._handle_chat_feedback,
            "/api/recommendations": self._handle_recommendations,
            "/api/auth/google": self._handle_auth_google,
            "/api/auth/logout": self._handle_auth_logout,
            "/api/party/create": self._handle_party_create,
            "/api/party/join": self._handle_party_join,
            "/api/party/control": self._handle_party_control,
            "/api/party/chat": self._handle_party_chat,
            "/api/party/leave": self._handle_party_leave,
        }
        if not self._trusted_request():
            self._send_json(403, {"error": "Forbidden"})
            return
        if path not in handlers:
            self._send_json(404, {"error": "Not found"})
            return
        if path in ("/api/providers/probe", "/api/chat/feedback") and not self._current_session():
            self._send_json(401, {"error": "Sign in required"})
            return
        if path == "/api/recommendations" and not (self._current_session() or self._is_direct_loopback()):
            self._send_json(401, {"error": "Sign in required"})
            return
        if not self._require_csrf():
            return
        if (self.headers.get("Content-Type") or "").split(";")[0].strip().lower() != "application/json":
            self._send_json(415, {"error": "application/json required"})
            return
        if rate_limited(self._client_ip(), path):
            self._send_json(429, {"error": "Too many requests"})
            return
        length = (self.headers.get("Content-Length") or "").strip()
        if not re.fullmatch(r"[0-9]{1,9}", length):
            self._send_json(400, {"error": "Invalid Content-Length"})
            return
        if int(length) > BODY_LIMITS[path]:
            self._send_json(413, {"error": "Request too large"})
            return
        self._body_length = int(length)
        handlers[path]()

    def _public_file(self) -> bool:
        """Allowlist: root .html/.js/.css files plus the js/ and assets/ folders."""
        try:
            target = Path(self.translate_path(self.path)).resolve()
            parts = target.relative_to(ROOT).parts
        except (ValueError, OSError):
            return False
        if not parts or not target.is_file() or any(p.startswith(".") for p in parts):
            return False
        if len(parts) == 1:
            if parts[0].startswith("streaming-library") and target.suffix == ".html":
                return False
            if parts[0] in ("robots.txt", "sitemap.xml"):
                return True
            return target.suffix in (".html", ".js", ".css")
        if parts == ("ai", "search_trained.json"):
            return True
        return parts[0] in ("js", "assets")

    def _requires_auth_file(self, req_path: str) -> bool:
        return False

    def _serve_get(self, head: bool):
        if not self._trusted_request():
            self._send_json(403, {"error": "Forbidden"})
            return
        req_path = urllib.parse.urlparse(self.path).path
        if req_path == "/api/chat/status" and not head:
            if not (self._current_session() or self._is_direct_loopback()):
                self._send_json(401, {"error": "Sign in required"})
                return
            self._handle_chat_status()
            return
        if req_path == "/api/auth/session" and not head:
            self._handle_auth_session()
            return
        if req_path == "/api/party/state" and not head:
            self._handle_party_state()
            return
        if req_path == "/api/party/events" and not head:
            self._handle_party_events()
            return
        if req_path == "/api/catalog/version" and not head:
            ver = 0
            for f in (ROOT / "catalog.js", ROOT / "ai" / "search_trained.json"):
                try:
                    ver = max(ver, int(f.stat().st_mtime_ns // 1_000_000))
                except OSError:
                    pass
            self._send_json(200, {"version": ver})
            return
        is_navigation = (
            "." not in Path(req_path).name
            and not req_path.startswith(("/assets/", "/js/", "/api/"))
        )
        if req_path in ("/", "/index.html") or is_spa_route(req_path):
            self._serve_index(head)
        elif is_navigation:
            # Unknown client route: render the in-app 404 page with a real 404
            # status so crawlers, shared links, and analytics see it correctly.
            self._serve_index(head, status=404)
        elif not self._public_file():
            if req_path.startswith("/api/"):
                self._send_json(404, {"error": "Not found"})
            else:
                self.send_error(404)
        elif self._requires_auth_file(req_path) and not self._current_session():
            self._send_json(401, {"error": "Sign in required"})
        elif head:
            super().do_HEAD()
        else:
            ae = (self.headers.get("Accept-Encoding") or "").lower()
            if "gzip" in ae:
                try:
                    target = Path(self.translate_path(req_path)).resolve()
                    gz = _get_gzip_asset(target) if target.is_file() else None
                except OSError:
                    gz = None
                if gz is not None:
                    ctype = self.guess_type(str(target))
                    self.send_response(200)
                    self.send_header("Content-Type", ctype)
                    self.send_header("Content-Encoding", "gzip")
                    self.send_header("Vary", "Accept-Encoding")
                    self.send_header("Content-Length", str(len(gz)))
                    self.end_headers()
                    self.wfile.write(gz)
                    return
            super().do_GET()

    def do_GET(self):
        self._serve_get(head=False)

    def do_HEAD(self):
        self._serve_get(head=True)

    def _handle_provider_probe(self):
        payload = self._read_json_body()
        targets = (payload or {}).get("targets")
        if not isinstance(targets, list) or not targets:
            self._send_json(400, {"error": "targets list required"})
            return

        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            results = list(pool.map(probe_single_provider, targets[:13]))

        self._send_json(200, {"results": results})

    def _read_json_body(self) -> dict | None:
        try:
            raw = self.rfile.read(self._body_length).decode("utf-8")
            data = json.loads(raw) if raw else {}
            return data if isinstance(data, dict) else None
        except Exception:
            return None

    def _handle_chat_status(self):
        if not HAS_COMPANION:
            self._send_json(200, {"ready": False, "reason": "Companion runtime unavailable"})
            return
        try:
            bundle = get_bundle()
            self._send_json(200, {
                "ready": True,
                "defaultModel": DEFAULT_MODEL,
                "metrics": bundle.get("metrics", {}),
            })
        except Exception:
            logging.exception("Chat status failed")
            self._send_json(500, {"ready": False, "error": "Companion unavailable"})

    def _handle_chat_feedback(self):
        if not HAS_COMPANION:
            self._send_json(501, {"error": "Companion runtime unavailable"})
            return
        payload = self._read_json_body()
        if payload is None:
            self._send_json(400, {"error": "Invalid JSON payload"})
            return
        res = record_training_feedback(
            user_text=payload.get("userText", ""),
            emotion=payload.get("emotion", ""),
            intent=payload.get("intent", ""),
            ideal_hint=payload.get("idealHint", ""),
            rating=payload.get("rating", "up"),
        )
        self._send_json(200 if res.get("saved") else 400, res)

    def _handle_recommendations(self):
        if not HAS_COMPANION:
            self._send_json(503, {"error": "ML recommender unavailable"})
            return
        payload = self._read_json_body()
        if payload is None:
            self._send_json(400, {"error": "Invalid JSON payload"})
            return
        watched = payload.get("watched") if isinstance(payload.get("watched"), list) else []
        favorites = payload.get("favorites") if isinstance(payload.get("favorites"), list) else []
        try:
            limit = max(1, min(30, int(payload.get("limit") or 18)))
        except (TypeError, ValueError):
            limit = 18
        result = recommend_for_user(watched=watched, favorites=favorites, limit=limit)
        self._send_json(200, result)

    def _handle_chat_stream(self):
        if not HAS_COMPANION:
            self._send_json(501, {"error": "Companion runtime unavailable"})
            return
        payload = self._read_json_body()
        message = str((payload or {}).get("message") or "").strip()
        if not message or len(message) > 2000:
            self._send_json(400, {"error": "message must be 1-2000 characters"})
            return
        history = payload.get("history")
        history = [
            {"role": "assistant" if t.get("role") == "assistant" else "user", "content": str(t.get("content") or "")[:900]}
            for t in (history if isinstance(history, list) else [])[-10:]
            if isinstance(t, dict)
        ]
        movie = payload.get("movie") if isinstance(payload.get("movie"), dict) else {}

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

        use_llm = bool(self._current_session() or self._is_direct_loopback())
        chat_mode = str(payload.get("mode") or "auto").strip().lower()
        spoiler_free = bool(payload.get("spoilerFree", True))
        try:
            for event in stream_chat_events(
                user_message=message,
                history=history,
                movie_ctx=movie,
                model_name=str(payload.get("model") or DEFAULT_MODEL),
                force_web=bool(payload.get("forceWeb", False)),
                use_llm=use_llm,
                chat_mode=chat_mode,
                spoiler_free=spoiler_free,
            ):
                line = f"data: {json.dumps(event, ensure_ascii=False)}\n\n".encode("utf-8")
                self.wfile.write(line)
                self.wfile.flush()
        except BrokenPipeError:
            pass
        except Exception:
            logging.exception("Chat stream failed")
            err = f"data: {json.dumps({'type': 'delta', 'text': 'Stream interrupted.'})}\n\n".encode("utf-8")
            try:
                self.wfile.write(err)
                self.wfile.write(b'data: {"type":"done"}\n\n')
                self.wfile.flush()
            except Exception:
                pass

    def _is_direct_loopback(self) -> bool:
        raw_ip = self.client_address[0] if self.client_address else ""
        return (
            raw_ip in ("127.0.0.1", "::1")
            and _runtime_env().get("TRUST_PROXY", "").strip() != "1"
            and not _is_https_mode(self.headers)
        )

    def _current_session(self) -> dict | None:
        raw_cookie = self.headers.get("Cookie") or ""
        if not raw_cookie:
            return None
        match = re.search(
            r"(?:^|;\s*)" + re.escape(SESSION_COOKIE_NAME) + r'=([^;\s"]+)',
            raw_cookie,
        )
        if not match:
            return None
        return _verify_session(match.group(1), self.headers.get("User-Agent") or "")

    def _require_csrf(self) -> bool:
        token = (self.headers.get("X-CSRF-Token") or "").strip()
        if not _verify_csrf_token(token):
            self._send_json(403, {"error": "Invalid or expired security token. Please refresh and try again."})
            return False
        return True

    def _handle_auth_session(self):
        session = self._current_session()
        client_id, _ = _oauth_creds()
        self._send_json(200, {
            "authenticated": bool(session),
            "googleClientId": client_id,
            "csrfToken": _issue_csrf_token(),
            "gisNonce": _issue_gis_nonce(),
            "user": {
                "sub": session.get("sub", ""),
                "name": session.get("name", ""),
                "email": session.get("email", ""),
                "picture": session.get("picture", ""),
                "authMethod": session.get("authMethod", ""),
                "loginId": session.get("loginId", ""),
                "loginCount": session.get("loginCount", 1),
            } if session else None,
        })

    def _complete_google_login(
        self,
        *,
        name: str,
        email: str,
        picture: str,
        google_sub: str,
        email_verified: bool,
        auth_method: str,
    ) -> tuple[dict, str]:
        client_ip = _anonymize_ip(self._client_ip())
        user_agent = self.headers.get("User-Agent") or "Unknown"

        entry = record_login_entry(
            EXCEL_PATH,
            name=name,
            email=email,
            auth_method=auth_method,
            google_sub=google_sub,
            email_verified=email_verified,
            client_ip=client_ip,
            user_agent=user_agent,
        )

        append_login_to_google_sheet(
            env=_runtime_env(),
            login_id=entry["loginId"],
            timestamp_utc=entry["timestampUtc"],
            local_time=entry["localTime"],
            name=entry["name"],
            email=entry["email"],
            auth_method=auth_method,
            google_sub=google_sub,
            email_verified=email_verified,
            client_ip=client_ip,
            user_agent=user_agent,
            login_count=entry["loginCount"],
        )

        session_data = {
            "jti": secrets.token_urlsafe(16),
            "sub": google_sub,
            "ua": _ua_fingerprint(user_agent),
            "name": entry["name"],
            "email": entry["email"],
            "picture": picture,
            "authMethod": auth_method,
            "loginId": entry["loginId"],
            "loginCount": entry["loginCount"],
            "exp": int(time.time()) + SESSION_TTL_SECONDS,
        }
        return session_data, _sign_session(session_data)

    def _handle_auth_google(self):
        if not self._require_csrf():
            return
        client_ip = self._client_ip()
        if _auth_blocked(client_ip):
            self._send_json(429, {"error": "Too many failed sign-in attempts. Wait a few minutes before trying again."})
            return

        client_id, _ = _oauth_creds()
        if not client_id:
            self._send_json(503, {"error": "Google OAuth is not configured yet. Add GOOGLE_CLIENT_ID in .env."})
            return

        payload = self._read_json_body()
        if payload is None:
            _record_auth_failure(client_ip)
            self._send_json(400, {"error": "Invalid JSON payload"})
            return

        credential = str(payload.get("credential") or "").strip()
        verified = _verify_google_id_token(credential)
        if not verified:
            _record_auth_failure(client_ip)
            self._send_json(401, {"error": "Google token verification failed or account not authorized"})
            return

        session_data, cookie_token = self._complete_google_login(
            name=verified["name"],
            email=verified["email"],
            picture=verified["picture"],
            google_sub=verified["sub"],
            email_verified=verified["emailVerified"],
            auth_method="Google OAuth 2.0",
        )
        body = json.dumps({
            "ok": True,
            "csrfToken": _issue_csrf_token(),
            "user": {
                "sub": session_data["sub"],
                "name": session_data["name"],
                "email": session_data["email"],
                "picture": session_data["picture"],
                "authMethod": session_data["authMethod"],
                "loginId": session_data["loginId"],
                "loginCount": session_data["loginCount"],
            },
        }).encode("utf-8")

        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store, private")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Set-Cookie", self._session_cookie_header(cookie_token, SESSION_TTL_SECONDS))
        self.end_headers()
        self.wfile.write(body)

    def _handle_auth_logout(self):
        if not self._require_csrf():
            return
        session = self._current_session()
        if session:
            if session.get("jti"):
                _revoke_jti(str(session["jti"]), int(session.get("exp") or time.time() + 3600))
            if session.get("loginId"):
                mark_logout_entry(EXCEL_PATH, str(session["loginId"]))
                mark_logout_in_google_sheet(env=_runtime_env(), login_id=str(session["loginId"]))
        body = json.dumps({"ok": True, "csrfToken": _issue_csrf_token(), "gisNonce": _issue_gis_nonce()}).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store, private")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Set-Cookie", self._session_cookie_header("", 0))
        self.end_headers()
        self.wfile.write(body)

    def _serve_index(self, head=False, status=200):
        html_text = (ROOT / "index.html").read_text(encoding="utf-8")
        session = self._current_session()
        client_id, _ = _oauth_creds()
        csp_nonce = secrets.token_urlsafe(16)
        self._csp_override = SECURITY_HEADERS["Content-Security-Policy"].replace(
            "script-src 'self'",
            f"script-src 'self' 'nonce-{csp_nonce}'",
            1,
        )
        catalog_ver = 0
        for f in (ROOT / "catalog.js", ROOT / "ai" / "search_trained.json"):
            try:
                catalog_ver = max(catalog_ver, int(f.stat().st_mtime_ns // 1_000_000))
            except OSError:
                pass
        app_cfg = {
            "hasProbeApi": True,
            "hasChatApi": HAS_COMPANION,
            "hasAuthApi": True,
            "catalogVersion": catalog_ver,
            "googleClientId": client_id,
            "csrfToken": _issue_csrf_token(),
            "gisNonce": _issue_gis_nonce(),
            "initialAuth": {
                "authenticated": bool(session),
                "user": {
                    "sub": session.get("sub", ""),
                    "name": session.get("name", ""),
                    "email": session.get("email", ""),
                    "picture": session.get("picture", ""),
                    "authMethod": session.get("authMethod", ""),
                    "loginId": session.get("loginId", ""),
                    "loginCount": session.get("loginCount", 1),
                } if session else None,
            },
        }
        boot = f'<script nonce="{csp_nonce}">window.__APP_CONFIG__ = {json.dumps(app_cfg)};</script>'
        html_text = html_text.replace("</head>", f"  {boot}\n</head>", 1)
        payload = html_text.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        if not head:
            self.wfile.write(payload)

    def _handle_party_create(self):
        payload = self._read_json_body()
        if payload is None:
            self._send_json(400, {"error": "Invalid JSON payload"})
            return
        session = self._current_session()
        host_name = str(payload.get("name") or (session or {}).get("name") or "Host")
        host_sub = str((session or {}).get("sub") or "")
        media = payload.get("media") if isinstance(payload.get("media"), dict) else {}
        try:
            res = PARTY_MANAGER.create_room(host_name=host_name, host_sub=host_sub, media=media)
            self._send_json(200, res)
        except ValueError as err:
            self._send_json(400, {"error": str(err)})

    def _handle_party_join(self):
        payload = self._read_json_body()
        if payload is None:
            self._send_json(400, {"error": "Invalid JSON payload"})
            return
        code = normalize_code(str(payload.get("code") or ""))
        if not code:
            self._send_json(400, {"error": "Room code is required."})
            return
        session = self._current_session()
        member_name = str(payload.get("name") or (session or {}).get("name") or "")
        member_sub = str((session or {}).get("sub") or "")
        try:
            res = PARTY_MANAGER.join_room(
                code=code,
                member_name=member_name,
                member_sub=member_sub,
                existing_member_id=str(payload.get("memberId") or ""),
                admin_token=str(payload.get("adminToken") or ""),
            )
            if not res:
                self._send_json(404, {"error": "Room code not found or the party has ended."})
                return
            self._send_json(200, res)
        except ValueError as err:
            self._send_json(409, {"error": str(err)})

    def _handle_party_control(self):
        payload = self._read_json_body()
        if payload is None:
            self._send_json(400, {"error": "Invalid JSON payload"})
            return
        code = normalize_code(str(payload.get("code") or ""))
        if not code:
            self._send_json(400, {"error": "Room code is required."})
            return
        session = self._current_session()
        data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
        status, body = PARTY_MANAGER.control_room(
            code=code,
            admin_token=str(payload.get("adminToken") or ""),
            user_sub=str((session or {}).get("sub") or ""),
            action=str(payload.get("action") or ""),
            data=data,
        )
        self._send_json(status, body)

    def _handle_party_chat(self):
        payload = self._read_json_body()
        if payload is None:
            self._send_json(400, {"error": "Invalid JSON payload"})
            return
        code = normalize_code(str(payload.get("code") or ""))
        status, body = PARTY_MANAGER.post_chat(
            code=code,
            member_id=str(payload.get("memberId") or ""),
            kind=str(payload.get("kind") or "chat"),
            text=str(payload.get("text") or ""),
            emoji=str(payload.get("emoji") or ""),
        )
        self._send_json(status, body)

    def _handle_party_leave(self):
        payload = self._read_json_body()
        if payload is None:
            self._send_json(400, {"error": "Invalid JSON payload"})
            return
        code = normalize_code(str(payload.get("code") or ""))
        left = PARTY_MANAGER.leave_room(code=code, member_id=str(payload.get("memberId") or ""))
        self._send_json(200, {"ok": left})

    def _handle_party_state(self):
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        code = normalize_code((qs.get("code") or [""])[0])
        if not code:
            self._send_json(400, {"error": "Room code required."})
            return
        snap = PARTY_MANAGER.get_snapshot(code)
        if not snap:
            self._send_json(404, {"error": "Room not found or expired."})
            return
        self._send_json(200, {"room": snap})

    def _handle_party_events(self):
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        code = normalize_code((qs.get("code") or [""])[0])
        member_id = str((qs.get("memberId") or [""])[0])[:48]
        if not code:
            self._send_json(400, {"error": "Room code required."})
            return
        try:
            self.connection.settimeout(None)
        except OSError:
            pass
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        try:
            for ev_name, payload in PARTY_MANAGER.stream_room_events(code, member_id=member_id):
                chunk = f"event: {ev_name}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n".encode("utf-8")
                self.wfile.write(chunk)
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass

    def _send_json(self, code: int, data: dict):
        payload = json.dumps(data).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store, private")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


if __name__ == "__main__":
    server = ThreadingHTTPServer((HOST, PORT), SpaHandler)
    server.daemon_threads = True
    print(f"MoodMovieBot preview running at http://{HOST}:{PORT}/")
    server.serve_forever()
