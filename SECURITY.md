# Security Policy

## Scope

`dsh-android-shell` intentionally executes model-authored commands as **uid 0
on the Android host**. That is its purpose, not a vulnerability: installing the
plugin inside a rooted container hands the agent the Android kernel's full
authority, exactly like running `su` and typing the command yourself.

By design this plugin:

- only takes over the built-in `bash` tool when the session's standing sandbox
  policy is `danger-full-access` (`onlyFullAccess: true`);
- leaves confined (`workspace-write`, `read-only`) sessions on the container
  executor;
- never widens the DSH sandbox, never asks for approval on its own, and never
  reads or stores credentials;
- spawns Android commands through the already-mounted `ctx.shell` executor, so
  DSH's timeouts, output limits, cancellation and background-job handling still
  apply.

Operational guidance:

- Run DSH inside the container as root only on devices you own.
- Prefer a dedicated `danger-full-access` preset for this plugin and keep a
  restricted preset for untrusted prompts.
- `cwdFallback: fail` is stricter than the default `warn` if you want commands
  to fail instead of falling back to `/` when the workdir is not visible on the
  Android side.

## Reporting a vulnerability

Report privately through GitHub Security Advisories
(<https://github.com/XanderRiver/dsh-android-shell/security/advisories/new>) or
by e-mail to the maintainer listed in `package.json`. Please include the plugin
version, the DSH version, the device/root solution, and reproduction steps.

Do not open a public issue for anything that lets an unprivileged process
escape the container, bypass the `onlyFullAccess` gate, or inject commands into
the nsenter command line.
