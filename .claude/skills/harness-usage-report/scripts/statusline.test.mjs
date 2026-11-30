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
  const r = spawnSync(process.execPath, [script], { input, env: envFor(state), encoding: 'utf8' });
  assert.equal(r.status, 0);
}
const withState = (fn) => {
  const state = mkdtempSync(join(tmpdir(), 'statusline-'));
  try { fn(state, join(state, 'cost-history.jsonl')); } finally { rmSync(state, { recursive: true, force: true }); }
};

// HOME/USERPROFILE are overridable so every run keeps ~/.agents inside a temp dir.
const envFor = (home) => ({
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  USAGE_REPORT_STATE: home,
});

// checkoutRoot holds skill-scopes.json (the Home layout); installRoot has no
// manifest ancestor, so its copy resolves the machine-wide fallback.
const withTwo = (fn) => {
  const checkoutRoot = mkdtempSync(join(tmpdir(), 'statusline-checkout-'));
  const installRoot = mkdtempSync(join(tmpdir(), 'statusline-install-'));
  try { fn(checkoutRoot, installRoot); } finally {
    rmSync(checkoutRoot, { recursive: true, force: true });
    rmSync(installRoot, { recursive: true, force: true });
  }
};

// Writes a copy of statusline.mjs at <root>/<segments...>/statusline.mjs and
// returns its path.
const installCopy = (root, ...segments) => {
  const dir = join(root, ...segments);
  mkdirSync(dir, { recursive: true });
  const dest = join(dir, 'statusline.mjs');
  copyFileSync(script, dest);
  return dest;
};

test('the checkout copy refreshes a stale reading while an installed copy guards idle sessions', () => withTwo((checkoutRoot, installRoot) => {
  const homeScript = installCopy(checkoutRoot, 'registry', 'skills', 'harness-usage-report', 'scripts');
  const installedScript = installCopy(installRoot, '.claude', 'skills', 'harness-usage-report', 'scripts');
  writeFileSync(join(checkoutRoot, 'skill-scopes.json'), '{}');

  const usageDir = join(checkoutRoot, '.agents', '.usage');
  mkdirSync(usageDir, { recursive: true });
  const reading = join(usageDir, 'claude.json');
  const previous = { session_id: 'other-session', sampled_at: '2000-01-01T00:00:00.000Z' };
  writeFileSync(reading, JSON.stringify(previous));
  const input = JSON.stringify({ session_id: sid, rate_limits: { five_hour: { used_percentage: 12 } } });
  const costState = join(checkoutRoot, 'cost-state');
  mkdirSync(costState);
  writeFileSync(join(costState, `${sid}.json`), input);
  const env = envFor(checkoutRoot);

  const installed = spawnSync(process.execPath, [installedScript], { input, env, encoding: 'utf8' });
  assert.equal(installed.status, 0, installed.stderr);
  assert.deepEqual(JSON.parse(readFileSync(reading, 'utf8')), previous);

  const home = spawnSync(process.execPath, [homeScript], { input, env, encoding: 'utf8' });
  assert.equal(home.status, 0, home.stderr);
  const refreshed = JSON.parse(readFileSync(reading, 'utf8'));
  assert.equal(refreshed.session_id, sid);
  assert.equal(refreshed.five_hour.used_pct, 12);
  assert.ok(Date.parse(refreshed.sampled_at) > Date.parse(previous.sampled_at));
}));

test('a render inside the five-second throttle leaves the reading untouched', () => withTwo((checkoutRoot, installRoot) => {
  const installedScript = installCopy(installRoot, '.claude', 'skills', 'harness-usage-report', 'scripts');
  const usageDir = join(checkoutRoot, '.agents', '.usage');
  mkdirSync(usageDir, { recursive: true });
  const reading = join(usageDir, 'claude.json');
  const fresh = { session_id: sid, sampled_at: new Date().toISOString(), five_hour: { used_pct: 3, resets_at: null } };
  writeFileSync(reading, JSON.stringify(fresh));
  const input = JSON.stringify({ session_id: sid, rate_limits: { five_hour: { used_percentage: 12 } } });
  const env = envFor(checkoutRoot);

  const throttled = spawnSync(process.execPath, [installedScript], { input, env, encoding: 'utf8' });
  assert.equal(throttled.status, 0, throttled.stderr);
  assert.deepEqual(JSON.parse(readFileSync(reading, 'utf8')), fresh);

  // The same render once the throttle window has passed must refresh it.
  writeFileSync(reading, JSON.stringify({ ...fresh, sampled_at: '2000-01-01T00:00:00.000Z' }));
  const after = spawnSync(process.execPath, [installedScript], { input, env, encoding: 'utf8' });
  assert.equal(after.status, 0, after.stderr);
  assert.equal(JSON.parse(readFileSync(reading, 'utf8')).five_hour.used_pct, 12);
}));

test('a reading whose reset window has passed is refreshed despite equal percentages', () => withTwo((checkoutRoot, installRoot) => {
  const installedScript = installCopy(installRoot, '.claude', 'skills', 'harness-usage-report', 'scripts');
  const usageDir = join(checkoutRoot, '.agents', '.usage');
  mkdirSync(usageDir, { recursive: true });
  const reading = join(usageDir, 'claude.json');
  const expired = {
    session_id: 'other-session',
    sampled_at: '2000-01-01T00:00:00.000Z',
    five_hour: { used_pct: 12, resets_at: '2000-01-01T00:00:00.000Z' },
  };
  writeFileSync(reading, JSON.stringify(expired));
  const input = JSON.stringify({ session_id: sid, rate_limits: { five_hour: { used_percentage: 12 } } });
  const costState = join(checkoutRoot, 'cost-state');
  mkdirSync(costState);
  // The session's own previous payload: identical percentages and resets_at.
  writeFileSync(join(costState, `${sid}.json`), input);

  const r = spawnSync(process.execPath, [installedScript], { input, env: envFor(checkoutRoot), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const refreshed = JSON.parse(readFileSync(reading, 'utf8'));
  assert.equal(refreshed.session_id, sid);
  assert.ok(Date.parse(refreshed.sampled_at) > Date.parse(expired.sampled_at));
}));

test('only added_dirs inside the skill-scopes root are displayed', () => withTwo((checkoutRoot) => {
  const homeScript = installCopy(checkoutRoot, 'registry', 'skills', 'harness-usage-report', 'scripts');
  writeFileSync(join(checkoutRoot, 'skill-scopes.json'), '{}');
  const root = join(checkoutRoot, 'skill-scopes');
  const added = [join(root, 'common'), `${root}-evil`, `${root}/../escape`, 'skill-scopes/common'];
  const input = JSON.stringify({ session_id: sid, cwd: checkoutRoot, workspace: { added_dirs: added } });

  const r = spawnSync(process.execPath, [homeScript], { input, env: envFor(checkoutRoot), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const line2 = r.stdout.trim().split('\n')[1];
  assert.equal(line2.split(' | ').at(-1), 'common');
  assert.ok(!line2.includes('evil') && !line2.includes('escape'), line2);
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

test('a depth-1 installed copy resolves the machine-wide skill-scopes root', () => withTwo((checkoutRoot, installRoot) => {
  // Exactly where `install --with-statusline` puts it: <home>/.claude/statusline.mjs.
  const installed = join(installRoot, 'statusline.mjs');
  copyFileSync(script, installed);
  const scope = join(installRoot, '.agents', 'skill-scopes', 'common');
  mkdirSync(scope, { recursive: true });
  const input = JSON.stringify({ session_id: sid, cwd: checkoutRoot, workspace: { added_dirs: [scope] } });

  const r = spawnSync(process.execPath, [installed], { input, env: envFor(installRoot), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim().split('\n')[1].split(' | ').at(-1), 'common');
}));
