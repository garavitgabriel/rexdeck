#!/bin/sh
# Builds webpane/build/rexdeck-webpane from the one Swift file beside this script.
cd "$(dirname "$0")" || exit 1
if [ "$(uname -s)" != Darwin ]; then echo "webpane: this helper is for macOS only (this is $(uname -s))" >&2; exit 1; fi
# macOS has a /usr/bin/swiftc that only says where to get the real one, so ask for that.
if ! command -v swiftc >/dev/null 2>&1 || ! swiftc --version >/dev/null 2>&1; then
  echo "webpane: swiftc not found. Install Apple's command line tools: xcode-select --install" >&2; exit 1
fi
mkdir -p build && swiftc -O -target "$(uname -m)-apple-macos14.0" -o build/rexdeck-webpane RexdeckWebPane.swift && echo "built webpane/build/rexdeck-webpane"
