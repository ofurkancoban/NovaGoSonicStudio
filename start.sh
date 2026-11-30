#!/bin/sh
# Start the EnyaHack server (UI + AI proxy) and open it in Chrome.
cd "$(dirname "$0")"
PORT="${ENYAHACK_PORT:-8765}"
(sleep 1; open -a "Google Chrome" "http://localhost:$PORT/") &
exec python3 server.py
