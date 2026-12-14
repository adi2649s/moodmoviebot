"""
Real Google Sheets synchronization for MoodMovieBot login records.
Logs verified Google OAuth sign-ins and sign-outs to the private Google Sheet
(not exposed via any web route in the application).

Supports:
1. Google Apps Script Web App webhook (GOOGLE_SHEETS_WEBHOOK_URL + GOOGLE_SHEETS_WEBHOOK_SECRET)
2. Google Service Account JSON key (GOOGLE_SERVICE_ACCOUNT_FILE) using RS256 via openssl
"""

from __future__ import annotations

import base64
import datetime as _dt
import json
import logging
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

DEFAULT_SPREADSHEET_ID = ""
DEFAULT_SHEET_NAME = "Login_Records"

_SHEETS_LOCK = threading.Lock()
_SA_TOKEN_CACHE: dict[str, object] = {"token": "", "exp": 0}


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _get_service_account_token(sa_path: Path) -> str:
    now = int(time.time())
    if _SA_TOKEN_CACHE["token"] and int(_SA_TOKEN_CACHE["exp"]) > now + 60:
        return str(_SA_TOKEN_CACHE["token"])

    sa = json.loads(sa_path.read_text(encoding="utf-8"))
    client_email = sa["client_email"]
    private_key = sa["private_key"]
    token_uri = sa.get("token_uri") or "https://oauth2.googleapis.com/token"

    header = _b64url(json.dumps({"alg": "RS256", "typ": "JWT"}, separators=(",", ":")).encode("utf-8"))
    claims = _b64url(
        json.dumps(
            {
                "iss": client_email,
                "scope": "https://www.googleapis.com/auth/spreadsheets",
                "aud": token_uri,
                "exp": now + 3600,
                "iat": now,
            },
            separators=(",", ":"),
        ).encode("utf-8")
    )
    signing_input = f"{header}.{claims}".encode("ascii")

    with tempfile.NamedTemporaryFile("w", suffix=".pem", delete=True) as kf:
        kf.write(private_key)
        kf.flush()
        proc = subprocess.run(
            ["openssl", "dgst", "-sha256", "-sign", kf.name],
            input=signing_input,
            capture_output=True,
            check=True,
        )
    jwt_assertion = f"{header}.{claims}.{_b64url(proc.stdout)}"

    form = urllib.parse.urlencode(
        {
            "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
            "assertion": jwt_assertion,
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        token_uri,
        data=form,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        data = json.loads(resp.read().decode("utf-8"))

    token = data["access_token"]
    _SA_TOKEN_CACHE["token"] = token
    _SA_TOKEN_CACHE["exp"] = now + int(data.get("expires_in", 3600))
    return token


def _sheets_api_request(method: str, url: str, token: str, payload: dict | None = None) -> dict:
    body = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Authorization": f"Bearer {token}"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _sanitize_sheet_cell(value: object, limit: int = 300) -> str:
    """Prevent spreadsheet formula injection and strip ASCII control chars."""
    text = "" if value is None else str(value)
    cleaned = "".join(ch for ch in text if ch == "\t" or ord(ch) >= 0x20).strip()
    if cleaned and cleaned[0] in ("=", "+", "-", "@", "\t", "\r"):
        cleaned = "'" + cleaned
    return cleaned[:limit]


def append_login_to_google_sheet(
    *,
    env: dict[str, str],
    login_id: str,
    timestamp_utc: str,
    local_time: str,
    name: str,
    email: str,
    auth_method: str,
    google_sub: str,
    email_verified: bool,
    client_ip: str,
    user_agent: str,
    login_count: int,
) -> dict:
    """Push a verified login row to the real Google Sheet if configured."""
    spreadsheet_id = env.get("GOOGLE_SHEET_ID", DEFAULT_SPREADSHEET_ID).strip() or DEFAULT_SPREADSHEET_ID
    webhook_url = env.get("GOOGLE_SHEETS_WEBHOOK_URL", "").strip()
    webhook_secret = env.get("GOOGLE_SHEETS_WEBHOOK_SECRET", "").strip()
    sa_file = env.get("GOOGLE_SERVICE_ACCOUNT_FILE", "").strip()

    row_values = [
        _sanitize_sheet_cell(login_id, 64),
        _sanitize_sheet_cell(timestamp_utc, 64),
        _sanitize_sheet_cell(local_time, 64),
        _sanitize_sheet_cell(name, 160),
        _sanitize_sheet_cell(email, 200),
        _sanitize_sheet_cell(auth_method, 64),
        _sanitize_sheet_cell(google_sub, 128),
        "Yes" if email_verified else "No",
        "Active",
        _sanitize_sheet_cell(client_ip, 64),
        _sanitize_sheet_cell(user_agent, 180),
        int(login_count),
    ]

    with _SHEETS_LOCK:
        if sa_file and Path(sa_file).is_file():
            try:
                token = _get_service_account_token(Path(sa_file))
                encoded_range = urllib.parse.quote(f"{DEFAULT_SHEET_NAME}!A:L", safe="")
                url = (
                    f"https://sheets.googleapis.com/v4/spreadsheets/{urllib.parse.quote(spreadsheet_id)}"
                    f"/values/{encoded_range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS"
                )
                _sheets_api_request("POST", url, token, {"values": [row_values]})
                return {"synced": True, "mode": "service_account", "spreadsheetId": spreadsheet_id}
            except Exception as exc:
                logging.warning("Google Sheets Service Account append failed: %s", exc)

        if webhook_url:
            try:
                payload = {
                    "action": "login",
                    "secret": webhook_secret,
                    "spreadsheetId": spreadsheet_id,
                    "sheetName": DEFAULT_SHEET_NAME,
                    "row": row_values,
                }
                req = urllib.request.Request(
                    webhook_url,
                    data=json.dumps(payload).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=15) as resp:
                    raw_body = resp.read().decode("utf-8", errors="ignore")
                    try:
                        parsed = json.loads(raw_body) if raw_body else {}
                    except Exception:
                        parsed = {}
                    if 200 <= resp.status < 300 and parsed.get("ok") is True:
                        return {"synced": True, "mode": "webhook", "spreadsheetId": spreadsheet_id}
                    logging.warning("Google Sheets Webhook returned non-ok response: %s", raw_body[:300])
            except Exception as exc:
                logging.warning("Google Sheets Webhook append failed: %s", exc)

    return {"synced": False, "mode": "unconfigured", "spreadsheetId": spreadsheet_id}


def mark_logout_in_google_sheet(*, env: dict[str, str], login_id: str) -> bool:
    """Update Session Status to 'Signed Out' in Google Sheets when webhook or SA is configured."""
    if not login_id:
        return False
    spreadsheet_id = env.get("GOOGLE_SHEET_ID", DEFAULT_SPREADSHEET_ID).strip() or DEFAULT_SPREADSHEET_ID
    webhook_url = env.get("GOOGLE_SHEETS_WEBHOOK_URL", "").strip()
    webhook_secret = env.get("GOOGLE_SHEETS_WEBHOOK_SECRET", "").strip()
    sa_file = env.get("GOOGLE_SERVICE_ACCOUNT_FILE", "").strip()

    with _SHEETS_LOCK:
        if sa_file and Path(sa_file).is_file():
            try:
                token = _get_service_account_token(Path(sa_file))
                encoded_col = urllib.parse.quote(f"{DEFAULT_SHEET_NAME}!A:A", safe="")
                read_url = f"https://sheets.googleapis.com/v4/spreadsheets/{urllib.parse.quote(spreadsheet_id)}/values/{encoded_col}"
                res = _sheets_api_request("GET", read_url, token)
                for idx, r in enumerate(res.get("values", []), start=1):
                    if r and r[0] == login_id:
                        cell = urllib.parse.quote(f"{DEFAULT_SHEET_NAME}!I{idx}", safe="")
                        upd_url = (
                            f"https://sheets.googleapis.com/v4/spreadsheets/{urllib.parse.quote(spreadsheet_id)}"
                            f"/values/{cell}?valueInputOption=USER_ENTERED"
                        )
                        _sheets_api_request("PUT", upd_url, token, {"values": [["Signed Out"]]})
                        return True
            except Exception as exc:
                logging.warning("Google Sheets Service Account logout update failed: %s", exc)

        if webhook_url:
            try:
                payload = {
                    "action": "logout",
                    "secret": webhook_secret,
                    "spreadsheetId": spreadsheet_id,
                    "sheetName": DEFAULT_SHEET_NAME,
                    "loginId": login_id,
                    "timestampUtc": _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC"),
                }
                req = urllib.request.Request(
                    webhook_url,
                    data=json.dumps(payload).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=8):
                    return True
            except Exception as exc:
                logging.warning("Google Sheets Webhook logout update failed: %s", exc)
    return False
