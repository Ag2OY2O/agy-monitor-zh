# SSH 远程连接指南 / SSH Remote Guide

[中文](#中文) | [English](#english)

## 中文

当你在本地电脑（macOS / Windows / Linux）使用 **Antigravity Desktop** 通过 SSH 连接到远程 Linux 服务器时：

- `agy-capsule` 插件的 sidecar 进程运行在**远程 Linux 服务器**上，侧栏统计在安装并启用插件后即可直接使用。
- **底栏胶囊**需要由远程 sidecar 通过本地 Antigravity Desktop 的调试端口（CDP）注入到本地渲染窗口中。由于两者的文件系统与本地回环网络隔离，需要运行一条轻量的 SSH 反向转发桥接脚本，将本地随机调试端口映射到远程，并为每条隧道保存独立的端口记录。
- 远程 `agy-capsule` 会按远程语言服务器发布的 `httpsPort`（位于远程 `~/.gemini/antigravity/daemon/ls_<hash>.json`）精确匹配对应的 SSH 远程窗口，因此**本地窗口与远程窗口可以同时显示各自的底栏胶囊，互不干扰**。

### 前提条件

1. **远程 Linux 服务器**：已按 [Linux 安装指南](./linux-install.md#中文) 克隆最新版 `agy-capsule` 并运行 `sh install.sh`，且在 Antigravity 的 **Plugins** 面板中启用了 **agy-capsule**。
2. **本地电脑**：Antigravity Desktop 已带 `--remote-debugging-port=0` 参数启动（具体配置见 [macOS](./macos-install.md#中文) / [Windows](./windows-install.md#中文) / [Linux](./linux-install.md#中文) 安装指南）。
3. **SSH 连通性**：本地 `ssh <remote-host>` 可免交互登录远程 Linux 服务器（建议配置 SSH 密钥），且远程 `sshd` 允许端口转发（默认允许 `AllowTcpForwarding yes`）。

### 使用方法

#### 方式一：内置自动后台转发（推荐，默认开启）

在**本地电脑**与**远程 Linux 服务器**上均安装新版 `agy-capsule` 后，本地 sidecar 会默认在后台自动运行 SSH 调试端口转发：

1. 本地打开侧栏 **设置 → SSH 远程**，确认 **自动 SSH 调试端口转发** 已开启（默认开启）。
2. **SSH 目标主机（可选）** 留空时，插件会自动探测本地 Antigravity Desktop 正在连接的 SSH 进程并建立反向转发；如需固定指定服务器，可填入 `~/.ssh/config` 主机别名（多个用逗号分隔）。
3. 可在该设置卡片中查看当前转发状态，并随时点击 **重启转发** 手动重建隧道。

#### 方式二：手动运行独立桥接脚本

如果本地未安装 `agy-capsule` 插件，也可以在**本地电脑**的终端中手动运行桥接脚本，将 `<remote-host>` 替换为你在 `~/.ssh/config` 中配置的主机别名或 `user@host`：

#### macOS / Linux 本地

```sh
sh scripts/ssh-cdp-bridge.sh <remote-host>
```

如需传递额外的 SSH 参数（例如自定义端口或密钥），放在 `--` 之后：

```sh
sh scripts/ssh-cdp-bridge.sh <remote-host> -- -p 2222 -i ~/.ssh/id_ed25519
```

#### Windows 本地（PowerShell）

```powershell
powershell -ExecutionPolicy Bypass -File scripts\ssh-cdp-bridge.ps1 <remote-host>
```

如需传递额外的 SSH 参数：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\ssh-cdp-bridge.ps1 <remote-host> -SshArgs @('-p', '2222')
```

### 工作原理

1. 桥接脚本自动读取本地 `DevToolsActivePort` 文件的第一行端口号 `P`（无需改用固定端口）。
2. 通过单条 SSH 连接建立反向端口转发 `-R 127.0.0.1:<P>:127.0.0.1:<P>`，并在远程原子写入独立记录 `~/.config/Antigravity/DevToolsActivePort.d/<P>.<远程进程号>`（设置了 `XDG_CONFIG_HOME` 时跟随该目录）。不会覆盖原生 `DevToolsActivePort` 文件或其他隧道的记录。
3. 远程 `agy-capsule` 从这些记录中探测 CDP 接口，校验当前语言服务器凭据，再按窗口来源地址精确选择对应端口。因此两台电脑连接同一远程账号时也不会互相覆盖；若远程端口号恰好相同，后连接的一方需重启本地 Antigravity 换一个端口。
4. 当本地 Antigravity 重启并分配新端口时，桥接脚本会在数秒内自动重建隧道并更新自己的记录；按 `Ctrl+C` 停止脚本或网络断开时，只清理本条隧道写入的记录。
5. Bridge 会显式传递 `-o RemoteCommand=none`，避免与 SSH config 中配置的登录后自动命令冲突。

`--remote-port-file` / `-RemotePortFile` 仍可指定固定记录文件用于手动调试，不参与默认独立记录机制；多条连接不要共用同一个自定义文件。默认配置无需此参数。本地与远程插件均需更新到支持独立记录的版本。

### 排查

- **底栏仍未出现**：
  1. 确认本地终端运行桥接脚本后输出了「正在将本地 CDP 端口 … 反向转发到 …」，没有报端口转发失败（若远程端口恰被占用，重启本地 Antigravity 换一个端口即可）。
  2. 在远程 Linux 查看日志：`tail -n 30 ~/.gemini/antigravity/sidecar_data/agy-capsule/agy_capsule/logs/sidecar.log`。
  3. 确认远程存在 `~/.gemini/antigravity/daemon/ls_*.json` 且已安装包含 SSH 远程支持的最新版 `agy-capsule`。
- **安全说明**：反向转发仅绑定远程的 `127.0.0.1`，不对外网暴露；但远程主机上同一用户（或 root）的其他进程仍可访问该本地回环端口，请仅在信任的远程服务器上使用。

---

## English

When you use **Antigravity Desktop** on your local machine (macOS / Windows / Linux) to connect to a remote Linux server over SSH:

- The `agy-capsule` sidecar runs on the **remote Linux server**, so the sidebar works immediately after installing and enabling the plugin on the remote host.
- The **footer capsule** requires the remote sidecar to reach your local Antigravity Desktop debugging port (CDP). Because the two hosts have separate filesystems and loopback networks, run the lightweight SSH bridge script on your local machine to reverse-forward the local random debugging port and publish a separate port record for each tunnel.
- The remote `agy-capsule` matches the remote SSH window strictly by the `httpsPort` published in the remote host's `~/.gemini/antigravity/daemon/ls_<hash>.json`, so **local and remote windows can each show their own footer capsules without interfering with each other**.

### Prerequisites

1. **Remote Linux server**: Clone the latest `agy-capsule`, run `sh install.sh` (see the [Linux installation guide](./linux-install.md#english)), and enable **agy-capsule** in Antigravity's **Plugins** panel.
2. **Local machine**: Launch Antigravity Desktop with `--remote-debugging-port=0` (see the [macOS](./macos-install.md#english) / [Windows](./windows-install.md#english) / [Linux](./linux-install.md#english) guides).
3. **SSH access**: `ssh <remote-host>` works non-interactively (SSH keys recommended), and `sshd` on the remote server allows TCP forwarding (`AllowTcpForwarding yes`, enabled by default).

### Usage

#### Option 1: Built-in background bridge (recommended, enabled by default)

When the latest `agy-capsule` is installed on both your **local machine** and the **remote Linux server**, the local sidecar automatically manages the SSH debugging-port bridge in the background:

1. Open the local sidebar **Settings → SSH Remote** and verify **Auto SSH CDP bridge** is enabled (on by default).
2. Leave **SSH hosts (optional)** blank to auto-detect active Antigravity SSH connections, or enter `~/.ssh/config` host aliases (comma-separated) to override.
3. View live bridge status directly in the card and click **Restart bridge** anytime to recreate the tunnel.

#### Option 2: Standalone bridge script

If `agy-capsule` is not installed locally, you can run the standalone script on your **local machine**, replacing `<remote-host>` with your `~/.ssh/config` host alias or `user@host`:

#### macOS / Linux (local)

```sh
sh scripts/ssh-cdp-bridge.sh <remote-host>
```

Pass extra SSH flags after `--` if needed:

```sh
sh scripts/ssh-cdp-bridge.sh <remote-host> -- -p 2222 -i ~/.ssh/id_ed25519
```

#### Windows (local PowerShell)

```powershell
powershell -ExecutionPolicy Bypass -File scripts\ssh-cdp-bridge.ps1 <remote-host>
```

With extra SSH flags:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\ssh-cdp-bridge.ps1 <remote-host> -SshArgs @('-p', '2222')
```

### How it works

1. The bridge script reads port `P` from the first line of your local `DevToolsActivePort` file (no fixed port needed).
2. It opens a single SSH connection with `-R 127.0.0.1:<P>:127.0.0.1:<P>` and atomically writes a unique record at `~/.config/Antigravity/DevToolsActivePort.d/<P>.<remote-pid>` (respecting `XDG_CONFIG_HOME` when set). It never overwrites the native `DevToolsActivePort` file or another tunnel's record.
3. The remote `agy-capsule` probes these CDP endpoints, verifies its language-server credential, and selects the endpoint matching its window origin. Two desktops connected to the same remote account therefore keep separate records. If their remote forwarding ports happen to collide, restart the second local Antigravity to obtain a different port.
4. If local Antigravity restarts on a new port, the script automatically recreates the tunnel and updates its own record. Stopping the script (`Ctrl+C`) or losing the SSH connection removes only that tunnel's record.
5. Each bridge explicitly passes `-o RemoteCommand=none`, preventing conflicts with a login command configured in SSH config.

`--remote-port-file` / `-RemotePortFile` still accepts a fixed record path for manual debugging, outside the default separate-record mechanism; concurrent connections must not share it. The default needs no override. Update both local and remote plugins to a version supporting separate records.

### Troubleshooting

- **Footer capsule still does not appear**:
  1. Confirm the local bridge script printed `Bridging local CDP port ...` with no port-forwarding error (if the remote port happened to be in use, restart local Antigravity to pick a new port).
  2. Check the remote sidecar log: `tail -n 30 ~/.gemini/antigravity/sidecar_data/agy-capsule/agy_capsule/logs/sidecar.log`.
  3. Confirm `~/.gemini/antigravity/daemon/ls_*.json` exists on the remote host and that the installed plugin includes SSH remote support.
- **Security**: Reverse forwarding binds strictly to `127.0.0.1` on the remote host and is not exposed to the network. However, other processes running under your user (or root) on the remote host can reach that loopback port; use this only on remote servers you trust.
