#!/bin/sh
# Install (or reinstall) the classify bridge as a macOS launch agent: starts at login, restarts if it dies.
# It runs in your GUI session, so `agy` / `claude` uses its normal Keychain login (PLAN.md -> Headless CLIs).
#   scripts/install_bridge_agent.sh            install and start
#   scripts/install_bridge_agent.sh uninstall  stop and remove
set -e
REPO="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="com.$(id -un).job-reply-bridge"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/job-reply-bridge.log"
# A named link to python3, so Login Items and Activity Monitor show "python3 - Job Reply Bridge".
BIN_DIR="$HOME/Library/Application Support/job-reply-tracker/bin"
PY="$BIN_DIR/python3 - Job Reply Bridge"
DOMAIN="gui/$(id -u)"

launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
if [ "$1" = "uninstall" ]; then
  rm -f "$PLIST" "$PY"
  echo "removed $LABEL"
  exit 0
fi

mkdir -p "$BIN_DIR" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
ln -sf "$(command -v python3)" "$PY"

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Comment</key>
	<string>Job Reply Tracker classify bridge: n8n (Docker) -> claude -p / agy -p on 127.0.0.1:8765 ($REPO/scripts/classify_bridge.py)</string>
	<key>Label</key>
	<string>$LABEL</string>
	<key>ProgramArguments</key>
	<array>
		<string>$PY</string>
		<string>$REPO/scripts/classify_bridge.py</string>
		<string>serve</string>
	</array>
	<key>WorkingDirectory</key>
	<string>$REPO</string>
	<key>EnvironmentVariables</key>
	<dict>
		<key>HOME</key>
		<string>$HOME</string>
		<key>PATH</key>
		<string>$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
	</dict>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<true/>
	<key>ProcessType</key>
	<string>Background</string>
	<key>ThrottleInterval</key>
	<integer>30</integer>
	<key>StandardOutPath</key>
	<string>$LOG</string>
	<key>StandardErrorPath</key>
	<string>$LOG</string>
</dict>
</plist>
EOF
plutil -lint "$PLIST" >/dev/null
launchctl bootstrap "$DOMAIN" "$PLIST"
echo "installed $LABEL (log: $LOG)"
