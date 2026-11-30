#!/bin/sh
# Update the app on the VPS: pull the latest commit and restart the service.
# Run on the server as root: sh /opt/enyahack/app/deploy/update.sh
set -eu
cd /opt/enyahack/app
git pull --ff-only
chown -R root:enyahack /opt/enyahack/app
chmod -R g+rX,o-rwx /opt/enyahack/app
chown enyahack:enyahack .env
chmod 600 .env
systemctl restart enyahack
sleep 1
systemctl is-active enyahack
