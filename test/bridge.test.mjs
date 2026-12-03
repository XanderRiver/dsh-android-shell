/**
 * Offline tests for dsh-android-shell: no nsenter, no DSH runtime, no network.
 *
 * The shell executor is mocked at the same surface `dsh-tool-bash` uses
 * (`resolve` + `execute`), so the tests exercise the real bridge code:
 * config normalization, command construction, gating, tools, prompt section
 * and disposer symmetry.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'

const NSENTER = process.execPath // any existing executable satisfies the config check

function makeShell() {
  const calls = []
  return {
    calls,
    resolve(request = {}) {
      return {
        workdir: request.workdir ?? '/data/dsh-workspace',
        timeoutMs: request.timeoutMs ?? 120000,
        onExpiry: 'kill',
        stdoutMaxBytes: request.stdoutMaxBytes ?? 65536,
        ...request,
      }
    },
    async execute(spec) {
      calls.push(spec)
      return {
        result: async () => ({
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          timeoutMs: spec.timeoutMs ?? 120000,
          stdout: { text: spec.command, truncated: false },
          stderr: { text: '', truncated: false },
        }),
      }
    },
  }
}

function makeCtx(shell) {
  const disposers = []
  const tools = []
  const sections = []
  const ctx = {
    shell,
    logger: { warn() {} },
    get(name) {
      return name === 'sandboxPolicy' ? { resolve: () => ({ mode: 'danger-full-access' }) } : undefined
    },
    tools: {
      register(definition) {
        tools.push(definition)
        return () => {
          const index = tools.indexOf(definition)
          if (index >= 0) tools.splice(index, 1)
        }
      },
    },
    systemPrompt: {
      getSectionOrder: () => 1000,
      section(section) {
        sections.push(section)
        return () => {
          const index = sections.indexOf(section)
          if (index >= 0) sections.splice(index, 1)
        }
      },
    },
    workingDirectory: { ensure: async () => '/data/dsh-workspace' },
    effect(effect) {
      const disposer = effect()
      if (typeof disposer === 'function') disposers.push(disposer)
    },
  }
  return { ctx, tools, sections, disposers }
}

function disposeAll(disposers) {
  for (const disposer of [...disposers].reverse()) disposer()
}

const enabled = { target: 'android', nsenter: NSENTER }

test('rejects an invalid target', () => {
  const shell = makeShell()
  const { ctx } = makeCtx(shell)
  assert.throws(() => apply(ctx, { target: 'macos', nsenter: NSENTER }), /config\.target/)
})

test('wraps execute for the built-in bash path and keeps the workdir', async () => {
  const shell = makeShell()
  const { ctx } = makeCtx(shell)
  apply(ctx, enabled)

  await shell.execute({ command: 'getprop ro.product.model', workdir: '/data/dsh-workspace', sandboxPolicy: { mode: 'danger-full-access' } })

  const spec = shell.calls.at(-1)
  assert.match(spec.command, /^export ANDROID_SHELL_SCRIPT=/)
  assert.ok(spec.command.includes(`-t 1 -m -- /system/bin/sh -c "$ANDROID_SHELL_SCRIPT"`))
  assert.match(spec.command, /cd /)
  assert.ok(spec.command.includes('/data/dsh-workspace'))
  assert.equal(spec.workdir, '/data/dsh-workspace')
})

test('falls back to / for workdirs that do not exist in the container', async () => {
  const shell = makeShell()
  const { ctx } = makeCtx(shell)
  apply(ctx, enabled)

  await shell.execute({ command: 'pwd', workdir: '/definitely/not/here', sandboxPolicy: { mode: 'danger-full-access' } })

  assert.equal(shell.calls.at(-1).workdir, '/')
})

test('leaves confined sessions alone when onlyFullAccess applies', async () => {
  const shell = makeShell()
  const { ctx } = makeCtx(shell)
  apply(ctx, enabled)

  await shell.execute({ command: 'ls', sandboxPolicy: { mode: 'workspace-write' } })

  assert.equal(shell.calls.at(-1).command, 'ls')
})

test('escapes single quotes in the model command', async () => {
  const shell = makeShell()
  const { ctx } = makeCtx(shell)
  apply(ctx, enabled)

  await shell.execute({ command: `echo "it's fine"`, sandboxPolicy: { mode: 'danger-full-access' } })

  assert.ok(shell.calls.at(-1).command.includes(`it'\\''s fine`))
})

test('android_bash executes through the bridge and reports stdout', async () => {
  const shell = makeShell()
  const { ctx, tools } = makeCtx(shell)
  apply(ctx, enabled)

  const definition = tools.find(tool => tool.name === 'android_bash')
  assert.ok(definition, 'android_bash is registered')

  const value = await definition.execute({ command: 'id -u' }, {})
  assert.equal(value.exitCode, 0)
  assert.ok(value.stdout.includes('id -u'))
  assert.ok(shell.calls.at(-1).command.includes('id -u'))
})

test('container_bash runs unmodified and is always registered', async () => {
  const shell = makeShell()
  const { ctx, tools } = makeCtx(shell)
  apply(ctx, { target: 'container', nsenter: NSENTER })

  assert.equal(shell.execute.toString().includes('bridgeExecute'), false, 'container target leaves the executor untouched')

  const definition = tools.find(tool => tool.name === 'container_bash')
  const value = await definition.execute({ command: 'uname -a' }, {})
  assert.equal(shell.calls.at(-1).command, 'uname -a')
  assert.equal(value.stdout, 'uname -a')
})

test('renders a non-zero exit code marker', async () => {
  const shell = makeShell()
  const { ctx, tools } = makeCtx(shell)
  apply(ctx, enabled)

  const definition = tools.find(tool => tool.name === 'android_bash')
  const rendered = definition.output.render({}, {
    stdout: 'a',
    stderr: 'b',
    exitCode: 3,
    timedOut: false,
    aborted: false,
  })
  assert.equal(rendered[0].type, 'text')
  assert.equal(rendered[0].text, 'a\nb\n[exit code: 3]')
})

test('adds the system prompt section just after TOOL_BASH', () => {
  const shell = makeShell()
  const { ctx, sections } = makeCtx(shell)
  apply(ctx, enabled)

  assert.equal(sections.length, 1)
  assert.equal(sections[0].order, 1005)
  assert.match(sections[0].text, /Android execution bridge/)
})

test('disposing restores the original executor', () => {
  const shell = makeShell()
  const original = shell.execute
  const { ctx, disposers } = makeCtx(shell)
  apply(ctx, enabled)

  assert.notEqual(shell.execute, original)
  disposeAll(disposers)
  assert.equal(shell.execute, original)
})

test('applying twice does not stack wrappers', async () => {
  const shell = makeShell()
  const original = shell.execute
  const { ctx, disposers } = makeCtx(shell)
  apply(ctx, enabled)
  apply(ctx, enabled)

  await shell.execute({ command: 'echo hi', sandboxPolicy: { mode: 'danger-full-access' } })
  assert.equal(shell.calls.length, 1)
  assert.match(shell.calls[0].command, /^export ANDROID_SHELL_SCRIPT=/)

  disposeAll(disposers)
  assert.equal(shell.execute, original)
})
