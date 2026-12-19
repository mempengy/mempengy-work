import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JobManager } from '../src/main/jobs'
import { SandboxManager, scrubbedEnv } from '../src/main/sandbox'
import { confirmEscalationIfNeeded, needsEscalation } from '../src/main/agent/shell-tools'

const root = mkdtempSync(join(tmpdir(), 'pengy-sb-test-'))
const workspace = join(root, 'workspace')
const outside = join(root, 'outside')
const fakeUserData = join(root, 'userdata')
mkdirSync(workspace, { recursive: true })
mkdirSync(outside, { recursive: true })
mkdirSync(fakeUserData, { recursive: true })
writeFileSync(join(fakeUserData, 'secrets.json'), '{"secret":"top-secret"}')

const mgr = new SandboxManager({ denyReadPaths: [fakeUserData] })
const wait = async (f: () => boolean, ms = 5000) => {
  const t = Date.now()
  while (!f()) {
    if (Date.now() - t > ms) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 25))
  }
}

try {
  // 1. Escalation detection rules
  assert.equal(needsEscalation({ network: false, unsandboxed: false }, { enabled: true, network: false }), null)
  assert.equal(needsEscalation({ network: true, unsandboxed: false }, { enabled: true, network: false }), 'network')
  assert.equal(needsEscalation({ network: true, unsandboxed: false }, { enabled: true, network: true }), null)
  assert.equal(needsEscalation({ network: false, unsandboxed: true }, { enabled: true, network: false }), 'unsandboxed')
  assert.equal(needsEscalation({ network: false, unsandboxed: true }, { enabled: false, network: false }), null)
  // Auto mode auto-approves unsandboxed commands without calling interrupt()
  const autoUnsandboxed = confirmEscalationIfNeeded(
    { name: 'bash', args: { command: 'ls', unsandboxed: true }, callId: 'c1', permissionMode: 'auto', sandbox: { enabled: true, network: false } },
    { command: 'ls', unsandboxed: true }
  )
  assert.equal(autoUnsandboxed.rejected, undefined)
  assert.equal(autoUnsandboxed.args.unsandboxed, true)
  console.log('ok   escalation rules')

  // 2. Fail-closed when no provider is available
  const emptyMgr = new SandboxManager({ providers: [] })
  assert.equal(emptyMgr.isAvailable(), false)
  const failClosed = await emptyMgr.execute(
    { command: 'echo should-not-run', cwd: workspace, env: scrubbedEnv() },
    workspace,
    { enabled: true, network: false }
  )
  assert.equal(failClosed.exitCode, 1)
  assert.equal(failClosed.sandboxed, false)
  assert.equal(failClosed.blockedHint, 'sandbox')
  console.log('ok   fail-closed when sandbox unavailable')

  // 3. Real Seatbelt enforcement on macOS
  if (mgr.isAvailable()) {
    // Write inside workspace succeeds
    const wIn = await mgr.execute(
      { command: 'echo hello > inside.txt && cat inside.txt', cwd: workspace, env: scrubbedEnv() },
      workspace,
      { enabled: true, network: false }
    )
    assert.equal(wIn.exitCode, 0, `expected workspace write to succeed, got: ${wIn.output}`)
    assert.equal(wIn.sandboxed, true)
    assert.equal(readFileSync(join(workspace, 'inside.txt'), 'utf8').trim(), 'hello')
    console.log('ok   workspace write allowed')

    // Write to TMPDIR succeeds
    const wTmp = await mgr.execute(
      { command: 'echo temp > "$TMPDIR/t.txt" && cat "$TMPDIR/t.txt"', cwd: workspace, env: scrubbedEnv() },
      workspace,
      { enabled: true, network: false }
    )
    assert.equal(wTmp.exitCode, 0, `expected TMPDIR write to succeed, got: ${wTmp.output}`)
    console.log('ok   TMPDIR write allowed')

    // Write outside workspace is blocked
    const outsideFile = join(outside, 'escaped.txt')
    const wOut = await mgr.execute(
      { command: `echo nope > "${outsideFile}"`, cwd: workspace, env: scrubbedEnv() },
      workspace,
      { enabled: true, network: false }
    )
    assert.notEqual(wOut.exitCode, 0, 'expected outside write to fail')
    assert.equal(existsSync(outsideFile), false, 'outside file must not exist')
    assert.equal(wOut.blockedHint, 'filesystem')
    console.log('ok   outside write blocked')

    // Read of protected userData path is blocked
    const rSecret = await mgr.execute(
      { command: `cat "${join(fakeUserData, 'secrets.json')}"`, cwd: workspace, env: scrubbedEnv() },
      workspace,
      { enabled: true, network: false }
    )
    assert.notEqual(rSecret.exitCode, 0, 'expected secret read to fail')
    assert.ok(!rSecret.output.includes('top-secret'), 'secret content must not leak')
    assert.equal(rSecret.blockedHint, 'filesystem')
    console.log('ok   protected userData read blocked')

    // Network blocked when network: false
    const netOff = await mgr.execute(
      { command: 'node -e "fetch(\'http://127.0.0.1:1\').then(()=>process.exit(0)).catch(e=>{console.error(e.message, e.cause?.code||e.code||\"\");process.exit(2)})"', cwd: workspace, env: scrubbedEnv() },
      workspace,
      { enabled: true, network: false }
    )
    assert.notEqual(netOff.exitCode, 0, 'expected network to be blocked')
    console.log('ok   network blocked when offline')

    // Unsandboxed escape hatch works when explicitly requested
    const un = await mgr.execute(
      { command: `echo ok > "${outsideFile}"`, cwd: workspace, env: scrubbedEnv() },
      workspace,
      { enabled: true, network: false },
      { unsandboxed: true }
    )
    assert.equal(un.exitCode, 0)
    assert.equal(un.sandboxed, false)
    assert.equal(existsSync(outsideFile), true)
    console.log('ok   unsandboxed override works')

    // JobManager enforces sandbox rules
    const jobs = new JobManager(() => {}, mgr)
    const outsideJobFile = join(outside, 'job-escaped.txt')
    const j = jobs.start('t1', workspace, `echo nope > "${outsideJobFile}"`)
    assert.equal(j.sandboxed, true)
    await wait(() => jobs.get(j.id)!.status !== 'running')
    assert.equal(jobs.get(j.id)!.status, 'failed')
    assert.equal(existsSync(outsideJobFile), false)
    console.log('ok   JobManager enforces sandbox')
  } else {
    console.log('skip Seatbelt runtime checks (not available on this platform)')
  }

  console.log('sandbox: all checks passed')
} finally {
  rmSync(root, { recursive: true, force: true })
}
