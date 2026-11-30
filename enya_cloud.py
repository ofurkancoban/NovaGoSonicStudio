"""Read-only bridge to the Enya Music cloud for NOVA Go Sonic presets.

The browser never talks to Enya directly. server.py forwards a small whitelist of
requests here, each with the session of the visitor who made it (see sessions.py), so every
visitor only ever acts with their own Enya account. The login token is never logged or returned
to the browser; the password is never stored.
"""
import base64
import hashlib
import json
import os
import random
import re
import string
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import envconf

# Service details live in .env (ENYA_*), not in the code.
API = envconf.get("ENYA_API_BASE").rstrip("/")
CDN = envconf.get("ENYA_CDN_BASE").rstrip("/")
AI_PATH = envconf.get("ENYA_AI_PATH")
DEVICE_TYPE = "7"  # NOVA Go Sonic
APP_VERSION = envconf.get("ENYA_APP_VERSION", "4.4.0")
OK_CODES = {"0", "200", "2000"}

# Public key used to encrypt the password at login (ENYA_RSA_PUBLIC_KEY in .env).
RSA_PUBLIC_KEY = envconf.get("ENYA_RSA_PUBLIC_KEY")

ROOT = Path(__file__).resolve().parent
DATA = Path(envconf.get("ENYAHACK_DATA") or ROOT)
CACHE = DATA / "presets" / "cache"
CACHE_MAX_BYTES = 200 * 1024 * 1024  # thumbnail cache cap; the oldest files go first
IMG_HOST_SUFFIX = envconf.get("ENYA_IMG_HOST_SUFFIX").lower()
IMG_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif"}


class CloudError(RuntimeError):
    pass


_lock = threading.Lock()  # one sign in at a time (openssl runs per sign in)


def _rsa(text: str) -> str:
    pem = "-----BEGIN PUBLIC KEY-----\n"
    pem += "\n".join(RSA_PUBLIC_KEY[i : i + 64] for i in range(0, len(RSA_PUBLIC_KEY), 64))
    pem += "\n-----END PUBLIC KEY-----\n"
    with tempfile.NamedTemporaryFile("w", suffix=".pem") as f:
        f.write(pem)
        f.flush()
        # The secret goes through stdin, never the command line.
        res = subprocess.run(
            ["openssl", "pkeyutl", "-encrypt", "-pubin", "-inkey", f.name, "-pkeyopt", "rsa_padding_mode:pkcs1"],
            input=text.encode(), capture_output=True,
        )
    if res.returncode != 0:
        raise CloudError("openssl failed to encrypt the password.")
    return base64.b64encode(res.stdout).decode()


def _headers(sess: dict) -> dict:
    return {
        "Content-Type": "application/json;charset=UTF-8",
        "User-Agent": "okhttp/4.12.0",
        "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
        "phoneModel": "Pixel 7",
        "phoneSystemVersion": "14",
        "commonInstrumentCategory": "0",
        "Authorization": sess.get("token", ""),
        "user_id": sess.get("user_id", ""),
        "version": APP_VERSION,
        "systemType": "1",
        "randomKey": "".join(random.choices(string.ascii_letters + string.digits, k=32)),
        "deviceId": sess.get("device", ""),
        "channel": "googleplay",
        "networkType": "WIFI",
        "systemLanguage": "en",
        "Accept-Language": "en",
        "deviceType": DEVICE_TYPE,
    }


def _configured():
    for name, value in (("ENYA_API_BASE", API), ("ENYA_RSA_PUBLIC_KEY", RSA_PUBLIC_KEY)):
        if not value:
            raise RuntimeError(f"{name} is missing. Add it to EnyaHack/.env (see .env.example) and restart.")


def _call(sess: dict, method: str, path: str, params: dict | None = None, body: dict | None = None):
    _configured()
    url = API + path + ("?" + urllib.parse.urlencode(params) if params else "")
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers=_headers(sess))
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            payload = json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raise CloudError(f"Enya cloud HTTP {e.code}") from None
    except urllib.error.URLError as e:
        raise CloudError(f"Cannot reach the Enya cloud: {e.reason}") from None
    code = str(payload.get("code"))
    if code not in OK_CODES:
        if code in {"401", "4001", "1001", "6000"} and sess.get("token"):
            sess.update(token="", user_id="", nickname="")
            raise CloudError("Enya session expired, please sign in again.")
        raise CloudError(f"Enya cloud refused the request (code {code}).")
    return payload.get("data")


# ---------- Session ----------

def status(sess: dict | None) -> dict:
    sess = sess or {}
    return {"loggedIn": bool(sess.get("token")), "nickname": sess.get("nickname", "")}


def login(sess: dict, email: str, password: str) -> dict:
    email = email.strip()[:200]
    if not email or not password:
        raise CloudError("Email and password are required.")
    with _lock:
        sess.update(token="", user_id="", nickname="")
        data = _call(sess, "POST", "/api/user/email/login", body={"email": email, "password": _rsa(password)})
        if not isinstance(data, dict) or not data.get("token"):
            raise CloudError("Sign in failed. Check your email and password.")
        sess["token"] = str(data["token"])
        sess["user_id"] = str(data.get("userId") or data.get("id") or "")
        sess["nickname"] = str(data.get("nickname") or "")[:60]
    return status(sess)


# ---------- Normalizing ----------

def _img_url(path) -> str:
    if not path or not isinstance(path, str):
        return ""
    url = path if path.startswith("http") else CDN + "/" + path.lstrip("/")
    return "/api/enya/img?u=" + urllib.parse.quote(url, safe="")


def _author(t: dict) -> str:
    name = _author_raw(t)
    # Some users have their email as display name; show only the part before "@".
    return name.split("@", 1)[0] if "@" in name else name


def _author_raw(t: dict) -> str:
    if t.get("author"):
        return str(t["author"])
    info = t.get("userInfo")
    if isinstance(info, dict):
        return str(info.get("nickname") or "")
    if isinstance(info, str):
        m = re.search(r"""['"]nickname['"]\s*:\s*['"]([^'"]*)['"]""", info)
        if m:
            return m.group(1)
    return str(t.get("nickname") or "")


def _vo(t: dict):
    vo = t.get("novaGoSonicVO")
    if isinstance(vo, dict):
        return vo
    raw = t.get("toneDetail")
    if isinstance(raw, str) and raw.startswith("{"):
        try:
            return json.loads(raw)
        except ValueError:
            return None
    return raw if isinstance(raw, dict) else None


def _int(v, default=None):
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


def _item(t: dict, group: str, bank=None) -> dict:
    return {
        "id": str(t.get("id") or ""),
        "group": group,
        "name": str(t.get("engName") or t.get("name") or "Untitled")[:60],
        "author": _author(t)[:40],
        "bank": _int(t.get("toneType"), _int(bank, 0)),
        "slot": _int(t.get("sort")),
        "style": str(t.get("toneStyle") or t.get("typeName") or "")[:30],
        "likes": _int(t.get("supportCount"), 0),
        "uses": _int(t.get("usageCount"), 0),
        "thumb": _img_url(t.get("imgPath")),
        "img": str(t.get("imgPath") or "")[:300],
        "vo": _vo(t),
    }


def _page(data, group, bank):
    data = data if isinstance(data, dict) else {}
    records = data.get("records") or []
    return {
        "items": [_item(t, group, bank) for t in records if isinstance(t, dict)],
        "page": _int(data.get("current"), 1),
        "pages": _int(data.get("pages"), 1),
        "total": _int(data.get("total"), 0),
    }


def _need_login(sess: dict):
    if not sess.get("token"):
        raise CloudError("Sign in to the Enya cloud first (Presets button, top right).")


# ---------- Read endpoints ----------

def banks(sess: dict) -> dict:
    """The four presets stored in each of the four modes on the guitar."""
    if not sess.get("token"):
        # Signed out: only the factory catalogue, never another visitor's guitar.
        dump = ROOT / "presets" / "catalog.raw.json"  # written by tools/fetch_presets.py
        if dump.exists():
            cats = json.loads(dump.read_text())
            items = [_item(t, "bank", c.get("toneType")) for c in cats for t in (c.get("list") or []) if isinstance(t, dict)]
            return {"items": items, "offline": True}
        raise CloudError("Sign in to the Enya cloud first (Presets button, top right).")
    # Per account cache (the slots differ per guitar), named by a hash of the user id.
    cache = CACHE / ("banks_" + hashlib.sha256(sess.get("user_id", "").encode()).hexdigest()[:16] + ".json")
    try:
        cats = _call(sess, "GET", "/api/hardware/hardwareTone/list/v2",
                     params={"deviceType": DEVICE_TYPE, "deviceId": "", "specification": 0}) or []
    except CloudError:
        # No network or the cloud is down: fall back to the last copy we saw.
        if cache.exists():
            return {"items": json.loads(cache.read_text()), "offline": True}
        raise
    items = []
    for cat in cats:
        for t in cat.get("list") or []:
            if isinstance(t, dict):
                items.append(_item(t, "bank", cat.get("toneType")))
    CACHE.mkdir(parents=True, exist_ok=True)
    cache.write_text(json.dumps(items, ensure_ascii=False))
    return {"items": items, "offline": False}


def community(sess: dict, bank: int, page: int, query: str) -> dict:
    _need_login(sess)
    data = _call(sess, "GET", "/api/hardware/hardwareTone/userUploadTonePage",
                 params={"toneType": str(bank), "keyWord": query[:40], "deviceType": DEVICE_TYPE,
                         "specification": 0, "page": max(1, page), "pageSize": 30})
    return _page(data, "community", bank)


def mine(sess: dict, bank: int, page: int, query: str) -> dict:
    _need_login(sess)
    data = _call(sess, "POST", "/api/hardware/hardwareTone/userCustomToneList",
                 body={"toneType": str(bank), "keyWord": query[:40], "deviceType": DEVICE_TYPE,
                       "specification": 0, "page": max(1, page), "pageSize": 30})
    return _page(data, "mine", bank)


def detail(sess: dict, tone_id: str) -> dict:
    _need_login(sess)
    if not re.fullmatch(r"[0-9A-Za-z_-]{1,40}", tone_id or ""):
        raise CloudError("Bad preset id.")
    data = _call(sess, "GET", "/api/hardware/hardwareTone/novaGoSonic/detail", params={"id": tone_id, "specification": 0})
    return _item(data or {}, "detail")


def _trim_cache() -> None:
    files = sorted((f for f in CACHE.iterdir() if f.is_file() and not f.name.startswith("banks_")), key=lambda f: f.stat().st_mtime)
    total = sum(f.stat().st_size for f in files)
    while files and total > CACHE_MAX_BYTES:
        f = files.pop(0)
        total -= f.stat().st_size
        f.unlink(missing_ok=True)


def image(sess: dict, url: str) -> tuple[bytes, str]:
    """Thumbnail from the Enya CDN, cached on disk after the first view. Thumbnails already in
    the cache are served to everybody; only signed in visitors make the server download new ones."""
    p = urllib.parse.urlparse(url or "")
    host = (p.hostname or "").lower()
    if p.scheme != "https" or not IMG_HOST_SUFFIX or not host.endswith(IMG_HOST_SUFFIX) or not re.fullmatch(r"[a-z0-9.-]+", host):
        raise CloudError("Image host not allowed.")
    ext = Path(p.path).suffix.lower()
    ctype = IMG_TYPES.get(ext, "image/png")
    CACHE.mkdir(parents=True, exist_ok=True)
    f = CACHE / (hashlib.sha1(url.encode()).hexdigest() + (ext if ext in IMG_TYPES else ".png"))
    if not f.exists():
        _need_login(sess)
        req = urllib.request.Request(url, headers={"User-Agent": "okhttp/4.12.0"})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                blob = r.read(5_000_000)
        except (urllib.error.URLError, OSError) as e:
            raise CloudError(f"Image download failed: {e}") from None
        f.write_bytes(blob)
        _trim_cache()
    return f.read_bytes(), ctype


# ---------- Enya AI (the assistant behind the app's AI robot on the effect page) ----------

def ai_tone(sess: dict, prompt: str, conversation_id: str = "", language: str = "en") -> dict:
    """Asks Enya's AI for a tone. Returns its text answer and the tone cards it suggests."""
    _need_login(sess)
    _configured()
    if not AI_PATH:
        raise RuntimeError("ENYA_AI_PATH is missing. Add it to EnyaHack/.env (see .env.example) and restart.")
    prompt = prompt.strip()[:1000]
    if not prompt:
        raise CloudError("Empty prompt.")
    body = {
        "query": prompt,
        "conversation_id": conversation_id if re.fullmatch(r"[0-9a-fA-F-]{8,64}", conversation_id or "") else "",
        "parent_message_id": "",
        "response_mode": "streaming",
        "files": [],
        "inputs": {
            "page_context": "effect_page",
            "instrument_code": "2",  # NewInstrumentsType.GUITAR
            "device_type": DEVICE_TYPE,
            "specification": 0,
            "amp_count": 0,
            "language": language if re.fullmatch(r"[a-z]{2}(-[A-Za-z]{2})?", language or "") else "en",
            "mode": "1",
        },
    }
    url = API + AI_PATH
    headers = _headers(sess)
    headers.update({"Accept": "text/event-stream", "Cache-Control": "no-cache"})
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST", headers=headers)
    answer, conv, error = [], "", ""
    try:
        # 85 s: below Cloudflare's 100 s limit for a proxied request.
        with urllib.request.urlopen(req, timeout=85) as r:
            ctype = r.headers.get("Content-Type", "")
            if "event-stream" not in ctype:
                payload = json.loads(r.read().decode("utf-8") or "{}")
                code = str(payload.get("code"))
                raise CloudError(f"Enya AI refused the request (code {code}).")
            for raw in r:
                line = raw.decode("utf-8", "replace").strip()
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                try:
                    msg = json.loads(data)
                except ValueError:
                    continue
                conv = msg.get("conversation_id") or conv
                ev = msg.get("event")
                if ev in ("message", "agent_message") and msg.get("answer"):
                    answer.append(msg["answer"])
                elif ev == "error":
                    error = str(msg.get("message") or "Enya AI error")
                elif ev == "message_end":
                    break
    except urllib.error.HTTPError as e:
        raise CloudError(f"Enya AI HTTP {e.code}") from None
    except urllib.error.URLError as e:
        raise CloudError(f"Cannot reach Enya AI: {e.reason}") from None
    if error and not answer:
        raise CloudError(error)

    full = "".join(answer)
    text, _, extra = full.partition("###SPLIT###")
    tones = []
    try:
        model = json.loads(extra.strip()) if extra.strip() else {}
    except ValueError:
        model = {}
    for card in model.get("cards") or []:
        content = (card or {}).get("card_content") or {}
        eff = content.get("inspire_effects_content") or {}
        params = ((card or {}).get("action") or {}).get("params") or {}
        raw_vo = params.get("inspireToneDetailJson")
        vo = None
        if isinstance(raw_vo, str):
            try:
                vo = json.loads(raw_vo)
            except ValueError:
                vo = None
        elif isinstance(raw_vo, dict):
            vo = raw_vo
        if isinstance(vo, dict) and isinstance(vo.get("novaGoSonicVO"), dict):
            vo = vo["novaGoSonicVO"]
        if isinstance(vo, dict):
            tones.append({"id": str(eff.get("id") or ""), "name": str(eff.get("name") or "Enya tone")[:60], "vo": vo})
    return {"text": text.strip()[:4000], "conversationId": conv, "tones": tones[:3]}


# ---------- Writing a preset into a guitar slot (the only write this bridge does) ----------

def resolve_device(sess: dict, raw_hex: str) -> str:
    """The guitar id the cloud knows, from the user's registered devices (never guessed)."""
    _need_login(sess)
    data = _call(sess, "GET", "/api/hardware/device/user/list") or {}
    records = data.get("records") if isinstance(data, dict) else data
    sonic = [str(d.get("deviceId") or "") for d in (records or [])
             if isinstance(d, dict) and str(d.get("deviceType") or "") == DEVICE_TYPE and d.get("deviceId")]
    raw_hex = (raw_hex or "").strip().lower()
    if raw_hex:
        for dev in sonic:
            if dev.lower() == raw_hex:
                return dev
    if len(sonic) == 1:
        return sonic[0]
    if not sonic:
        raise CloudError("No NOVA Go Sonic is registered on this Enya account. Pair it once in the Enya app.")
    raise CloudError("Several guitars on this account; connect the guitar so its id can be matched.")


def replace_slot(sess: dict, raw_hex: str, bank: int, slot: int, tone_id: str, name: str, img: str) -> dict:
    """Puts an existing cloud preset into one of the guitar's 16 slots (same call as the app)."""
    _need_login(sess)
    if bank not in range(4) or slot not in range(4):
        raise CloudError("Bad mode or slot.")
    if not re.fullmatch(r"[0-9A-Za-z_-]{1,40}", tone_id or ""):
        raise CloudError("This tone has no Enya cloud id, it can only be written to the guitar.")
    device_id = resolve_device(sess, raw_hex)
    _call(sess, "POST", "/api/hardware/hardwareTone/replaceTone", body={
        "deviceId": device_id, "toneType": str(bank), "sort": str(slot), "id": tone_id,
        "name": (name or "")[:40], "imgPath": img if (img or "").startswith("https://") else "",
        "operType": "1", "deviceType": DEVICE_TYPE, "specification": "0",
    })
    return banks(sess)
