import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('Windows bootstrap invokes the pnpm command shim for install and start', {
  skip: process.platform !== 'win32',
}, () => {
  const cwd = mkdtempSync(join(tmpdir(), 'singularity-bootstrap-'))
  try {
    writeFileSync(join(cwd, 'pnpm.cmd'), '@echo off\r\necho %1>>pnpm-calls.txt\r\nexit /b 0\r\n')
    const bootstrap = fileURLToPath(new URL('./bootstrap.mjs', import.meta.url))
    const result = spawnSync(process.execPath, [bootstrap], {
      cwd, encoding: 'utf8', timeout: 15_000,
      env: { ...process.env, PATH: cwd + delimiter + (process.env.PATH || '') },
    })

    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.deepEqual(readFileSync(join(cwd, 'pnpm-calls.txt'), 'utf8').trim().split(/\r?\n/), ['install', 'start'])
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

function runBootstrapWithUsageStub(settings, { createStats = true } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'singularity-bootstrap-'))
  const home = join(cwd, 'home')
  mkdirSync(join(home, '.claude'), { recursive: true })
  const usageSkill = join(cwd, '.claude', 'skills', 'harness-usage-report', 'scripts', 'stats.mjs').replace(/\\/g, '/')
  if (settings) {
    const cfg = typeof settings === 'function' ? settings(usageSkill) : settings
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify(cfg))
  }
  const scripts = join(cwd, '.claude', 'skills', 'harness-usage-report', 'scripts')
  mkdirSync(scripts, { recursive: true })
  if (createStats) {
    writeFileSync(join(scripts, 'stats.mjs'),
      "import { appendFileSync } from 'node:fs'\nappendFileSync('usage-calls.txt', process.argv.slice(2).join(' ') + '\\n')\n")
  }
  writeFileSync(join(cwd, 'pnpm.cmd'), '@echo off\r\nexit /b 0\r\n')
  writeFileSync(join(cwd, 'pnpm'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const bootstrap = fileURLToPath(new URL('./bootstrap.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [bootstrap], {
    cwd, encoding: 'utf8', timeout: 15_000,
    env: { ...process.env, USERPROFILE: home, HOME: home, PATH: cwd + delimiter + (process.env.PATH || '') },
  })
  const callsPath = join(cwd, 'usage-calls.txt')
  const calls = existsSync(callsPath) ? readFileSync(callsPath, 'utf8').trim() : ''
  rmSync(cwd, { recursive: true, force: true })
  return { result, calls }
}

const ourHook = (usageSkill) => ({ type: 'command', command: `node "${usageSkill}" record` })
const someStatusLine = { type: 'command', command: 'node "C:/elsewhere/statusline.mjs"' }

test('bootstrap leaves cost capture alone when this repo\'s record hook and a statusLine are wired', () => {
  const { result, calls } = runBootstrapWithUsageStub((usageSkill) => ({
    hooks: { SessionEnd: [{ hooks: [ourHook(usageSkill)] }] },
    statusLine: someStatusLine,
  }))
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.equal(calls, '')
  assert.match(result.stdout, /already wired/)
})

test('bootstrap installs the statusline when the record hook is wired without one', () => {
  const { result, calls } = runBootstrapWithUsageStub((usageSkill) => ({
    hooks: { SessionEnd: [{ hooks: [ourHook(usageSkill)] }] },
  }))
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.equal(calls, 'install --with-statusline')
  assert.doesNotMatch(result.stdout, /already wired/)
})

test('bootstrap reports a foreign stats.mjs record hook instead of claiming success', () => {
  const { result, calls } = runBootstrapWithUsageStub({
    hooks: { SessionEnd: [{ hooks: [
      { type: 'command', command: 'node "C:/elsewhere/harness-usage-report/scripts/stats.mjs" record' },
    ] }] },
    statusLine: someStatusLine,
  })
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.equal(calls, '')
  assert.doesNotMatch(result.stdout, /already wired/)
  assert.match(result.stderr, /another stats\.mjs owns the SessionEnd record hook/)
})

test('bootstrap does not treat a record hook pointing at a missing script as wired', () => {
  const { result, calls } = runBootstrapWithUsageStub((usageSkill) => ({
    hooks: { SessionEnd: [{ hooks: [ourHook(usageSkill)] }] },
    statusLine: someStatusLine,
  }), { createStats: false })
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.equal(calls, '')
  assert.doesNotMatch(result.stdout, /already wired/)
  assert.match(result.stderr, /usage-report skill not found/)
})

test('bootstrap installs cost capture when no record hook is wired', () => {
  const { result, calls } = runBootstrapWithUsageStub({ hooks: {} })
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.equal(calls, 'install --with-statusline')
})
