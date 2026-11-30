#!/usr/bin/env python3
"""Download the NOVA Go Sonic factory preset library from the Enya cloud.

Run this yourself in your own terminal:

    python3 tools/fetch_presets.py

It asks for your Enya account email and password (the password is not echoed),
logs in the same way the Enya Music app does, and saves the preset catalog,
every preset's effect values and the thumbnails into ./presets/.

The login token lives only in memory for this run. It is never printed,
logged or written to disk.
"""

import base64
import getpass
import json
import os
import random
import re
import string
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import envconf  # noqa: E402  (service details live in .env)

API = envconf.need("ENYA_API_BASE").rstrip("/")
CDN = envconf.need("ENYA_CDN_BASE").rstrip("/")
DEVICE_TYPE = "7"  # NOVA Go Sonic
APP_VERSION = envconf.get("ENYA_APP_VERSION", "4.4.0")
RSA_PUBLIC_KEY = envconf.need("ENYA_RSA_PUBLIC_KEY")
IMG_HOST_SUFFIX = envconf.need("ENYA_IMG_HOST_SUFFIX").lower()

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "presets")


def rsa_encrypt(text):
    """RSA/ECB/PKCS1Padding via openssl, secret passed on stdin only."""
    pem = "-----BEGIN PUBLIC KEY-----\n"
    pem += "\n".join(RSA_PUBLIC_KEY[i:i + 64] for i in range(0, len(RSA_PUBLIC_KEY), 64))
    pem += "\n-----END PUBLIC KEY-----\n"
    with tempfile.NamedTemporaryFile("w", suffix=".pem", delete=False) as f:
        f.write(pem)
        key_path = f.name
    try:
        res = subprocess.run(
            ["openssl", "pkeyutl", "-encrypt", "-pubin", "-inkey", key_path,
             "-pkeyopt", "rsa_padding_mode:pkcs1"],
            input=text.encode(), capture_output=True, check=True,
        )
    finally:
        os.unlink(key_path)
    return base64.b64encode(res.stdout).decode()


class Client:
    def __init__(self):
        self.token = ""
        self.user_id = ""
        self.device_id = "".join(random.choices("0123456789abcdef", k=16))

    def headers(self):
        return {
            "Content-Type": "application/json;charset=UTF-8",
            "User-Agent": "okhttp/4.12.0",
            "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
            "phoneModel": "Pixel 7",
            "phoneSystemVersion": "14",
            "commonInstrumentCategory": "0",
            "Authorization": self.token,
            "user_id": self.user_id,
            "version": APP_VERSION,
            "systemType": "1",
            "randomKey": "".join(random.choices(string.ascii_letters + string.digits, k=32)),
            "deviceId": self.device_id,
            "channel": "googleplay",
            "networkType": "WIFI",
            "systemLanguage": "en",
            "Accept-Language": "en",
            "deviceType": DEVICE_TYPE,
        }

    def call(self, method, path, params=None, body=None):
        url = API + path
        if params:
            url += "?" + urllib.parse.urlencode(params)
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(url, data=data, method=method, headers=self.headers())
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                payload = json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            raise SystemExit(f"HTTP {e.code} on {path}")
        code = str(payload.get("code"))
        if code not in ("0", "200", "2000"):
            raise RuntimeError(f"{path}: code {code} ({payload.get('msg')})")
        return payload.get("data")

    def login(self, email, password):
        data = self.call("POST", "/api/user/email/login",
                         body={"email": email, "password": rsa_encrypt(password)})
        if not data or not data.get("token"):
            raise SystemExit("Login failed: no token in the response.")
        self.token = data["token"]
        self.user_id = str(data.get("userId") or data.get("id") or "")


def safe_name(s):
    return re.sub(r"[^A-Za-z0-9_.-]+", "_", s)[:80] or "x"


def download_image(path, dest_dir):
    if not path:
        return None
    url = path if path.startswith("http") else CDN + "/" + path.lstrip("/")
    host = urllib.parse.urlparse(url).hostname or ""
    if not (IMG_HOST_SUFFIX and host.endswith(IMG_HOST_SUFFIX) and re.fullmatch(r"[a-z0-9.-]+", host)):
        print(f"  skip image on unexpected host: {host}")
        return None
    ext = os.path.splitext(urllib.parse.urlparse(url).path)[1].lower()
    if ext not in (".png", ".jpg", ".jpeg", ".webp", ".gif"):
        ext = ".png"
    name = safe_name(os.path.splitext(os.path.basename(urllib.parse.urlparse(url).path))[0]) + ext
    dest = os.path.join(dest_dir, name)
    if not os.path.exists(dest):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "okhttp/4.12.0"}), timeout=30) as r:
                blob = r.read()
            with open(dest, "wb") as f:
                f.write(blob)
        except Exception as e:  # keep going without the thumbnail
            print(f"  image failed: {e}")
            return None
    return "img/" + name


def main():
    print("Enya account login (used only for this run, nothing is stored).")
    email = input("Email: ").strip()
    password = getpass.getpass("Password: ")
    guitar_id = input("Guitar deviceId (optional, press Enter to skip): ").strip()

    c = Client()
    try:
        c.login(email, password)
    except RuntimeError as e:
        raise SystemExit(f"Login failed: {e}")
    finally:
        password = None
    print("Logged in.")

    os.makedirs(os.path.join(OUT, "img"), exist_ok=True)
    os.makedirs(os.path.join(OUT, "tones"), exist_ok=True)

    library = []
    seen = set()
    raw = {}

    def add(t, group, tone_type):
        tid = str(t.get("id", ""))
        key = (group, tid)
        if not tid or key in seen:
            return
        seen.add(key)
        entry = {
            "id": tid,
            "group": group,
            "name": t.get("engName") or t.get("name") or "",
            "nameLocal": t.get("name") or "",
            "author": t.get("author") or "",
            "typeName": t.get("typeName") or "",
            "toneType": str(t.get("toneType") or tone_type or ""),
            "sort": t.get("sort"),
            "thumb": download_image(t.get("imgPath"), os.path.join(OUT, "img")),
        }
        detail_path = os.path.join(OUT, "tones", safe_name(tid) + ".json")
        if os.path.exists(detail_path):
            entry["detail"] = "tones/" + safe_name(tid) + ".json"
        else:
            try:
                detail = c.call("GET", "/api/hardware/hardwareTone/novaGoSonic/detail",
                                params={"id": tid, "specification": 0})
                with open(detail_path, "w") as f:
                    json.dump(detail, f, ensure_ascii=False, indent=2)
                entry["detail"] = "tones/" + safe_name(tid) + ".json"
            except RuntimeError as e:
                print(f"  detail failed for {entry['name']}: {e}")
            time.sleep(0.15)
        library.append(entry)
        print(f"  [{group}] bank {entry['toneType']}  {entry['name']}" + (f"  by {entry['author']}" if entry["author"] else ""))

    def try_call(label, *a, **kw):
        try:
            data = c.call(*a, **kw)
            raw[label] = data
            return data
        except RuntimeError as e:
            print(f"{label}: skipped ({e})")
            return None

    # 1. Official factory presets, per bank.
    print("Official presets")
    for mode in (None, 0, 1):
        params = {"deviceType": DEVICE_TYPE, "deviceId": guitar_id, "specification": 0}
        if mode is not None:
            params["mode"] = mode
        for cat in try_call(f"official_mode{mode}", "GET", "/api/hardware/hardwareTone/list/v2", params=params) or []:
            for t in cat.get("list") or []:
                add(t, "official", cat.get("toneType"))

    # 2. Presets currently assigned to the guitar's banks.
    try_call("assigned", "GET", "/api/hardware/hardwareTone/preset/list",
             params={"deviceId": guitar_id, "deviceType": DEVICE_TYPE, "specification": 0})

    # 3. Your own saved presets.
    print("My presets")
    for tone_type in ("0", "1", "2", "3"):
        page = 1
        while page <= 20:
            data = try_call(f"mine_{tone_type}_{page}", "POST", "/api/hardware/hardwareTone/userCustomToneList",
                            body={"toneType": tone_type, "keyWord": "", "deviceType": DEVICE_TYPE,
                                  "specification": 0, "page": page, "pageSize": 20})
            records = (data or {}).get("records") or []
            for t in records:
                add(t, "mine", tone_type)
            if not records or page >= int((data or {}).get("pages") or 0):
                break
            page += 1

    # 4. Community presets shared by other users.
    print("Community presets")
    max_pages = int(os.environ.get("ENYA_MAX_PAGES", "25"))
    for tone_type in ("0", "1", "2", "3"):
        page = 1
        while page <= max_pages:
            data = try_call(f"community_{tone_type}_{page}", "GET", "/api/hardware/hardwareTone/userUploadTonePage",
                            params={"toneType": tone_type, "keyWord": "", "deviceType": DEVICE_TYPE,
                                    "specification": 0, "page": page, "pageSize": 50})
            records = (data or {}).get("records") or []
            if page == 1 and data:
                print(f"Bank {tone_type}: {data.get('total')} community presets")
            for t in records:
                add(t, "community", tone_type)
            if not records or page >= int((data or {}).get("pages") or 0):
                break
            page += 1

    with open(os.path.join(OUT, "raw.json"), "w") as f:
        json.dump(raw, f, ensure_ascii=False, indent=2)
    with open(os.path.join(OUT, "library.json"), "w") as f:
        json.dump({"fetched": time.strftime("%Y-%m-%d"), "presets": library}, f, ensure_ascii=False, indent=2)
    c.token = ""
    counts = {g: sum(1 for e in library if e["group"] == g) for g in ("official", "mine", "community")}
    print(f"Done: {len(library)} presets saved to {OUT} {counts}")


if __name__ == "__main__":
    main()
