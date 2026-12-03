# dsh-android-shell

> **DSH for Android 插件** —— 让 DeepSeek Harness 的 shell 命令**直接落到 Android 主机上执行**，而不是只落在 DSH 所在的 Linux 容器里。
> A DSH for Android plugin: run DeepSeek Harness shell commands on the rooted Android host instead of the Linux container.

[![CI](https://github.com/XanderRiver/dsh-android-shell/actions/workflows/ci.yml/badge.svg)](https://github.com/XanderRiver/dsh-android-shell/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-3ddc84.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-0.1.1-0d172a.svg)](CHANGELOG.md)

- 插件名：`dsh-android-shell`（bundle 行 id：`android-shell`）
- 版本：0.1.1
- 适用：**DSH for Android** —— DSH 跑在 Android 设备上的 Docker/Podman 容器里，且容器内是 root；
  Android 侧需 root（KernelSU / Magisk），保留 `CAP_SYS_ADMIN`（`nsenter -m` 所需）
- 已验证：OPD2413 / Android 16 / KernelSU，DSH Web profile（`ctx.shell` 由 `dsh-bash-sandbox` 提供）

## 解决什么问题

DSH 跑在 Android 上的 Docker/Podman 容器里时，`bash` 工具只能看到容器的 Ubuntu 根文件系统：
看不到 `pm`、`am`、`settings`、`dumpsys`、`input`，也看不到 `/sdcard`、`/data/data/<app>`。
但容器和 Android **共享 PID 命名空间**，只是挂载命名空间不同：

```
nsenter -t 1 -m -- /system/bin/sh -c '<command>'
```

进入 PID 1（Android `init`）的挂载命名空间后，命令就在 Android 的根文件系统里执行，uid 仍是 0；
而 `/data` 在两边是同一个目录（`/data/dsh-workspace` 的 device/inode 两边一致），所以工作区路径可以保持不变。

## 工作原理

插件在 `apply` 里包装已挂载的 `ctx.shell.execute`（`dsh-bash-local` / `dsh-bash-sandbox` 的实例方法）：

1. 模型调用内置 `bash` 工具 → `dsh-tool-bash` 调 `ctx.shell.resolve(...)` 后调 `ctx.shell.execute(spec)`；
2. 插件把 `spec.command` 改写为
   `nsenter -t 1 -m -- /system/bin/sh -c '<export PATH=…; export HOME=…; cd <workdir>; <command>'`；
3. `spec.workdir` 若在容器里不存在，则外层 spawn 目录退到 `/`，内层用 `cd … || 提示` 回退，避免“命令还没跑就 ENOENT”；
4. 子进程仍由原执行器（`ctx.subprocess`）拉起，因此输出/超时/截断/后台任务等行为完全不变。

不 import 任何 `@deepseek-ai/*` 运行时包（profile 的 `node_modules` 里没有它们），只用 Node 内置模块 + `ctx` 服务，所以不需要构建、也不受宿主版本绑定。

## 功能特性

| 功能 | 说明 |
| --- | --- |
| `bash` 直连 Android | 默认 `target: android`，内置 `bash` 工具的命令全部在 Android 侧执行 |
| `android_bash` 工具 | 显式在 Android 主机执行（`pm`/`am`/`settings`/`dumpsys`/`input`/`getprop`/`/sdcard`） |
| `container_bash` 工具 | 显式在容器里执行（`node`/`npm`/`git`/`rg`/`python3`），用于仓库操作 |
| 命令提示词 | 往系统提示词插入一节，告诉模型两侧环境差异 |
| 工作目录保真 | 容器内存在该目录就沿用；不存在则外层退 `/` 并在 Android 侧提示或失败（`cwdFallback`） |
| 安全边界 | 默认只在 `danger-full-access` 预设下接管 `bash`（`onlyFullAccess`），受限沙箱仍走容器 |
| 幂等/可热重载 | 用 `Symbol.for('dsh-android-shell/original')` 保存原方法，重复 apply 不会套娃，dispose 精确还原 |

## 安装

### 插件市场（dsh-market）

条目提交到 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 后，可在
dsh-market 客户端里搜索 `dsh-android-shell` 一键安装。在未收录前，用下面的本地安装方式。

### 本地安装

```text
plugin_manager(action: "install_bundle", target: "/data/dsh-workspace/dsh-android-shell")
```

或 GUI：设置 → 插件 → 安装本地包，选择该目录。安装后该 bundle 会常驻 profile；重启/热重载后仍在。

## 配置

bundle 默认 `target: android`。需要改配置时二选一：

1. 在插件详情/设置面板里编辑 `android-shell` 行的 `config`（推荐）；
2. 在 profile 的 `cordis.patch.yml` 里加一条覆盖项（与其它插件行同样写法）：

   ```yaml
   - id: android-shell
     name: dsh-android-shell
     config:
       target: container
   ```

改完重启 DSH（或重装该 bundle）生效。下表的键都可覆盖：

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `target` | `android` | `android`：内置 `bash` 走 Android；`container`：保持容器，仅保留 `android_bash` |
| `nsenter` | 自动探测 | `/usr/bin/nsenter`、`/bin/nsenter`、`/usr/sbin/nsenter`、`/sbin/nsenter`；显式路径必须存在 |
| `hostPid` | `1` | Android `init` 的 PID（一般不变） |
| `mountNamespace` | `true` | 传 `-m` 进入挂载命名空间 |
| `shell` | `/system/bin/sh` | Android 侧解释器（mksh） |
| `path` | `/system/bin:/system/xbin:/vendor/bin:/sbin:/system_ext/bin:/product/bin` | Android 侧 PATH |
| `home` | `/data/local/tmp` | Android 侧 HOME（可写） |
| `cwdFallback` | `warn` | 工作目录在 Android 不可见时：`warn` 提示后回退 `/`；`fail` 直接失败 |
| `onlyFullAccess` | `true` | 仅在 `danger-full-access` 时接管 `bash`（防止受限沙箱被绕过） |
| `systemPrompt` | `true` | 是否插入提示词小节 |
| `systemPromptText` | 内置文案 | 覆盖提示词文本 |

## 工具

- `android_bash({ command, workdir?, timeoutMs? })`：`/system/bin/sh` 在 Android 主机执行，返回 `{stdout, stderr, exitCode, timedOut, aborted}`。
- `container_bash({ command, workdir?, timeoutMs? })`：容器内 `bash -c` 执行，用于仓库/容器工具链。

两者都走 `ctx.shell.resolve`，超时/输出截断与内置 `bash` 一致（默认 120000ms，单流最多 64KB）。

## 验证

安装后让模型执行（或直接用对应工具）：

```bash
getprop ro.product.model         # 期望：OPD2413（设备型号）
getprop ro.build.version.release # 期望：16
pm list packages | head          # 期望：列出 Android 包
id -u                            # 期望：0（Android 侧 root）
```

再用 `container_bash` 执行 `uname -a` 应看到容器内核（同一内核，但 OS 是 Ubuntu），确认两侧可切换。

## 测试与 CI

```bash
npm test        # 11 个离线用例，mock shell executor，不需要 Android / nsenter / DSH 运行时
npm run check   # node --check index.js
npm run icon    # 重新生成 assets/icon-180.png（无依赖）
```

CI 在 Node 20/22 上跑语法检查、单测和 bundle manifest 校验，见 `.github/workflows/ci.yml`。

## 目录结构

```text
index.js              插件实现（ctx.shell 桥接 + 两个工具 + 提示词）
cordis.patch.yml      bundle 行声明
package.json          npm / DSH bundle 元数据
locale/{en,zh}.json   插件市场展示文案（meta.title / meta.detail）
icon.svg              矢量图标
assets/icon-180.png   栅格图标（市场条目用，由 tools/make-icon.mjs 生成）
test/                 node:test 离线用例
tools/make-icon.mjs   零依赖 PNG 生成器
.github/workflows/    CI
```

## 限制与注意

- **Android 侧没有容器工具链**：`node`、`npm`、`git`、`rg`、`python3`、GNU coreutils 均不可用；仓库操作请用 `container_bash`。
- **root 写工作区**：Android 侧以 uid 0 写 `/data/dsh-workspace`，新建文件属主是 root（容器内同样是 root，一般无碍；对 u0_aXXX 应用则可能不可读）。
- **依赖内核能力**：需要容器内 root 且保留 `CAP_SYS_ADMIN`（`nsenter -m` 所需）；纯用户命名空间或 seccomp 禁止 `setns` 的环境不可用。
- **SELinux**：容器进程上下文为 `u:r:ksu:s0`，Android 侧命令继承该上下文；个别严格域的服务（如直接改 `/data/system`）仍可能被 SELinux 拒绝。
- **文件工具仍看容器视图**：`read`/`write`/`grep`/`glob` 是容器进程，只看到容器可见路径（`/data/dsh-workspace` 两边共享）。
- 若 `nsenter` 缺失，插件不接管 `bash`（保持容器行为），只提示并保留 `container_bash`。

## 安全

本插件会把模型命令以 uid 0 交给 Android 内核执行——这是它的目标，不是漏洞。边界、默认值与上报方式见 [SECURITY.md](SECURITY.md)。

## 贡献

欢迎 issue / PR。改动 `index.js` 前请先跑 `npm test`；新增配置项请同步 README 配置表与 CHANGELOG。

## 版本记录

- 0.1.1（2026-12-04）：补全 LICENSE、SECURITY、CHANGELOG、离线单测与 CI、栅格图标、npm 元数据，明确 “DSH for Android” 定位。
- 0.1.0（2026-12-04）：首个版本。`ctx.shell.execute` 桥接、`android_bash`/`container_bash`、系统提示词、工作目录回退、热重载幂等。

## License

[MIT](LICENSE) © 2026 XanderRiver
