"""Per visitor sessions and the Our AI quota.

Every browser gets its own random session id in an HttpOnly cookie. The server keeps, per
session, the Enya sign in of that visitor (token, user id, nickname) so one visitor never acts
with another visitor's account. Only a SHA-256 hash of the session id is stored, so the session
file alone cannot be used to take over a session. Passwords are never stored.

The file lives in ENYAHACK_DATA (default: the app folder) as .sessions.json, mode 600.
Standard library only.
"""
import hashlib
import json
import os
import secrets
import threading
import time
from pathlib import Path

import envconf

ROOT = Path(__file__).resolve().parent
DATA = Path(envconf.get("ENYAHACK_DATA") or ROOT)
FILE = DATA / ".sessions.json"

IDLE_SECONDS = 30 * 86400  # a session that was not used for 30 days is dropped
COOKIE = "enyahack_sid"

AI_HOURLY_LIMIT = int(envconf.get("AI_HOURLY_LIMIT", "5") or 5)  # Our AI tones per user per hour
AI_DAILY_CAP = int(envconf.get("AI_DAILY_CAP", "500") or 500)  # Our AI tones per day for everybody together

_lock = threading.RLock()
_sessions: dict[str, dict] = {}  # sha256(session id) -> session
_ai_use: dict[str, list[float]] = {}  # user key -> timestamps of Our AI requests
_ai_all: list[float] = []  # timestamps of every Our AI request (daily cap)
_login_tries: dict[str, list[float]] = {}  # client key -> failed sign in timestamps (memory only)


def _key(sid: str) -> str:
    return hashlib.sha256(sid.encode()).hexdigest()


def _load() -> None:
    try:
        data = json.loads(FILE.read_text())
    except (OSError, ValueError):
        return
    if isinstance(data, dict):
        _sessions.update({k: v for k, v in (data.get("sessions") or {}).items() if isinstance(v, dict)})
        _ai_use.update({k: [float(t) for t in v] for k, v in (data.get("ai") or {}).items() if isinstance(v, list)})
        _ai_all.extend(float(t) for t in data.get("aiAll") or [])


def save() -> None:
    with _lock:
        now = time.time()
        for k in [k for k, s in _sessions.items() if now - s.get("seen", 0) > IDLE_SECONDS]:
            del _sessions[k]
        for k in list(_ai_use):
            _ai_use[k] = [t for t in _ai_use[k] if now - t < 3600]
            if not _ai_use[k]:
                del _ai_use[k]
        _ai_all[:] = [t for t in _ai_all if now - t < 86400]
        DATA.mkdir(parents=True, exist_ok=True)
        tmp = FILE.with_suffix(".tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump({"sessions": _sessions, "ai": _ai_use, "aiAll": _ai_all}, f)
        os.replace(tmp, FILE)


def new_session() -> dict:
    return {"token": "", "user_id": "", "nickname": "", "device": secrets.token_hex(8),
            "created": time.time(), "seen": time.time()}


def get(sid: str | None) -> dict | None:
    """The session for this id, or None when it is unknown or expired."""
    if not sid or len(sid) > 100:
        return None
    with _lock:
        s = _sessions.get(_key(sid))
        if not s:
            return None
        if time.time() - s.get("seen", 0) > IDLE_SECONDS:
            del _sessions[_key(sid)]
            return None
        s["seen"] = time.time()
        return s


def create() -> tuple[str, dict]:
    sid = secrets.token_urlsafe(32)
    s = new_session()
    with _lock:
        _sessions[_key(sid)] = s
    return sid, s


def destroy(sid: str | None) -> None:
    if not sid:
        return
    with _lock:
        _sessions.pop(_key(sid), None)
        save()


# ---------- Our AI quota ----------

def _user_key(s: dict) -> str:
    # Per Enya account, so several browsers of one person share the same five requests.
    return "u:" + (s.get("user_id") or s.get("device") or "?")


def quota(s: dict) -> dict:
    """{limit, left, resetIn}: resetIn is the seconds until the next request is free again."""
    now = time.time()
    with _lock:
        used = [t for t in _ai_use.get(_user_key(s), []) if now - t < 3600]
        left = max(0, AI_HOURLY_LIMIT - len(used))
        reset = int(3600 - (now - min(used))) + 1 if used and left == 0 else 0
        day = [t for t in _ai_all if now - t < 86400]
        if len(day) >= AI_DAILY_CAP:
            left, reset = 0, max(reset, int(86400 - (now - min(day))) + 1)
    return {"limit": AI_HOURLY_LIMIT, "left": left, "resetIn": reset}


def reserve_ai(s: dict) -> float | None:
    """Takes one Our AI request from the quota; returns its stamp, or None when none is left."""
    with _lock:
        if quota(s)["left"] <= 0:
            return None
        stamp = time.time()
        _ai_use.setdefault(_user_key(s), []).append(stamp)
        _ai_all.append(stamp)
        save()
        return stamp


def refund_ai(s: dict, stamp: float) -> None:
    """Gives a request back when Our AI failed, so errors never eat the quota."""
    with _lock:
        lst = _ai_use.get(_user_key(s), [])
        if stamp in lst:
            lst.remove(stamp)
        if stamp in _ai_all:
            _ai_all.remove(stamp)
        save()


# ---------- Sign in attempts ----------

LOGIN_TRIES = 10
LOGIN_WINDOW = 15 * 60


def login_allowed(client: str) -> bool:
    now = time.time()
    with _lock:
        tries = [t for t in _login_tries.get(client, []) if now - t < LOGIN_WINDOW]
        _login_tries[client] = tries
        return len(tries) < LOGIN_TRIES


def login_failed(client: str) -> None:
    with _lock:
        _login_tries.setdefault(client, []).append(time.time())


_load()
