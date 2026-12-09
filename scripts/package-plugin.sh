#!/usr/bin/env bash
# Builds the ChatGPT plugin package: dist/homescafe-plugin.zip (plugin.json, mcp.json, assets, skills).
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p dist
rm -f dist/homescafe-plugin.zip
(cd plugin && zip -qr -X ../dist/homescafe-plugin.zip plugin.json mcp.json assets skills)
unzip -l dist/homescafe-plugin.zip
