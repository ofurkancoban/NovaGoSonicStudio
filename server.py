"""Local server for EnyaHack.

Serves the web UI on http://localhost:8765 and proxies AI tone requests to the
OpenAI-compatible chat API configured in .env, so the key never reaches the browser.
On a public server it runs behind Caddy (see deploy/ and README.md), which handles HTTPS and the
static files; PUBLIC_ORIGIN in .env names the public address.

Settings (AI_API_KEY, AI_API_BASE, AI_MODELS, ENYA_*) come from the environment or ./.env.
Standard library only.

Our AI is only for people signed in with an Enya account, always uses one fixed model (the
DeepSeek entry in AI_MODELS) and never tells the browser which model or provider it uses.
"""
import sys
import base64
import hashlib
import http.cookies
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import enya_cloud
import envconf
import sessions

ROOT = Path(__file__).resolve().parent
PORT = int(envconf.get("ENYAHACK_PORT", "8765"))
HOST = envconf.get("ENYAHACK_HOST", "127.0.0.1")
# Public address when deployed, e.g. https://studio.example.com (no trailing slash).
PUBLIC_ORIGIN = envconf.get("PUBLIC_ORIGIN").rstrip("/")
# Behind Caddy every request comes from 127.0.0.1; with TRUST_PROXY=1 the client address is
# taken from the X-Forwarded-For entry Caddy adds (only used to slow down password guessing).
TRUST_PROXY = envconf.get("TRUST_PROXY") == "1"
SECURE_COOKIE = PUBLIC_ORIGIN.startswith("https://")
API_BASE = envconf.get("AI_API_BASE").rstrip("/")

# The one model Our AI uses: the DeepSeek entry in AI_MODELS (.env, comma separated), else the first.
PREFERRED_MODELS = [m.strip() for m in envconf.get("AI_MODELS").split(",") if m.strip()]
MODEL = next((m for m in PREFERRED_MODELS if "deepseek" in m.lower()), PREFERRED_MODELS[0] if PREFERRED_MODELS else "")

# What the browser sees when Our AI fails; the real reason (which may name the model or the
# provider) only goes to the server console.
AI_UNAVAILABLE = "Our AI is not available right now. Please try again in a moment."

SYSTEM_PROMPT = """You are a guitar tone designer for the Enya NOVA Go Sonic, a solid-body smart
electric guitar with a built-in speaker and an onboard effects engine. Treat it
like an electric guitar into an amp: high gain, heavy distortion and long sustain are all fine.
Keep in mind that the tone is often heard through the guitar's small built-in speaker, so very
deep bass and extreme treble can sound boomy or harsh there.

Effect chain and parameters (all integers):
- amp: on (bool), type (0 = "Deluxe Clean", a clean American combo; 1 = "100 Dist", a high gain amp),
  gain 0-100 (Volume on Clean, Preamp on Dist), master 0-100, bass 0-100, middle 0-100,
  treble 0-100, presence 0-100 (only used on Dist).
- eq: on (bool), pregainDb -6..6, bandsDb: exactly 5 values in dB, each -12..12,
  for 80 Hz, 240 Hz, 750 Hz, 2200 Hz, 6600 Hz.
- mod: on (bool), type (0 = Chorus, 1 = Tremolo, 2 = Vibrato), rate 0-100, depth 0-100.
- gate: on (bool), threshold 0-100, attack 0-100, release 0-100, hold 0-100.
- delay: on (bool), time 0-600 (milliseconds), level 0-100, feedback 0-100.
- reverb: on (bool), level 0-100, decay 0-100.

The guitar has four modes: Clean, Overdrive, Distortion, High Gain. Each mode stores its own
tone, and the settings you produce are written to the ACTIVE mode. Respect the character of the
active mode: Clean usually uses the Deluxe Clean amp; Overdrive is a light to medium crunch;
Distortion and High Gain use the 100 Dist amp with progressively more gain and usually the noise gate.
If the user explicitly asks for a sound that does not fit the mode, follow the user.

The user gives a tone request, the active mode and the current settings. If the request is a
relative tweak ("brighter", "less reverb"), start from the current settings and change only what
is needed. Otherwise design complete tones.

Always return THREE clearly different alternatives that all satisfy the request, for example a
faithful version, a warmer or darker take, and a more ambient or more aggressive take. They must
differ audibly, not just by one or two points on a single knob.

Reply with ONE JSON object and nothing else, using exactly this shape:
{"alternatives": [
  {"name": "...", "explanation": "...", "amp": {...}, "eq": {...}, "mod": {...},
   "gate": {...}, "delay": {...}, "reverb": {...}},
  {...}, {...}
]}
"name" is a short tone name (max 4 words). "explanation" is one or two sentences written in the
same language as the user's request, saying what makes this alternative different.
Include every module and every field in every alternative."""


def load_api_key() -> str:
    return envconf.get("AI_API_KEY")


# 85 s: below Cloudflare's 100 s limit for a proxied request.
def api_call(path: str, payload: dict | None = None, method: str = "POST", timeout: int = 85) -> dict:
    key = load_api_key()
    if not key:
        raise RuntimeError("AI_API_KEY is not set. Put AI_API_KEY=... into EnyaHack/.env and restart.")
    if not API_BASE:
        raise RuntimeError("AI_API_BASE is not set. Put AI_API_BASE=... into EnyaHack/.env and restart.")
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(
        f"{API_BASE}{path}",
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode())
    except urllib.error.HTTPError as err:
        detail = err.read().decode(errors="replace")[:400]
        raise RuntimeError(f"AI API error {err.code}: {detail}") from None
    except urllib.error.URLError as err:
        raise RuntimeError(f"Cannot reach the AI API: {err.reason}") from None


def extract_json(text: str) -> dict:
    # Strip reasoning blocks and code fences some models add around the JSON.
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.S)
    text = re.sub(r"```(?:json)?", "", text)
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        raise RuntimeError("Model reply contained no JSON object.")
    return json.loads(text[start : end + 1])


def generate_tones(prompt: str, current: dict, mode: str) -> dict:
    if not MODEL:
        raise RuntimeError("AI_MODELS is not set in .env.")
    user_msg = (
        f"Tone request: {prompt}\n\n"
        f"Active mode: {mode or 'unknown'}\n\n"
        f"Current settings:\n{json.dumps(current, ensure_ascii=False)}"
    )
    res = api_call(
        "/chat/completions",
        {
            "model": MODEL,
            "temperature": 0.7,
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": user_msg},
            ],
        },
    )
    content = res["choices"][0]["message"]["content"] or ""
    data = extract_json(content)
    alts = data.get("alternatives") if isinstance(data, dict) else None
    if not isinstance(alts, list):
        # Some models ignore the wrapper and return a single tone object.
        alts = [data]
    alts = [a for a in alts if isinstance(a, dict)][:3]
    if not alts:
        raise RuntimeError("Model returned no usable tone.")
    return {"alternatives": alts}


def _csp() -> str:
    """Content Security Policy for the page; the inline import map is allowed by its hash."""
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    hashes = []
    for m in re.finditer(r"<script type=\"importmap\">(.*?)</script>", html, flags=re.S):
        digest = base64.b64encode(hashlib.sha256(m.group(1).encode()).digest()).decode()
        hashes.append(f"'sha256-{digest}'")
    return ("default-src 'self'; "
            f"script-src 'self' {' '.join(hashes)}; "
            "style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: blob:; "
            "connect-src 'self' data: blob:; "
            "font-src 'self' data:; "
            "media-src 'self' blob:; "
            "object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")


CSP = _csp()


def _limit_text(seconds: int) -> str:
    mins = max(1, round(seconds / 60))
    return f"{mins} min" if mins < 90 else f"{round(mins / 60)} h"


class Handler(SimpleHTTPRequestHandler):
    timeout = 30  # a client that stops sending is dropped after 30 s

    # ---------- Helpers ----------

    def _json(self, status: int, obj: dict, cookie: str | None = None) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        if cookie is not None:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(body)

    def _body(self, limit: int) -> dict:
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length > limit:
            raise ValueError("Request too large.")
        data = json.loads(self.rfile.read(length) or b"{}")
        return data if isinstance(data, dict) else {}

    def _sid(self) -> str | None:
        jar = http.cookies.SimpleCookie()
        try:
            jar.load(self.headers.get("Cookie", ""))
        except http.cookies.CookieError:
            return None
        m = jar.get(sessions.COOKIE)
        return m.value if m else None

    def _session(self) -> dict | None:
        return sessions.get(self._sid())

    @staticmethod
    def _cookie(sid: str, max_age: int) -> str:
        c = f"{sessions.COOKIE}={sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}"
        return c + ("; Secure" if SECURE_COOKIE else "")

    def _client(self) -> str:
        addr = self.client_address[0]
        if TRUST_PROXY and addr in ("127.0.0.1", "::1"):
            fwd = [p.strip() for p in self.headers.get("X-Forwarded-For", "").split(",") if p.strip()]
            if fwd:
                return fwd[-1]
        return addr

    def _blocked(self) -> bool:
        # Allow list, compared in lower case because the macOS file system ignores case (a deny
        # list for ".py" let "/server.PY" through). Only the page itself, its root level scripts and
        # styles, assets/ and the three.js package are served; never dotfiles (.env holds the keys),
        # Python sources, presets/ or tooling files.
        path = urllib.parse.unquote(self.path.split("?", 1)[0].split("#", 1)[0]).lower()
        parts = [p for p in re.split(r"[/\\]", path) if p]
        if any(p.startswith(".") or "\x00" in p for p in parts):
            return True
        if not parts:
            return False  # "/" serves index.html
        if parts[0] == "assets":
            return False
        if parts[:2] == ["node_modules", "three"]:
            return False
        return not (len(parts) == 1 and Path(parts[0]).suffix in {".html", ".js", ".css"})

    def _same_origin(self) -> bool:
        # API routes act with the visitor's Enya sign in and spend the AI key, so only our own
        # page may call them: the Host must be ours (stops DNS rebinding) and so must the Origin.
        host = self.headers.get("Host", "")
        origin = self.headers.get("Origin")
        local = {f"localhost:{PORT}", f"127.0.0.1:{PORT}"}
        hosts = set(local)
        origins = {f"http://{a}" for a in local}
        if PUBLIC_ORIGIN:
            hosts.add(urllib.parse.urlparse(PUBLIC_ORIGIN).netloc)
            origins.add(PUBLIC_ORIGIN)
        if host not in hosts:
            return False
        return origin is None or origin in origins

    # ---------- Enya cloud ----------

    def _enya_get(self) -> None:
        url = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(url.query)
        arg = lambda k, d="": (q.get(k) or [d])[0]
        num = lambda k, d: int(arg(k, str(d))) if arg(k, str(d)).lstrip("-").isdigit() else d
        sess = self._session() or sessions.new_session()  # a throwaway, signed out session
        token_before = sess.get("token")
        try:
            if url.path == "/api/enya/img":
                blob, ctype = enya_cloud.image(sess, arg("u"))
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(blob)))
                self.end_headers()
                self.wfile.write(blob)
                return
            if url.path == "/api/enya/status":
                st = enya_cloud.status(sess)
                if st["loggedIn"]:
                    st["ai"] = sessions.quota(sess)
                self._json(200, st)
                return
            routes = {
                "/api/enya/banks": lambda: enya_cloud.banks(sess),
                "/api/enya/community": lambda: enya_cloud.community(sess, num("bank", 0) % 4, num("page", 1), arg("q")),
                "/api/enya/mine": lambda: enya_cloud.mine(sess, num("bank", 0) % 4, num("page", 1), arg("q")),
                "/api/enya/detail": lambda: enya_cloud.detail(sess, arg("id")),
            }
            fn = routes.get(url.path)
            if not fn:
                self.send_error(404)
                return
            self._json(200, fn())
        except enya_cloud.CloudError as err:
            self._json(502, {"error": str(err)})
        except Exception as err:  # noqa: BLE001
            print(f"Cloud bridge error on {url.path}: {err}", file=sys.stderr)
            self._json(502, {"error": f"Cloud bridge error: {type(err).__name__}"})
        finally:
            if sess.get("token") != token_before:
                sessions.save()  # the cloud ended this sign in

    def _enya_post(self) -> None:
        sid = self._sid()
        sess = sessions.get(sid)
        try:
            body = self._body(10_000)
            if self.path == "/api/enya/login":
                client = self._client()
                if not sessions.login_allowed(client):
                    self._json(429, {"error": "Too many sign in attempts. Please wait 15 minutes."})
                    return
                # A fresh session id on every sign in (no session fixation).
                sessions.destroy(sid)
                sid, sess = sessions.create()
                try:
                    st = enya_cloud.login(sess, str(body.get("email") or ""), str(body.get("password") or ""))
                except enya_cloud.CloudError:
                    sessions.login_failed(client)
                    sessions.destroy(sid)
                    raise
                sessions.save()
                st["ai"] = sessions.quota(sess)
                self._json(200, st, cookie=self._cookie(sid, sessions.IDLE_SECONDS))
                return
            if self.path == "/api/enya/logout":
                sessions.destroy(sid)
                self._json(200, {"loggedIn": False, "nickname": ""}, cookie=self._cookie("", 0))
                return
            if sess is None:
                raise enya_cloud.CloudError("Sign in to the Enya cloud first (Presets button, top right).")
            if self.path == "/api/enya/ai":
                self._json(200, enya_cloud.ai_tone(sess, str(body.get("prompt") or ""), str(body.get("conversationId") or ""),
                                                   str(body.get("language") or "en")))
            elif self.path == "/api/enya/slot":
                self._json(200, enya_cloud.replace_slot(
                    sess, str(body.get("deviceId") or ""), int(body.get("bank", -1)), int(body.get("slot", -1)),
                    str(body.get("id") or ""), str(body.get("name") or ""), str(body.get("img") or "")))
            else:
                self.send_error(404)
            sessions.save()  # the cloud may have ended the sign in
        except enya_cloud.CloudError as err:
            self._json(401 if self.path == "/api/enya/login" else 502, {"error": str(err)})
        except Exception as err:  # noqa: BLE001
            print(f"Cloud bridge error on {self.path}: {err}", file=sys.stderr)
            self._json(502, {"error": f"Cloud bridge error: {type(err).__name__}"})

    # ---------- Our AI ----------

    def _tone(self) -> None:
        sess = self._session()
        if not sess or not sess.get("token"):
            self._json(401, {"error": "Sign in with your Enya account (Presets, top right) to use Tone Lab."})
            return
        stamp = sessions.reserve_ai(sess)
        if stamp is None:
            q = sessions.quota(sess)
            self._json(429, {"error": f"Our AI: {q['limit']} tones per hour used up, the next one is free in "
                                      f"{_limit_text(q['resetIn'])}. Enya AI keeps answering.", "limited": True, "ai": q})
            return
        try:
            body = self._body(100_000)
            prompt = str(body.get("prompt", "")).strip()[:1000]
            if not prompt:
                raise ValueError("Empty prompt.")
            mode = str(body.get("mode") or "")[:40]
            current = body.get("current") if isinstance(body.get("current"), dict) else {}
            res = generate_tones(prompt, current, mode)
            res["ai"] = sessions.quota(sess)
            self._json(200, res)
        except Exception as err:  # noqa: BLE001
            sessions.refund_ai(sess, stamp)
            print(f"Our AI failed: {err}", file=sys.stderr)
            self._json(502, {"error": AI_UNAVAILABLE})

    # ---------- Routing ----------

    def do_GET(self) -> None:
        if self.path.startswith("/api/"):
            if not self._same_origin():
                self.send_error(403)
                return
            if self.path.startswith("/api/enya/"):
                self._enya_get()
            else:
                self.send_error(404)
            return
        if self._blocked():
            self.send_error(404)
            return
        super().do_GET()

    def do_HEAD(self) -> None:
        if self._blocked() or self.path.startswith("/api/"):
            self.send_error(404)
            return
        super().do_HEAD()

    def do_POST(self) -> None:
        if not self.path.startswith("/api/"):
            self.send_error(404)
            return
        if not self._same_origin():
            self.send_error(403)
            return
        if self.path.startswith("/api/enya/"):
            self._enya_post()
        elif self.path == "/api/tone":
            self._tone()
        else:
            self.send_error(404)

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-cache")  # always revalidate: edits are never served stale
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("Permissions-Policy", "bluetooth=(self), microphone=(self), camera=(), geolocation=()")
        path = self.path.split("?", 1)[0]
        if path in ("/", "/index.html"):
            self.send_header("Content-Security-Policy", CSP)
        super().end_headers()

    def version_string(self) -> str:
        return "EnyaHack"  # do not advertise the Python version

    def log_message(self, fmt: str, *args) -> None:
        # API calls only, and without the client address (no personal data in the logs).
        line = str(args[0] if args else "")
        if "/api/" in line and "/api/enya/img" not in line:
            sys.stderr.write(f"{self.log_date_time_string()} {fmt % args}\n")


def main() -> None:
    handler = partial(Handler, directory=str(ROOT))
    server = ThreadingHTTPServer((HOST, PORT), handler)
    server.daemon_threads = True
    where = PUBLIC_ORIGIN or f"http://localhost:{PORT}"
    print(f"EnyaHack on {where} (listening on {HOST}:{PORT}, AI key {'found' if load_api_key() else 'MISSING'})")
    server.serve_forever()


if __name__ == "__main__":
    main()
