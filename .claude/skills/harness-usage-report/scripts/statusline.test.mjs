// Statusline cost-history rotation: lock-guarded rotate, and the cap holds when rotation fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, statSync, rmSync, existsSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const script = join(import.meta.dirname, 'statusline.mjs');
const CAP = 2 * 1024 * 1024;
const sid = 'abcdef01-2345';

function run(state) {
  const input = JSON.stringify({ session_id: sid, cost: { total_cost_usd: Math.random() + 1 } });
  const r = spawnSync(process.execPath, [script], { input, env: { ...process.env, USAGE_REPORT_STATE: state }, encoding: 'utf8' });
  assert.equal(r.status, 0);
}
const withState = (fn) => {
  const state = mkdtempSync(join(tmpdir(), 'statusline-'));
  try { fn(state, join(state, 'cost-history.jsonl')); } finally { rmSync(state, { recursive: true, force: true }); }
};

test('the Home copy refreshes stale readings while the standalone copy guards idle sessions', () => withState((state) => {
  const homeScripts = join(state, 'registry', 'skills', 'harness-usage-report', 'scripts');
  const homeScript = join(homeScripts, 'statusline.mjs');
  const standaloneScripts = join(state, 'standalone', '.claude', 'skills', 'harness-usage-report', 'scripts');
  const standaloneScript = join(standaloneScripts, 'statusline.mjs');
  mkdirSync(homeScripts, { recursive: true });
  mkdirSync(standaloneScripts, { recursive: true });
  copyFileSync(script, homeScript);
  copyFileSync(script, standaloneScript);
  writeFileSync(join(state, 'skill-scopes.json'), '{}');

  const usageDir = join(state, '.agents', '.usage');
  mkdirSync(usageDir, { recursive: true });
  const reading = join(usageDir, 'claude.json');
  const previous = { session_id: 'other-session', sampled_at: '2000-01-01T00:00:00.000Z' };
  writeFileSync(reading, JSON.stringify(previous));
  const input = JSON.stringify({ session_id: sid, rate_limits: { five_hour: { used_percentage: 12 } } });
  const costState = join(state, 'cost-state');
  mkdirSync(costState);
  writeFileSync(join(costState, `${sid}.json`), input);
  const env = {
    ...process.env,
    [process.platform === 'win32' ? 'USERPROFILE' : 'HOME']: state,
    USAGE_REPORT_STATE: state,
  };

  const standalone = spawnSync(process.execPath, [standaloneScript], { input, env, encoding: 'utf8' });
  assert.equal(standalone.status, 0, standalone.stderr);
  assert.deepEqual(JSON.parse(readFileSync(reading, 'utf8')), previous);

  const home = spawnSync(process.execPath, [homeScript], { input, env, encoding: 'utf8' });
  assert.equal(home.status, 0, home.stderr);
  const refreshed = JSON.parse(readFileSync(reading, 'utf8'));
  assert.equal(refreshed.session_id, sid);
  assert.equal(refreshed.five_hour.used_pct, 12);
  assert.ok(Date.parse(refreshed.sampled_at) > Date.parse(previous.sampled_at));
}));

test('over-cap history rotates to .1 and releases the lock', () => withState((state, hist) => {
  writeFileSync(hist, Buffer.alloc(CAP + 1, 'x'));
  run(state);
  assert.equal(statSync(hist + '.1').size, CAP + 1);
  assert.ok(statSync(hist).size < 1024);
  assert.ok(!existsSync(hist + '.lock'));
}));

test('a fresh ownerless legacy lock stays protected', () => withState((state, hist) => {
  writeFileSync(hist, Buffer.alloc(CAP + 1, 'x'));
  writeFileSync(hist + '.1', 'older');
  const lock = hist + '.lock';
  mkdirSync(lock);
  run(state);
  assert.equal(statSync(hist + '.1').size, 5);
  assert.ok(existsSync(lock));
}));

test('an old ownerless legacy lock stays protected regardless of age', () => withState((state, hist) => {
  writeFileSync(hist, Buffer.alloc(CAP + 1, 'x'));
  writeFileSync(hist + '.1', 'older');
  const lock = hist + '.lock';
  mkdirSync(lock);
  const old = new Date(Date.now() - 60_000);
  utimesSync(lock, old, old);
  run(state);
  assert.equal(statSync(hist + '.1').size, 5);
  assert.ok(existsSync(lock));
}));

test('a stale lock is recovered and preserves the changed row beyond the rotation cap', () => withState((state, hist) => {
  writeFileSync(hist, Buffer.alloc(CAP + 1, 'x'));
  mkdirSync(hist + '.lock');
  writeFileSync(join(hist + '.lock', 'owner'), '2147483647');
  run(state);
  assert.equal(statSync(hist + '.1').size, CAP + 1);
  assert.ok(statSync(hist).size > 0);
  assert.ok(!existsSync(hist + '.lock'));
}));

test('a live lock owner is never reclaimed', () => withState((state, hist) => {
  writeFileSync(hist, Buffer.alloc(CAP + 1, 'x'));
  writeFileSync(hist + '.1', 'older');
  mkdirSync(hist + '.lock');
  writeFileSync(join(hist + '.lock', 'owner'), String(process.pid));
  run(state);
  assert.equal(statSync(hist + '.1').size, 5);
  assert.ok(existsSync(join(hist + '.lock', 'owner')));
}));

test('repeated rotation failure stops appending past 2x cap', () => withState((state, hist) => {
  writeFileSync(hist, Buffer.alloc(2 * CAP + 1, 'x'));
  mkdirSync(hist + '.1'); // rename over a directory fails
  run(state);
  assert.equal(statSync(hist).size, 2 * CAP + 1);
}));

test('history at the 2x retention boundary does not append', () => withState((state, hist) => {
  writeFileSync(hist, Buffer.alloc(2 * CAP, 'x'));
  mkdirSync(hist + '.1');
  run(state);
  assert.equal(statSync(hist).size, 2 * CAP);
}));

test('a near-cap history reserves room for the encoded row when rotation fails', () => withState((state, hist) => {
  writeFileSync(hist, Buffer.alloc(2 * CAP - 1, 'x'));
  mkdirSync(hist + '.1');
  run(state);
  assert.equal(statSync(hist).size, 2 * CAP - 1);
}));
