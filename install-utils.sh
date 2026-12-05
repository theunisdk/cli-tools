#!/bin/bash
# Install the utilities to /usr/local/bin (or $PREFIX).
#
#   sudo bash install-utils.sh                         # everything, to /usr/local/bin
#   sudo bash install-utils.sh play                    # only the named tools
#   PREFIX=~/.local/bin bash install-utils.sh play     # no sudo: install into a dir on your PATH
#
# The `play` CLI (play/) is a Node project: it is built with pnpm and installed as one bundled file.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PREFIX="${PREFIX:-/usr/local/bin}"
WANTED=("$@")

wanted() {
    [ ${#WANTED[@]} -eq 0 ] && return 0
    local name
    for name in "${WANTED[@]}"; do
        [ "$name" = "$1" ] && return 0
    done
    return 1
}

mkdir -p "$PREFIX"
echo "Installing utilities from $SCRIPT_DIR to $PREFIX..."
echo ""

count=0

# Shell utilities: every top-level file except this script and docs/config.
for file in "$SCRIPT_DIR"/*; do
    [ -d "$file" ] && continue
    filename=$(basename "$file")
    [ "$filename" = "install-utils.sh" ] && continue
    if [[ "$filename" == *.md ]] || [[ "$filename" == *.txt ]] || [[ "$filename" == *.json ]]; then
        continue
    fi
    wanted "$filename" || continue

    chmod +x "$file"
    echo "Installing: $filename"
    cp "$file" "$PREFIX/"
    count=$((count + 1))
done

# play: build as the invoking user (not root, so node_modules stays theirs), then install the bundle.
# On a plain `install-utils.sh` a missing toolchain skips play with a warning; `install-utils.sh play` fails.
install_play() {
    local as_user=()
    if [ "$(id -u)" -eq 0 ]; then
        if [ -z "${SUDO_USER:-}" ] || [ "$SUDO_USER" = root ]; then
            echo "play: refusing to build as root; run via sudo from your user, or use PREFIX=~/.local/bin without sudo" >&2
            return 1
        fi
        as_user=(sudo -u "$SUDO_USER" -H)
    fi
    local build='command -v node >/dev/null && command -v pnpm >/dev/null || { echo "play: needs node and pnpm on PATH" >&2; exit 3; }
cd "$1" && pnpm install --frozen-lockfile && pnpm build'
    echo "Building: play"
    "${as_user[@]}" bash -lc "$build" _ "$SCRIPT_DIR/play" || return 1
    echo "Installing: play"
    install -m 755 "$SCRIPT_DIR/play/dist/play.cjs" "$PREFIX/play"
}

if [ -d "$SCRIPT_DIR/play" ] && wanted play; then
    if install_play; then
        count=$((count + 1))
    elif [ ${#WANTED[@]} -eq 0 ]; then
        echo "warning: play was not installed (see above); the other tools were" >&2
    fi
fi

if [ ${#WANTED[@]} -gt 0 ] && [ "$count" -ne ${#WANTED[@]} ]; then
    echo "error: asked for ${#WANTED[@]} tool(s) (${WANTED[*]}) but installed $count" >&2
    exit 1
fi

echo ""
echo "Installation complete! Installed $count utility script(s) to $PREFIX."
echo "You can now run these commands from anywhere."
