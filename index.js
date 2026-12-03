/**
 * dsh-android-shell — run DSH shell commands on the Android host.
 *
 * DSH usually lives in a Linux container (Docker/Podman) on an Android device
 * that is rooted. Container and Android share the PID namespace but not the
 * mount namespace, so entering PID 1's mount namespace yields the Android
 * filesystem while /data (and therefore the workspace) stays the same
 * directory on both sides:
 *
 *   nsenter -t 1 -m -- /system/bin/sh -c '<command>'
 *
 * This plugin wraps the mounted `ctx.shell` executor so the model's built-in
 * `bash` tool runs through that bridge (target: android), and it always adds
 * `android_bash` / `container_bash` tools for explicit routing.
 *
 * Verified on OPD2413 / Android 16 / KernelSU with DSH running as root.
 */
import { existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'

export const name = 'android-shell'
export const inject = ['shell', 'tools', 'systemPrompt', 'workingDirectory']

/** Symbol key holding the pre-patch `execute` so reloads never stack wrappers. */
const PATCH = Symbol.for('dsh-android-shell/original')
const NSENTER_CANDIDATES = ['/usr/bin/nsenter', '/bin/nsenter', '/usr/sbin/nsenter', '/sbin/nsenter']
const OUTPUT_LIMIT = 64 * 1024

function fail(message) {
  throw new Error(`android-shell: ${message}`)
}

function quote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

function warn(ctx, message) {
  try {
    if (ctx.logger && typeof ctx.logger.warn === 'function') ctx.logger.warn(message)
    else console.warn(message)
  } catch {
    /* logging must never break the bridge */
  }
}

function normalizeConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {}

  const target = input.target ?? 'android'
  if (target !== 'android' && target !== 'container') {
    fail(`config.target must be "android" or "container", got ${JSON.stringify(target)}`)
  }

  const hostPid = input.hostPid ?? 1
  if (!Number.isInteger(hostPid) || hostPid <= 0) fail('config.hostPid must be a positive integer')

  let nsenter = null
  if (input.nsenter !== undefined) {
    if (typeof input.nsenter !== 'string' || !isAbsolute(input.nsenter)) fail('config.nsenter must be an absolute path')
    if (!existsSync(input.nsenter)) fail(`config.nsenter does not exist: ${input.nsenter}`)
    nsenter = input.nsenter
  } else {
    nsenter = NSENTER_CANDIDATES.find(candidate => existsSync(candidate)) ?? null
  }

  const shell = input.shell ?? '/system/bin/sh'
  if (typeof shell !== 'string' || !isAbsolute(shell)) fail('config.shell must be an absolute path')

  const path = input.path ?? '/system/bin:/system/xbin:/vendor/bin:/sbin:/system_ext/bin:/product/bin'
  if (typeof path !== 'string' || path.length === 0) fail('config.path must be a non-empty string')

  const home = input.home ?? '/data/local/tmp'
  if (typeof home !== 'string' || !isAbsolute(home)) fail('config.home must be an absolute path')

  const cwdFallback = input.cwdFallback ?? 'warn'
  if (cwdFallback !== 'warn' && cwdFallback !== 'fail') fail('config.cwdFallback must be "warn" or "fail"')

  return {
    target,
    hostPid,
    nsenter,
    shell,
    path,
    home,
    cwdFallback,
    mountNamespace: input.mountNamespace ?? true,
    onlyFullAccess: input.onlyFullAccess ?? true,
    systemPrompt: input.systemPrompt ?? true,
    systemPromptText: typeof input.systemPromptText === 'string' ? input.systemPromptText : undefined,
  }
}

/** The container-side cwd for spawning: must be a real directory or spawn fails. */
function containerWorkdir(workdir) {
  return typeof workdir === 'string' && isAbsolute(workdir) && existsSync(workdir) ? workdir : '/'
}

/** Build the `nsenter … sh -c '<script>'` command line for one model command. */
function androidCommand(command, cfg, cwd) {
  const lines = [
    `export PATH=${quote(cfg.path)}`,
    `export HOME=${quote(cfg.home)}`,
    'unset LD_PRELOAD LD_LIBRARY_PATH',
    'unset ANDROID_SHELL_SCRIPT',
  ]
  if (typeof cwd === 'string' && cwd.length > 0) {
    const where = quote(cwd)
    if (cfg.cwdFallback === 'fail') {
      lines.push(`cd ${where} || { printf 'android-shell: cannot cd to %s\\n' ${where} >&2; exit 1; }`)
    } else {
      lines.push(`cd ${where} 2>/dev/null || printf 'android-shell: workdir %s not visible on Android, running in /\\n' ${where} >&2`)
    }
  }
  lines.push(command)
  const script = lines.join('\n')
  // The script is handed over through an environment variable of the container
  // bash (`bash -c` parses this line), so the Android shell receives it as one
  // opaque argv element: quotes, newlines and `$` in the script never get
  // re-interpreted by the container shell.
  return `export ANDROID_SHELL_SCRIPT=${quote(script)}; ${cfg.nsenter} -t ${cfg.hostPid}${cfg.mountNamespace ? ' -m' : ''} -- ${cfg.shell} -c "$ANDROID_SHELL_SCRIPT"`
}

function shouldBridge(spec, cfg) {
  if (cfg.target !== 'android' || cfg.nsenter === null) return false
  if (spec === null || typeof spec !== 'object') return false
  if (typeof spec.command !== 'string' || spec.command.length === 0) return false
  if (cfg.onlyFullAccess) {
    const mode = spec.sandboxPolicy?.mode
    // `undefined` means the mounted executor does not confine at all.
    if (mode !== undefined && mode !== 'danger-full-access') return false
  }
  return true
}

/**
 * Wrap the shell executor instance. `dsh-tool-bash` calls `ctx.shell.execute(spec)`
 * for the foreground and background paths, so an own-property override reaches
 * every model command without importing any DSH package.
 */
function installBridge(ctx, cfg) {
  const shell = ctx.shell
  if (!shell || typeof shell.execute !== 'function') fail('ctx.shell is unavailable; cannot install the Android bridge')

  ctx.effect(() => {
    if (shell[PATCH] !== undefined) {
      shell.execute = shell[PATCH]
      delete shell[PATCH]
    }
    const original = shell.execute
    shell[PATCH] = original
    shell.execute = function bridgeExecute(spec) {
      if (!shouldBridge(spec, cfg)) return original.call(this, spec)
      const bridged = {
        ...spec,
        workdir: containerWorkdir(spec.workdir),
        command: androidCommand(spec.command, cfg, spec.workdir),
      }
      return original.call(this, bridged)
    }
    return () => {
      if (shell[PATCH] !== undefined) {
        shell.execute = shell[PATCH]
        delete shell[PATCH]
      }
    }
  })
}

function originalExecute(shell) {
  return shell[PATCH] ?? shell.execute
}

function toOutput(result) {
  return {
    stdout: typeof result.stdout?.text === 'string' ? result.stdout.text : '',
    stderr: typeof result.stderr?.text === 'string' ? result.stderr.text : '',
    exitCode: Number.isInteger(result.exitCode) ? result.exitCode : null,
    timedOut: result.timedOut === true,
    aborted: result.aborted === true,
  }
}

function renderOutput(_args, value) {
  const parts = []
  if (typeof value?.stdout === 'string' && value.stdout.length > 0) parts.push(value.stdout)
  if (typeof value?.stderr === 'string' && value.stderr.length > 0) parts.push(value.stderr)
  let text = parts.join('\n').trimEnd()
  if (value?.aborted === true) text += '\n[aborted]'
  else if (value?.timedOut === true) text += '\n[timed out]'
  else if (value?.exitCode !== null && value?.exitCode !== 0) text += `\n[exit code: ${value.exitCode}]`
  return [{ type: 'text', text: text.length > 0 ? text : '(no output)' }]
}

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    stdout: { type: 'string' },
    stderr: { type: 'string' },
    exitCode: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
    timedOut: { type: 'boolean' },
    aborted: { type: 'boolean' },
  },
  required: ['stdout', 'stderr', 'exitCode', 'timedOut', 'aborted'],
}

function makeDefinition(ctx, cfg, kind) {
  const android = kind === 'android'
  return {
    name: android ? 'android_bash' : 'container_bash',
    description: android
      ? 'Run a POSIX shell command on the Android host (uid 0, Android mksh via the mount-namespace bridge), not in the Linux container that hosts DSH. Use for pm/am/settings/dumpsys/input/getprop, Android app data (/data/data/…) and /sdcard. The container toolchain (node, git, rg, python3) does not exist there; use container_bash for that.'
      : 'Run a command with bash inside the Linux container that hosts DSH (node, npm, git, rg, python3 and container-only paths). Use android_bash for Android-side work such as pm/am/settings/dumpsys/input/getprop, /sdcard and app data.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        command: {
          type: 'string',
          description: android
            ? 'Shell command for /system/bin/sh on the Android host.'
            : 'Command for bash -c inside the Linux container.',
        },
        workdir: {
          type: 'string',
          description: 'Absolute working directory. Defaults to the session working directory.',
        },
        timeoutMs: {
          type: 'integer',
          description: 'Timeout in milliseconds. Defaults to the executor value (120000).',
        },
      },
      required: ['command'],
    },
    output: { schema: OUTPUT_SCHEMA, render: renderOutput },
    async execute(args, exec) {
      const shell = ctx.shell
      const command = args?.command
      if (typeof command !== 'string' || command.trim().length === 0) fail('command must be a non-empty string')

      let workdir = args?.workdir
      if (workdir !== undefined) {
        if (typeof workdir !== 'string' || !isAbsolute(workdir)) fail('workdir must be an absolute path')
      } else if (exec && exec.agent !== undefined) {
        workdir = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      }

      const timeoutMs = args?.timeoutMs
      if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs <= 0)) {
        fail('timeoutMs must be a positive integer')
      }

      const request = { command, stdoutMaxBytes: OUTPUT_LIMIT }
      if (workdir !== undefined) request.workdir = workdir
      if (timeoutMs !== undefined) request.timeoutMs = timeoutMs
      if (exec && exec.signal !== undefined) request.signal = exec.signal

      // Mirror dsh-tool-bash: pass the calling session's standing sandbox policy
      // explicitly, otherwise the executor falls back to the deployment default
      // (workspace-write) and either confines the command or refuses to run it.
      const policyService = typeof ctx.get === 'function' ? ctx.get('sandboxPolicy') : undefined
      if (policyService !== undefined && typeof policyService.resolve === 'function') {
        request.sandboxPolicy = policyService.resolve(exec && exec.agent !== undefined ? { session: exec.agent.session } : {})
      }

      const spec = shell.resolve(request)
      const execute = originalExecute(shell)

      if (android) {
        if (cfg.nsenter === null) {
          fail(`android execution needs nsenter (searched ${NSENTER_CANDIDATES.join(', ')})`)
        }
        const mode = spec.sandboxPolicy?.mode
        if (cfg.onlyFullAccess && mode !== undefined && mode !== 'danger-full-access') {
          fail(`android_bash requires the danger-full-access sandbox preset (current: ${mode ?? 'unconfined'})`)
        }
        const bridged = {
          ...spec,
          workdir: containerWorkdir(spec.workdir),
          command: androidCommand(command, cfg, spec.workdir),
        }
        return toOutput(await (await execute.call(shell, bridged)).result())
      }

      return toOutput(await (await execute.call(shell, spec)).result())
    },
  }
}

function defaultPrompt(cfg) {
  if (cfg.target === 'android') {
    return [
      '## Android execution bridge',
      '`bash` commands run on the Android host (uid 0, Android mksh) instead of the Linux container: PATH is Android\'s (/system/bin), so `pm`, `am`, `settings`, `dumpsys`, `input`, `getprop` and /sdcard are available, while node, npm, git, rg, python3 and bash-only syntax are NOT.',
      'Use `container_bash` for repository and container tooling. File tools still see the container view; /data/dsh-workspace is the same directory on both sides.',
    ].join('\n')
  }
  return [
    '## Android execution bridge',
    '`bash` commands run in the Linux container. Use `android_bash` to run a command on the Android host (uid 0, Android mksh): pm, am, settings, dumpsys, input, getprop, /sdcard.',
  ].join('\n')
}

export function apply(ctx, rawConfig) {
  const cfg = normalizeConfig(rawConfig)

  if (cfg.target === 'android') {
    if (cfg.nsenter === null) {
      warn(ctx, `android-shell: nsenter not found (${NSENTER_CANDIDATES.join(', ')}); the bash bridge stays inert, only container_bash works`)
    } else {
      installBridge(ctx, cfg)
    }
  }

  for (const kind of ['android', 'container']) {
    const definition = makeDefinition(ctx, cfg, kind)
    ctx.effect(() => ctx.tools.register(definition))
  }

  if (cfg.systemPrompt) {
    ctx.effect(() => {
      const prompt = ctx.systemPrompt
      const order = typeof prompt.getSectionOrder === 'function' ? prompt.getSectionOrder('TOOL_BASH') + 5 : 1005
      return prompt.section({
        name: 'android-shell',
        order,
        text: cfg.systemPromptText ?? defaultPrompt(cfg),
      })
    })
  }
}
