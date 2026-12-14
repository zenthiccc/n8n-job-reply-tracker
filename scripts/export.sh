#!/bin/sh
# Export every workflow to workflows/ (pretty, one file each), strip owner details and volatile
# fields, then check for leaked email addresses (PLAN.md gotcha 6).
set -e
cd "$(dirname "$0")/.."
docker exec -u node n8n n8n export:workflow --backup --output=/home/node/workflows/ 2>&1 | grep -v "license SDK" || true

# --backup adds "shared" (the owner's personal project, named "<name> <email>") and per-save
# timestamps/version ids. Keep only what import needs and what a reviewer should see.
python3 - <<'EOF'
import json, pathlib, sys
DROP = {"shared", "createdAt", "updatedAt", "versionId", "activeVersionId", "versionCounter",
        "triggerCount", "staticData", "versionMetadata"}
bad = False
for path in sorted(pathlib.Path("workflows").glob("*.json")):
    wf = json.loads(path.read_text())
    if wf.get("pinData"):
        print(f"STOP: {path} has pinned data. Unpin it in the editor and re-export.", file=sys.stderr)
        bad = True
    wf = {k: v for k, v in wf.items() if k not in DROP}
    wf["active"] = False
    path.write_text(json.dumps(wf, indent=2, ensure_ascii=False) + "\n")
sys.exit(1 if bad else 0)
EOF

if grep -rEn '@(gmail|yahoo|icloud|outlook|hotmail)\.com' workflows/; then
  echo "STOP: real-looking email addresses in the export (PLAN.md gotcha 6). Unpin data and re-export." >&2
  exit 1
fi
echo "exported to workflows/"
