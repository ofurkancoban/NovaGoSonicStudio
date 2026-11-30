# Nova Go Sonic Studio

A 3D studio in the browser for the **Enya NOVA Go Sonic** smart guitar. Connect the guitar over
Bluetooth, see every effect as a real amp or pedal, browse presets, and let an AI design tones,
while your avatar plays along in a decorated studio.

> **Unofficial fan project.** This is not made, endorsed or supported by Enya Music. NOVA Go
> Sonic and Enya are trademarks of their owners. It is a personal project, made just for fun.
> Use it at your own risk.

## Features

- **Bluetooth link** (Web Bluetooth) to any NOVA Go Sonic: read and change every setting live.
- **3D studio** (three.js): amps, pedalboard, guitars, drums, lounge, a record wall and studio
  lights that follow the guitar's mode colour.
- **Avatar guitarist** that picks the guitar up on connect and moves with what you play (Listen).
- **Presets**: the 16 presets on the guitar, Enya community presets, your own and local ones,
  a setlist for the Main Knob, A/B compare.
- **Tone Lab**: describe a sound, get tone suggestions from two AIs side by side:
  - *Our AI*: up to **5 tones per hour** per Enya account.
  - *Enya AI*: no limit from this app; it keeps answering when Our AI's hourly limit is used up.
  - Both need a sign in with an Enya Music account.
- Photo mode, keyboard shortcuts, a guided tour that walks through the studio, settings backup.

## Requirements

- A Chromium based browser with Web Bluetooth: Chrome, Edge or Opera on desktop or Android.
  Safari, Firefox and iOS do not support Web Bluetooth.
- Python 3.10 or newer (standard library only) and `openssl` (used to encrypt the Enya password
  for sign in).
- Node.js only to install three.js (`npm ci`).

## Run on your own computer

```sh
npm ci                  # installs three.js into node_modules/
cp .env.example .env    # then fill in the values (see Configuration)
./start.sh              # starts server.py and opens http://localhost:8765
```

The guitar takes one Bluetooth connection at a time: close the Enya Music app first.

## Configuration (.env)

| Name | What it is |
|---|---|
| `AI_API_KEY`, `AI_API_BASE` | An OpenAI compatible chat API for Our AI. The key stays on the server. |
| `AI_MODELS` | Model list, comma separated. Our AI always uses the DeepSeek entry (else the first). The model name is never shown to users. |
| `AI_HOURLY_LIMIT` | Our AI tones per Enya account per hour (default 5). |
| `AI_DAILY_CAP` | Our AI tones per day for all users together (default 500), a cost safety net. |
| `ENYA_*` | Enya cloud settings for presets, sign in and Enya AI. |
| `PUBLIC_ORIGIN` | Only on a server: the public address, for example `https://studio.example.com`. |
| `TRUST_PROXY` | `1` when running behind Caddy on the same machine. |
| `ENYAHACK_HOST`, `ENYAHACK_PORT` | Where server.py listens (default `127.0.0.1:8765`). |
| `ENYAHACK_DATA` | Folder for sessions and the thumbnail cache (default: the app folder). |

`.env` is never served, is git ignored and must never be committed.

## Deploy on a VPS (public use)

The layout: a web server (**nginx** with certbot, or **Caddy**) handles HTTPS, compression,
security headers and the static files; **server.py** runs as an unprivileged systemd service on
`127.0.0.1:8765` and only answers the page and `/api/*`. HTTPS is required: browsers only allow
Bluetooth and the microphone on secure pages.

The live instance runs at `https://sonicstudio.ofurkan.co` behind nginx, next to other sites.

### 1. Harden the server

```sh
# SSH: keys only, no root login
sudo sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/; s/^#\?PermitRootLogin .*/PermitRootLogin no/' /etc/ssh/sshd_config
sudo systemctl restart ssh

# Firewall: SSH, HTTP and HTTPS only
sudo ufw default deny incoming && sudo ufw allow OpenSSH && sudo ufw allow 80,443/tcp && sudo ufw enable

# Automatic security updates and SSH brute force protection
sudo apt install -y unattended-upgrades fail2ban
sudo dpkg-reconfigure -plow unattended-upgrades
```

### 2. Install the app

```sh
sudo apt install -y python3 openssl nodejs npm caddy
sudo useradd --system --home /opt/enyahack --shell /usr/sbin/nologin enyahack
sudo mkdir -p /opt/enyahack/app
# copy the project into /opt/enyahack/app (git clone or rsync), then:
cd /opt/enyahack/app && sudo npm ci --omit=dev
sudo cp .env.example .env && sudo nano .env      # fill in, set PUBLIC_ORIGIN
sudo chown -R root:enyahack /opt/enyahack/app && sudo chmod -R g+rX,o-rwx /opt/enyahack/app
sudo chown enyahack:enyahack .env && sudo chmod 600 .env
```

The factory preset catalogue (`presets/catalog.raw.json`, written by `tools/fetch_presets.py`) is
git ignored; copy it over by hand if you want presets to show before sign in.

### 3a. Service and nginx (server that already runs nginx)

```sh
sudo cp deploy/enyahack.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now enyahack

sudo cp deploy/sonicstudio-proxy.conf /etc/nginx/snippets/
sudo cp deploy/nginx-sonicstudio.conf /etc/nginx/sites-available/sonicstudio
sudo ln -s /etc/nginx/sites-available/sonicstudio /etc/nginx/sites-enabled/sonicstudio
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d sonicstudio.ofurkan.co --redirect
```

Updates later: `sudo sh /opt/enyahack/app/deploy/update.sh` (git pull and restart).

### 3b. Service and Caddy (fresh server)

```sh
sudo cp deploy/enyahack.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now enyahack

# Edit the domain in deploy/Caddyfile first; its DNS record must point to this server.
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
sudo mkdir -p /var/log/caddy && sudo systemctl reload caddy
```

Check: `systemctl status enyahack`, `journalctl -u enyahack -f`, then open your domain.

### 4. Keep it healthy

- Back up `/var/lib/enyahack` (sessions) and `.env`.
- Watch the AI provider's usage page; lower `AI_DAILY_CAP` if needed.
- Update: `sudo sh /opt/enyahack/app/deploy/update.sh`.

## Security and privacy

- **Per visitor sessions.** Each browser gets its own random session in an `HttpOnly`,
  `SameSite=Lax` cookie (`Secure` on HTTPS). A visitor only ever acts with their own Enya account.
  The server stores only a hash of the session id. Sessions end after 30 days without use or on
  sign out.
- **Passwords** pass through the server once, encrypted for Enya, and are never stored or logged.
- **Our AI**: only for signed in users, 5 requests per hour per account plus a daily cap. Failed
  requests do not count. The model and the provider are never sent to the browser.
- **Requests from other sites** are refused: every API call must come from this site (Host and
  Origin checks, which also stop DNS rebinding).
- **Sign in attempts** are limited to 10 per 15 minutes per client.
- **Static files** use an allow list: the page, its scripts and styles, `assets/` and three.js.
  `.env`, Python sources, `presets/` and dotfiles are never served.
- **Headers**: Content-Security-Policy, HSTS, `X-Frame-Options: DENY`, `nosniff`,
  `Referrer-Policy`, and a `Permissions-Policy` that allows Bluetooth and the microphone only
  for this site.
- **Logs** contain no client addresses, cookies or request bodies.
- The thumbnail proxy only fetches from the Enya image host, only for signed in users, and its
  cache is capped at 200 MB.

If you run this for others, tell them that their Enya password goes through your server, and add
a short privacy note that fits your country's rules (for example KVKK or GDPR).

## Project layout

| Path | What it is |
|---|---|
| `index.html`, `styles.css`, `ui.js` | Page, styles and UI wiring |
| `core.js`, `protocol.js` | Guitar state and the Bluetooth protocol |
| `scene.js`, `studio.js`, `decor.js`, `rope.js` | The 3D studio |
| `avatar.js`, `autorig.js`, `retarget.js`, `dress.js` | The avatar guitarist |
| `audio.js` | Listen: microphone level and onsets |
| `presets.js` | Preset browser |
| `server.py`, `sessions.py`, `enya_cloud.py`, `envconf.py` | Server, sessions, Enya cloud bridge, settings |
| `deploy/` | nginx site, Caddyfile, systemd unit and the update script |
| `tools/`, `scan.py`, `test_protocol.mjs` | Developer tools (`npm test` checks the protocol) |

## Credits

- [three.js](https://threejs.org/) (MIT)
- Photo textures and the studio HDR from [Poly Haven](https://polyhaven.com/) (CC0)
- Studio props generated with [Meshy](https://www.meshy.ai/)
