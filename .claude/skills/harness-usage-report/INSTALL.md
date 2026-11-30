# Installing harness-usage-report (cross-machine)

Interactive HTML Claude Code usage report (cost, tokens, efficiency, usage patterns) from `~/.agents/.harness-usage-report/state/stats.csv` + session transcripts. Node stdlib only, all data local.

## Prerequisites

- **Claude Code** (provides `~/.claude/projects/*/*.jsonl` transcripts + statusline JSON payload).
- **Node ≥ 18** on PATH (ships with Claude Code, guaranteed; global `fetch` in `fetch-fonts.mjs` needs 18+).
- A local copy of this skill. The scripts resolve paths relative to their location.

State root defaults to `~/.agents/.harness-usage-report/state`. Set `USAGE_REPORT_STATE` to relocate it — both `statusline.mjs` (capture) and `stats.mjs` (record/report/estimate) honor it, so they must see the same value or capture and reads split. The one exception is the account-wide usage reading (`~/.agents/.usage/claude.json`, described under Capture contract), which always lives under `$HOME`.

## Install

```
node <SKILL_DIR>/scripts/stats.mjs install
```

Idempotently writes the `SessionEnd` hook into `~/.claude/settings.json` (`node "<abs>/stats.mjs" record` — refuses to overwrite a record-hook pointing at a *different* stats.mjs unless `--force`) and creates `~/.agents/.harness-usage-report/state/cost-state/` + `~/.agents/.harness-usage-report/reports/`.

Flags:
- `--dry-run` — print planned changes, write nothing.
- `--force` — replace a foreign SessionEnd record-hook.
- `--with-statusline` — also install the reference statusline (`scripts/statusline.mjs`) into `~/.claude/` and wire `statusLine` to `node "<path>"`. Skipped if you already have a `statusLine` command (add the contract write to your own statusline instead — see below).

## Capture contract (statusline)

Live cost/duration/lines/rate-limit/context capture needs your statusline to write the raw statusline JSON (the stdin it receives) to `~/.agents/.harness-usage-report/state/cost-state/<session_id>.json` on each render — last write per session wins. Reference statusline at `<SKILL_DIR>/scripts/statusline.mjs`; `install --with-statusline` wires it. **Optional**: without it the report renders from transcripts only (cost/duration/lines/rate-limits blank, populated once a statusline is wired).

The reference statusline also appends a deduped per-render row `{ts, session_id, cost_usd, tokens, five_hour_pct, five_hour_resets_at}` to `~/.agents/.harness-usage-report/state/cost-history.jsonl` (skipped when cost and 5h % match the session's previous payload). Retention cap: rotates to `cost-history.jsonl.1` above 2 MB, at most two files (~4 MB). Field details: SKILL.md "Capture contract (statusline)". A custom statusline may omit it; only per-session Usage history attribution then falls back to transcript re-pricing.

Second, unrelated output: the shipped statusline also writes the account-wide 5h/7d reading to `~/.agents/.usage/claude.json` — `{provider, five_hour, seven_day, sampled_at, session_id, source}`, where each window is `{used_pct, resets_at}` (`resets_at` ISO 8601 or null). It is deliberately **not** relocated by `USAGE_REPORT_STATE`: it is a machine-wide handoff channel for running agents, not report state. At most one refresh per five seconds, and a stored reading whose `resets_at` has passed is always replaced. Consumers live outside this skill (Home's `lib/route-meter.mjs` and `hooks/runtime/lib/usage-budget.mjs`, which read `sampled_at`/`resets_at` to judge freshness). A custom statusline may omit it; those meters then see no Claude reading.

Legacy lock migration: the current statusline protects an ownerless `.lock` directory because an older writer may still be using it, regardless of its age. To remove one, first establish an offline boundary: stop all sessions/invocations that could still run the old statusline, verify future invocations use the updated script, and confirm no old writer remains active. Resolve the configured `USAGE_REPORT_STATE` (or the default state root) and check that the exact `cost-history.jsonl.lock` path is inside it. Immediately before removal, recheck that the lock still exists and has no `owner` file; if it has an owner, is unreadable, or its state is uncertain, leave it in place. Remove only that exact ownerless lock directory after rechecking the offline boundary. Never use age alone as evidence that a writer stopped.

## Generate a report

```
node <SKILL_DIR>/scripts/stats.mjs report
```

`report` refreshes stats.csv from all transcripts + any lingering cost-state snapshots (excluding the active session) before rendering — no manual backfill needed. Use `backfill` only as a manual escape hatch (e.g. after migration; run while no session is active).

Report opens in your OS default browser (`USAGE_REPORT_BROWSER=firefox|chrome|...` to override). Path: `~/.agents/.harness-usage-report/reports/report-<timestamp>.html`.

## Uninstall

- Remove the `SessionEnd` hook from `~/.claude/settings.json` (command ends with `stats.mjs" record`).
- Optionally delete `~/.agents/.harness-usage-report/state/` and `~/.agents/.harness-usage-report/reports/`.
- If you installed the reference statusline, restore your prior `statusLine` setting.

## harness-usage-report-suggestions (companion)

The report's roadmap comes from the sibling `harness-usage-report-suggestions` skill, resolved next to this one (no hardcoded path). No hooks of its own — install harness-usage-report and the roadmap works automatically; section omitted gracefully if harness-usage-report-suggestions is absent.
