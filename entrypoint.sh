#!/usr/bin/env bash
# Starts the session bus and an unlocked keyring (so the Claude sign-in survives
# restarts), writes the VNC password and the outlook MCP entry, then hands over to
# supervisord (display, window manager, VNC, noVNC, Claude Desktop).
set -euo pipefail

log() { echo "[entrypoint $(date '+%F %T')] $*"; }

: "${KEYRING_PASSWORD:?Set KEYRING_PASSWORD in .env}"
: "${VNC_PASSWORD:?Set VNC_PASSWORD in .env}"

mkdir -p "$XDG_RUNTIME_DIR" && chmod 700 "$XDG_RUNTIME_DIR"
rm -f /tmp/.X1-lock /tmp/.X11-unix/X1 2>/dev/null || true   # stale after a hard stop

# --- D-Bus session bus, shared by every process supervisord starts ---
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
rm -f "$XDG_RUNTIME_DIR/bus"
dbus-daemon --session --address="$DBUS_SESSION_BUS_ADDRESS" --fork --nopidfile
log "session bus up"

# --- gnome-keyring: create (first run) or unlock the 'login' keyring ---
# Stored in ~/.local/share/keyrings (persisted). Claude Desktop keeps its sign-in here.
# Make 'login' the default collection, or the first secret write would pop up a
# "create keyring" password prompt on the virtual display and block.
mkdir -p "$HOME/.local/share/keyrings" && chmod 700 "$HOME/.local/share/keyrings"
[ -s "$HOME/.local/share/keyrings/default" ] || printf 'login' > "$HOME/.local/share/keyrings/default"
eval "$(printf '%s' "$KEYRING_PASSWORD" | gnome-keyring-daemon --unlock --components=secrets)"
eval "$(gnome-keyring-daemon --start --components=secrets)"
export GNOME_KEYRING_CONTROL SSH_AUTH_SOCK 2>/dev/null || true
unset KEYRING_PASSWORD
log "keyring unlocked"

# --- VNC password ---
mkdir -p "$HOME/.vnc"
x11vnc -storepasswd "$VNC_PASSWORD" "$HOME/.vnc/passwd" >/dev/null 2>&1
chmod 600 "$HOME/.vnc/passwd"
unset VNC_PASSWORD

# --- outlook-mcp entry in Claude Desktop's MCP config (other entries are kept) ---
cfg="$HOME/.config/Claude/claude_desktop_config.json"
if [ -n "${OUTLOOK_MCP_TOKEN:-}" ]; then
  mkdir -p "$(dirname "$cfg")"
  [ -s "$cfg" ] || echo '{}' > "$cfg"
  tmp="$(mktemp)"
  jq --arg url "${OUTLOOK_MCP_URL:-http://outlook-mcp:3000/mcp}" \
     --arg token "$OUTLOOK_MCP_TOKEN" \
     '.mcpServers.outlook = {
        command: "mcp-stdio-bridge",
        env: { MCP_URL: $url, MCP_BEARER_TOKEN: $token }
      }' "$cfg" > "$tmp" && mv "$tmp" "$cfg"
  chmod 600 "$cfg"
  log "outlook MCP entry written to $cfg"
fi
unset OUTLOOK_MCP_TOKEN

exec /usr/bin/supervisord -n -c /opt/claude-desktop/supervisord.conf
