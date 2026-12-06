# Tabby for Android（原生 SSH/终端客户端 + 与桌面共用 Gist 的命令生态）

产物：`android-app/build/tabby-android.apk`（约 0.7 MB，已签名，minSdk 23 / targetSdk 34）。

真机已验证：**本地 shell** 输入/执行、**真实 SSH 登录**（JSch，实测连上路由器 `root@ImmortalWRT:~#`）、多标签、快捷键盘、命令库/Gist 同步界面。

## 功能
- **设置中心（点左上角 `Tabby`）**：`Quick Commands`、`同步配置(Sync Config)` 各自独立入口；`外观与字体`（字号 9–24 / 字体 / 行高 0.9–1.6，实时应用到所有终端）；`关于`。
- **断线保持/重连**：SSH 开启 **保活心跳**（ServerAliveInterval 30s，防 NAT/空闲超时）；切到后台/别的界面再回来**保持连接**（隐藏时不发 0×0 resize、恢复自动 refit）；若真断开显示「[连接已断开] 按任意键重连」，**按任意键自动重连**同一主机。
- **主机 / 凭据管理**：名称、host、端口、用户、认证方式（密码 / 私钥 PEM），本地持久化。
- **主机分组同步**：下载配置时按桌面 `config.groups` 把 SSH 主机分组展示（未分组单列）；已存在主机也会更新分组。
- **认证策略**：密码模式仅用密码/键盘交互、**禁用公钥、密码提示限 1 次**（避免 `Too many authentication failures`）；密钥模式仅 `publickey`。**密码框只在服务器真正请求认证时弹出**——连不存在的/不可达 host 会直接报连接错误（`UnknownHost/ConnectException`），不会再先弹密码。
- **真实 SSH**：原生 JSch（mwiede 0.2.20，rsa-sha2/curve25519，真实 PTY）；**本地终端**走 `/system/bin/sh`。
- **多标签会话** + **底部快捷键盘栏**（Esc/Tab/方向/C-c/C-d/C-l/| ~ / -）+ **复制/粘贴**。
- **SFTP 文件管理**：主机卡右侧 **📁** 进入。**单击目录=进入、单击文件=下载**；**长按**任一项弹出菜单：**下载 / 编辑（内置文本编辑器，在线读写≤2MB 文本）/ 重命名 / 权限(chmod,如 644) / 删除**；工具栏 **⬆上传 / ＋新建文件 / ＋新建目录 / ↑ / ⟳**。
- **命令自动补全（预测下一条）**：本会话历史 + 同步的 Quick Commands + 远端 `~/.bash_history`/`~/.ash_history`（用**额外 exec 通道**拉取）+ 远端路径前缀补全（`ls -1d`）。底部「↳ … Tab 补全」灰字建议，**Tab 或点按**接受。（Termius 同理，靠 shell integration + 历史 + 命令库，不是纯 LLM 乱猜。）
- **Quick Commands（命令库）**：新增/编辑/删除/复制命令；会话内「命令」按钮一键发送到当前终端。
- **GitHub Gist 同步（与桌面 Tabby 同一份 config 打通）**：
  - 在「命令库 / 同步」里填 **Token + Gist ID**（与桌面 Tabby 的 Sync Config 完全同一组）。
  - **下载配置**：拉取 Gist 里的 `config.yaml`，解析出你保存的 Quick Commands（递归识别带 `command` 字段的命令项），显示并可在手机上执行。
  - **上传配置**：把手机端编辑后的命令写回同一 Gist（保留其余配置项），桌面端再「Download」即可同步。
  - 说明：桌面端把整份 `config.yaml` 存进 Gist，命令是其中一部分；本 App 用同一 Token/Gist 读写同一文件，从而实现桌面↔手机双向同步。

## 技术
- UI：`assets/terminal/`（xterm.js + 原生 HTML/CSS/JS + js-yaml）。
- 原生：`src/sh/tabby/android/MainActivity.java` —— WebView + `AndroidBridge`：
  `openSession/writeSession/resizeSession/closeSession`（终端），`setClipboard/getClipboard`（剪贴板），
  `ghGet/ghPatch`（GitHub Gist 读写，后台线程 + 回调，规避 CORS）。
- SSH：`libs/jsch-0.2.20.jar`（随 APK 一并 dex）。
- 打包：`build-apk.ps1`（aapt2 → javac → d8 → zipalign → apksigner，免 Gradle）。

## 构建
```powershell
cd android-app
powershell -NoProfile -ExecutionPolicy Bypass -File .\build-apk.ps1
```

## 使用
1. 首页「＋ 新建主机」添加服务器（密码或粘贴私钥）→ 点卡片连接，得到真终端。
2. 「命令库 / 同步」→ 填 GitHub **Token** 与 **Gist ID**（和桌面版相同）→「⬇ 下载配置」，命令即出现。
3. 进入某会话，点底部「命令」→ 选命令即发送执行。
4. 手机端增删改命令后「⬆ 上传配置」，桌面端「Download」即同步。

## 已验证 / 待办
- 已验证：本地 shell、真实 SSH 登录、UI、命令库/Gist 界面。
- 待你用完整 token 实测一次下载（截图里的 token 在输入框内被截断，无法据此代测）。
- 后续可加：SFTP 文件管理、端口转发、主机分组/搜索、`~/.ssh/config` 导入、密钥生成。

> 架构说明：Electron 桌面版无法直接出 Android 包，且本仓库不含 SSH 传输（官方在服务端 tabby-web）。故采用与 Termius 相同的「原生 SSH 引擎 + 原生终端」形态；命令生态通过与桌面共用 GitHub Gist 中同一份 config.yaml 打通。
