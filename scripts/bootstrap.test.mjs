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
    const result = spawnSync(process.execPath, [bootstrap], { cwd, encoding: 'utf8', timeout: 15_000 })

    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.deepEqual(readFileSync(join(cwd, 'pnpm-calls.txt'), 'utf8').trim().split(/\r?\n/), ['install', 'start'])
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

function runBootstrapWithUsageStub(settings) {
  const cwd = mkdtempSync(join(tmpdir(), 'singularity-bootstrap-'))
  const home = join(cwd, 'home')
  mkdirSync(join(home, '.claude'), { recursive: true })
  if (settings) writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify(settings))
  const scripts = join(cwd, '.claude', 'skills', 'harness-usage-report', 'scripts')
  mkdirSync(scripts, { recursive: true })
  writeFileSync(join(scripts, 'stats.mjs'),
    "import { appendFileSync } from 'node:fs'\nappendFileSync('usage-calls.txt', process.argv.slice(2).join(' ') + '\\n')\n")
  writeFileSync(join(cwd, 'pnpm.cmd'), '@echo off\r\nexit /b 0\r\n')
  const bootstrap = fileURLToPath(new URL('./bootstrap.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [bootstrap], {
    cwd, encoding: 'utf8', timeout: 15_000, env: { ...process.env, USERPROFILE: home, HOME: home, PATH: cwd + delimiter + (process.env.PATH || '') },
  })
  const callsPath = join(cwd, 'usage-calls.txt')
  const calls = existsSync(callsPath) ? readFileSync(callsPath, 'utf8').trim() : ''
  rmSync(cwd, { recursive: true, force: true })
  return { result, calls }
}

test('bootstrap leaves cost capture alone when a SessionEnd stats.mjs record hook is already wired', {
  skip: process.platform !== 'win32',
}, () => {
  const { result, calls } = runBootstrapWithUsageStub({ hooks: { SessionEnd: [{ hooks: [
    { type: 'command', command: 'node "C:/elsewhere/harness-usage-report/scripts/stats.mjs" record' },
  ] }] } })
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.equal(calls, '')
  assert.match(result.stdout, /already wired/)
})

test('bootstrap installs cost capture when no record hook is wired', {
  skip: process.platform !== 'win32',
}, () => {
  const { result, calls } = runBootstrapWithUsageStub({ hooks: {} })
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.equal(calls, 'install --with-statusline')
})
