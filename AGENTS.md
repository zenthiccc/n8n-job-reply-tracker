# Job Reply Tracker

n8n workflow (self-hosted in Docker): Gmail replies to job applications → host-side classify bridge (headless `agy -p` by default, or `claude -p`) → Google Sheet row + ntfy phone push.

- **Start every session with [PLAN.md](./PLAN.md).** It holds the verified n8n facts, the gotchas, the data model and the milestones. Work the next unfinished milestone and finish on its "Done when" check.
- When a fact in PLAN.md turns out wrong (or an **(unchecked)** one gets checked), fix it there in the same change.
- **Run:** `docker compose up -d` (needs Docker Desktop open), editor at http://localhost:5678. The classify bridge runs natively on the Mac as a launch agent (`scripts/install_bridge_agent.sh`; log `~/Library/Logs/job-reply-bridge.log`), not in Docker; `AI_CLI` in `.env` picks `agy` (default) or `claude`.
- **The workflow JSON in `workflows/` is the source of truth.** After editing in the n8n editor, run `scripts/export.sh` and commit the diff. To restore: `docker exec -u node -it n8n n8n import:workflow --separate --input=/home/node/workflows/`.
- **Privacy:** never commit `.env`, credentials exports, pinned or execution data, or real emails. Test data lives in `samples/` and is synthetic. Grep exports for real addresses before committing (PLAN.md gotcha 6).
- The workflow only reads Gmail. Never add a node that sends, deletes or modifies mail.
- Test changes against `samples/` (classification accuracy, PLAN.md milestone 2) before relying on live mail. After changing a Code node, run `node scripts/test_workflows.mjs` (matching, fallback and digest, read straight from the workflow JSON); after changing the bridge, `python3 scripts/test_bridge.py`.
