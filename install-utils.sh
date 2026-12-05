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
if [ -d "$SCRIPT_DIR/play" ] && wanted play; then
    echo "Building: play"
    build="cd '$SCRIPT_DIR/play' && pnpm install --frozen-lockfile && pnpm build"
    if [ "$(id -u)" -eq 0 ] && [ -n "${SUDO_USER:-}" ]; then
        sudo -u "$SUDO_USER" -H bash -lc "$build"
    else
        bash -c "$build"
    fi
    echo "Installing: play"
    install -m 755 "$SCRIPT_DIR/play/dist/play.cjs" "$PREFIX/play"
    count=$((count + 1))
fi

if [ ${#WANTED[@]} -gt 0 ] && [ "$count" -ne ${#WANTED[@]} ]; then
    echo "error: asked for ${#WANTED[@]} tool(s) (${WANTED[*]}) but installed $count" >&2
    exit 1
fi

echo ""
echo "Installation complete! Installed $count utility script(s) to $PREFIX."
echo "You can now run these commands from anywhere."
