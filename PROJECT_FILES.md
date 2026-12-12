# Pi Studio 代码地图（PROJECT_FILES.md）

本文档逐一说明仓库内每个源码文件的职责、对外接口与关联模块，用于交接和快速定位改动点。
配套阅读：`README.md`（功能与运行方式）、`NOTICE`（开源许可与素材声明）、`docs/sakura-signin.md`（樱花每日签到的设计、调度与排障）。

---

## 1. 总体结构

```
src/
  main/        Electron 主进程：窗口、pi RPC 子进程、文件/Git/终端、IPC
  preload/     contextBridge 暴露的 window.piStudio API
  shared/      主进程与渲染进程共用的 TypeScript 类型契约
  renderer/    React 界面（三段式：壳层 → 工作台 → 次级页面）
```

数据流（单向为主）：

```
React 组件 → useApp(zustand action) → window.piStudio.* (preload)
           → ipcMain.handle (main) → piManager / files / git / terminal
           → 事件回推 pi:event / terminal:data → App 订阅 → useApp.handlePiEvent
```

**权威状态**：会话消息以 pi 的事件流与 `get_messages` 为准，渲染层只做乐观更新与归一化。

---

## 2. 构建与配置

| 文件 | 职责 | 关联 |
| --- | --- | --- |
| `package.json` | 依赖、脚本（`dev` / `build` / `start` / `typecheck` / `screenshot` / `android` / `dist` / `dist:dir`，`dist*` 带 `--config electron-builder.config.cjs`），入口 `out/main/index.js` | electron-vite、electron-builder |
| `electron-builder.config.cjs` | electron-builder 全部配置：NSIS + portable、asar、`extraResources` 图标、`afterPack` 图标钩子、文件白名单、语言包。**`electronDist` 是条件项**——仅当 `node_modules/electron/dist/electron.exe` 存在才启用（本地免联网解包），CI 上自动回落到正常下载。`.cjs` 不会被自动发现，必须显式 `--config` | `npm run dist`、`.github/workflows/release-windows.yml` |
| `scripts/after-pack.cjs` | electron-builder 的 `afterPack` 钩子：用了 `electronDist` 时 electron-builder 不替换 exe 图标，这里用 resedit 把 `build/icon.ico` 写进 exe 的图标资源组，任务栏 / Alt-Tab / 资源管理器才显示 π（`resedit` 必须在 devDependencies 里，否则 CI 上 `npm ci` 不装它，打包直接失败） | `electron-builder.config.cjs` 的 `afterPack` |
| `electron.vite.config.ts` | 三个构建目标（main / preload / renderer）、别名 `@shared`、`@`、renderer root | `tsconfig.json` 的 paths 需同步 |
| `tsconfig.json` | ES2022、bundler 解析、`jsx: react-jsx`、strict、路径别名 | 全部 TS 文件 |
| `resources/icon.png` | 品牌源图（自制 π 渐变图标，512×512），非 Windows 平台的窗口图标 | `src/main/index.ts` 的 `appIconFile()` |
| `resources/icon.ico` | 窗口图标（Windows 只认 ICO，传 PNG 会退回 Electron 默认原子图标），由 `scripts/make-icon.py` 生成 | `src/main/index.ts` 的 `appIconFile()`；打包经 `extraResources` 放到 `process.resourcesPath` |
| `resources/tray.ico` | 托盘图标（16/20/24/32 四档），由 `scripts/make-icon.py` 生成 | `src/main/tray.ts` |
| `build/icon.ico` | 打包用 9 档尺寸图标（16–256），由 `scripts/make-icon.py` 从 `resources/icon.png` 生成 | electron-builder `win.icon` |
| `build/installer.nsh` | NSIS 自定义钩子（`nsis.include`）：`customInit` 在升级时读旧 appId（`com.pistudio.app`）的 `InstallLocation` 沿用原安装目录，`customInstall` 在就地升级后删掉旧版卸载项。逻辑必须写在宏里——它被插在 `installer.nsi` 最前面，早于 `common.nsh` | `package.json` 的 `build.nsis.include` |
| `scripts/make-icon.py` | 一次生成三份图标：`build/icon.ico`、`resources/icon.ico`、`resources/tray.ico`（Pillow LANCZOS）；改源图后必须重跑，否则安装包与托盘图标发糊 | `resources/icon.png` |
| `scripts/build-apk.mjs` | 构建手机端 APK（调 Gradle `:app:assembleRelease`），产物写 `dist-android/` 并同步 `resources/`；release 构建额外做两件：生成 `dist-android/pi-remote-latest.json`（调 `apk-manifest.mjs`）、把包同步到已装桌面端的 `%APPDATA%/pi-studio/remote/`（这样改完手机端不用重装桌面端） | `android/`、JDK 17+、Android SDK、Gradle |
| `scripts/apk-manifest.mjs` | 生成 `pi-remote-latest.json`（versionName / versionCode / size / sha256 / 资产名）——桌面端「单独更新手机端」靠它；本地与 CI 共用一份逻辑，免得两边漂移；`node scripts/apk-manifest.mjs [输出目录]` | `android/gradle.properties`、`resources/pi-studio-remote.apk`、CI |
| `scripts/install-desktop.mjs` | 本机升级桌面版：找最新 Setup 包 → 读注册表看已装版本与目录 → **只停该目录下进程的 PID**（先优雅退、等不动再强杀）→ `/S` 静默装 → 核对注册表版本与**内嵌手机包版本/构建时间**（用 `@electron/asar` 直读 asar）。`--dry-run` / `--kill` / `--launch` / `--force` | 注册表卸载项、`dist-local*/` |
| `.github/workflows/release-windows.yml` | 发布流水线：`npm ci` → 类型检查 → 构建 → `electron-builder --win nsis portable` → 上传 artifact → 推 `v*` 标签时发 Release。产物未做代码签名 | `softprops/action-gh-release` |
| `resources/pi-studio-remote.apk` | 安装包里的**出厂兜底**那份手机安装包（约 1.5 MB）；对外真正提供的是 `userData/remote/` 里那份，解析顺序见 `remote/apkStore.ts` | `scripts/build-apk.mjs`、`src/main/remote/apkStore.ts` |
| `src/main/remote/apkStore.ts` | 手机安装包的存放与更新（**手机包与桌面端解耦的关键**）：`readApkInfo()` 先读 `userData/remote/`、没有才回落到 asar 里 `resources/`；`checkApkUpdate()` 拉 `releases/latest/download/pi-remote-latest.json`（固定地址、不用 GitHub API、无速率限制）；`downloadApk()` 先下 `.download` 再改名，校 size 与 sha256，**不中途替换成半截包**；`resetApk()` 回到内置那份 | `remote/server.ts`（`/app.apk`、`/api/update`）、`remote/index.ts`（IPC）、`SettingsPage` |
| `remote/diagnostics.ts` | 手机上报的诊断在电脑上的落盘：`userData/device-diagnostics/<UTC 时刻>T<设备名>.json`（**UTC 命名是故意的**：本机关 UTC+8，用本地时间命名会和排查时看到的时刻差 8 小时），只留最近 40 份（文件名带时刻，名字顺序就是时间顺序）。**只落文件、不做桌面界面**——读者是排查的人，不是 App 界面；`device` 字段用鉴权结果里的，不信手机自己报的 | `saveDeviceReport()` | `remote/server.ts`（`/api/device-report`） |
| `resources/pi-studio-remote.apk.json` | 与 apk 同名的版本元数据（versionName / versionCode / size / builtAt），由 `npm run android` 自动写入；`/api/update` 只读它、不解析 apk（服务端没有 aapt），缺失时 App 端提示「电脑上还没打包手机 App」 | `scripts/build-apk.mjs`、`remote/server.ts` |

---

## 3. 主进程 `src/main`

| 文件 | 职责 | 关键导出 / IPC | 关联模块 |
| --- | --- | --- | --- |
| `index.ts` | 应用入口。创建无边框窗口（1440×900，`frame:false`）、注入 `before-input-event` 快捷键、注册全部 IPC handler、`bootstrap()` 聚合启动数据、清理失效项目、截图/演示钩子；`pi:start` 前按默认/指定 provider 调 `ensureProviderOnline` 拉起本地服务，退出时 `before-quit` 依次停止 pi、本地服务进程树与终端 | `app:bootstrap`、`app:reload-bootstrap`、`window:*`、`projects:*`（`add` / `touch` / `rename`（只改显示名并写回 `projects.json`）/ `archive` / `delete`）、`sessions:rename`（已打开的会话交给 pi 执行 `set_session_name`，否则追加 `session_info`）、`sessions:delete`、`sessions:delete-workspace`（按 cwd 定位会话文件夹，清空 `.jsonl` 后移除空目录）、`sessions:fork`（按消息时间戳分叉新会话）、`capabilities:list/set-enabled/set-tool/delete`、`context:list/save`、`session-tools:set`（保存单个会话的工具配置；删除会话 / 工作区 / 项目时同步清理对应记录）、`clipboard:write`（主进程写系统剪贴板）、`app:show-item`（在文件管理器中定位）、`app:open-path`（用系统默认程序打开文件/文件夹，返回错误串）、`pi:*`、`files:*`、`terminal:*`、`settings:*`、`models:*`（`create` / `update` / `remove` / `delete-model` / `probe` / `local-status` / `start-local` / `stop-local` / `pick-script`）、`prompt:enhance`、`edit:command`（`copy/paste/cut/selectAll` 走 Electron 原生编辑命令）、`image:remote`（主进程代取 http(s) 图片并转 data URI） | 下面所有 main 模块；`src/shared/types.ts` 的 IPC 契约 |
| `tray.ts` | 系统托盘：`ensureTray` 复用已有实例（避免多个图标）、菜单只有「打开 Pi Studio / 退出 Pi Studio」、单击与双击都回到主界面；图标固定 `resources/tray.ico`（打包后在 `process.resourcesPath`）；`destroyTray` 在关掉设置开关时收回图标 | `ensureTray` / `destroyTray` / `hasTray` | `index.ts`（窗口 `close` 拦截、`settings:update` 同步、`before-quit` 放行） |
| `piManager.ts` | pi RPC 客户端。`PiSession` 负责 spawn `pi --mode rpc`、JSONL 行缓冲、请求 id 关联与超时、扩展 UI 响应、优雅退出；按分类总开关追加 `--no-skills` / `--no-extensions` / `--no-mcp`，按逐项工具开关追加 `--tools +name,-name`；会话级工具为空集合时用 `--no-builtin-tools` 关闭全部内置工具（保留插件/自定义工具）；`PiManager` 按 paneId 管理多会话；`resolvePiExecutable` 解析 PATH（Windows 优先 `.cmd`/`.exe`）；`piExec` / `piVersion` 执行一次性命令；**pi 自己退出（不是我们 `stop()`）时把退出码 + 工作目录 + stderr 尾部追加到 `userData/logs/pi-exit.log`**（超 1MB 先改名 `.prev`），错误条上只带最后一行 | `pi:start/command/stop/respond-ui` | `index.ts`（事件 sink）、`config.ts`（版本/模型列表）、`capabilities.ts`（开关状态来源） |
| `sessions.ts` | 解析 `~/.pi/agent/sessions/**/*.jsonl`：会话摘要（标题、cwd、消息数、tokens、费用、preview、`parentSession`）、用量报表（按日聚合、峰值、近 7 天）、`discoverRecentProjects`（按归一化 cwd 去重并校验目录存在）、`nameForkBranches`（沿 `parentSession` 找同族分支，按创建时间给未命名的回溯分支补「原标题 · 回溯 N」，用户命名过的不覆盖）、`forkSession`（时间回溯：按消息 `role + message.timestamp` 定位条目，用户消息取父节点为叶子、助手消息连同后续 toolResult/context_edit 一起保留；沿 `parentId` 回溯路径写入同目录新 JSONL，header 记录 `parentSession`，标题交给 `nameForkBranches` 动态编号，源文件不改）、`appendSessionName`（未打开的会话直接追加 `session_info` 实现重命名）。带 mtime/size 缓存 | `sessions:list`、`sessions:usage`、`sessions:fork`、`sessions:rename`（直接写文件分支） | `store.ts`（项目种子）、`HomePage` / `HistoryPage` / `Sidebar`、`MessageList`（时间回溯） |。**上限之上不再逐行解析，但 `limitParseLines` 必须继续放行 `session_info`**：改名是往文件末尾追加的，2026-12-08 实测一条 37 MB 的会话被截到 14 MB 后读不到任何改名，用户「改几次都没反应」，同项目普通会话正常——截断是省解析开销，不是把改名截掉；`条数` 这类计数在超限会话里仍是近似值
| `capabilities.ts` | 能力扫描与开关：`listSkills`（用户级/项目级 SKILL.md，含单个 `enabled`）、`listPlugins`（`~/.pi/agent/extensions` 与项目 `.pi/extensions` 的 TS/JS 扩展）、`listMcp`（user + project `mcp.json` 合并，项目条目可只覆盖 `enabled`）、`listBuiltinTools`（pi 的 8 个内置工具 + 2 个内置扩展工具，按 `settings.json` 的 `defaultTools` 复刻解析启用状态，再叠加 Pi Studio 的 `toolOverrides`）、`setToolEnabled`（只写 Pi Studio 设置里的偏差项，不改 pi 配置；与 pi 解析结果一致时自动删除覆盖项）、`setCapabilityEnabled`（技能/插件写 pi `settings.json` 的 `-path` 覆盖项，MCP 写 `mcp.json` 的 `enabled`，均保持其余字段不变）；`deleteCapability`（技能删除整个技能目录、插件删除文件或目录，均走 `shell.trashItem` 并清理失效覆盖项；MCP 只从对应作用域 `mcp.json` 移除条目） | `capabilities:list`、`capabilities:set-enabled`、`capabilities:set-tool`、`capabilities:delete`；由 `bootstrap` 调用 | `store.ts`（原子读写）、`paths.ts`（pi 配置目录）、`Sidebar` / `CapabilitiesPage` / `useApp` |
| `sessionTools.ts` | 会话级工具配置：`sessionToolKey`（`resolve` + `pathKey`，Windows 下忽略大小写/斜杠差异）、`setSessionToolProfile`（开启时只保存 `BUILTIN_TOOL_NAMES` 内的去重工具名，关闭时删除整条记录）、`pruneSessionTools`（会话文件精确匹配 + 会话目录前缀匹配，供删除会话/工作区/项目后清理）、`resolveSessionToolArgs`（读取当前会话配置，以 pi 自身 `defaultTools` 为基准生成 `+name/-name`，只撤销内置工具，不影响插件/MCP 工具；目标为空时返回 `--no-builtin-tools`）；配置存 Pi Studio `settings.json.sessionTools`，不写 pi 配置 | `session-tools:set`、`pi:start` 读取、`sessions:delete` / `sessions:delete-workspace` / `projects:delete` 清理 | `capabilities.ts`（`baseEnabledTools` / `BUILTIN_TOOL_NAMES`）、`store.ts`、`Sidebar` / `SessionToolsPopover` |
| `contextDocs.ts` | 发现会被 pi 自动注入的文档：用户级/项目级 `SYSTEM.md`、`APPEND_SYSTEM.md`，以及全局 + 仓库根到项目目录的 `AGENTS.md` / `AGENTS.override.md` / `CLAUDE.md`（祖先目录只读）；`saveContextDoc` 只允许写入白名单中的固定文件路径，保存后返回最新快照 | `context:list`、`context:save` | `paths.ts`（pi 配置目录）、`ContextDocsPage` |
| `config.ts` | 读取 pi 运行信息：`getPiInfo`（含 `compaction` 全局默认值，供模型表单展示「跟随全局」）、`getProviders`（合并 `models.json` 与 `pi --list-models` 表，标注 `fromFile` / `local` / `hasApiKey`，并附带每个模型的 `sampling`、`imageLimits`、`thinkingLevelMap` 与 `compaction` 覆盖；`readThinkingLevelMap` 只返回有字符串值的等级，`null` 表示不支持、不带给界面） | 由 `bootstrap` 调用 | `ModelsPage` / `SettingsPage` / `HomePage` / `ModelDialog` |
| `modelConfig.ts` | 模型配置读写：`readModelsFile`（保留 Pi Studio 不认识的字段，如 `compat`）、`saveProvider` / `deleteProvider`（同时维护 Pi Studio 的 `localServices` 与压缩覆盖）、`saveModel` / `deleteModel`（`samplingParams` 只覆盖 `temperature`/`top_p`/`top_k`/`min_p` 四项，`inputLimits.images.resize` 只覆盖四个尺寸字段，`thinkingLevelMap` 只覆盖 `xhigh`/`max`、保留原有的 `null`（显式不支持），其余键原样保留；同时把压缩阈值写入 pi 的 `settings.json`）、`probeProvider`（8 秒超时请求 `/models`，兼容 `data[]` / `models[]`，区分 401/404/连接拒绝）、`probeThinkingLevels`（先发一次不带 `reasoning_effort` 的基线请求，确认端点可用后再逐档试 `minimal/low/medium/high/xhigh/max`：2xx = 接受、4xx = 明确拒绝、超时/网络错 = 判不了；`max_tokens:16` 只回几个 token，不真的跑完整推理）、`isProviderOnline`；写文件前备份 `models.json.pistudio.bak`，密钥按 pi 语法原样保存 | `models:create/update/remove/delete-model/probe` | `localServices.ts`、`piCompaction.ts`、`config.ts`、`ProviderDialog` / `ModelDialog` |
| `piCompaction.ts` | pi 自动压缩配置的唯一读写入口：只维护 `settings.json` 的 `compaction.modelOverrides`（键 `provider/modelId`），保留 `enabled` / `reserveTokens` / `keepRecentTokens` 与其它模型覆盖；写前校验 JSON 可解析，避免把坏文件覆盖成只剩 compaction；值未变化时不重写文件；删除模型/provider 时清理对应键 | 由 `modelConfig.ts` / `config.ts` 调用 | `models:save-model` / `delete-model` / `delete-provider` |
| `localServices.ts` | 本地模型服务的生命周期：`buildCommand`（`.ps1` → PowerShell（`-WindowStyle Hidden -NonInteractive`）、`.sh` → bash、存在文件加引号、绝对路径不存在报错、其余按命令行）、`spawnHidden`（Windows 显式走 `cmd.exe /d /s /c` + `windowsHide` + `windowsVerbatimArguments`，不弹控制台窗口；stdout/stderr 合并进 200 行环形缓冲，实际命令记入状态）、`startLocalService`（按 provider 合并并发启动请求，后台启动 + 轮询健康检查至 `readyTimeout`）、`stopLocalService`（可选停止脚本 + `taskkill /T /F` 结束启动进程树 + 按 Base URL 端口清理监听进程，停止后重新探测，端口仍响应则返回错误状态）、`stopAllLocalServices`（退出时仅停 `stopOnExit` 的服务，跳过健康检查）、`ensureProviderOnline`（仅在 `pi:start` 与保活监控中使用；切换模型不会调用）、`ensureMonitor`（每 10 秒复查使用中的服务，60 秒冷却后自动重启）、输出按 500ms 合并经 `models:local-status` 推送（每段返回尾部 80 行） | `models:local-status/start-local/stop-local` + 事件 `models:local-status` | `modelConfig.ts`（配置与探测）、`store.ts`（`localServices` 设置）、`ModelsPage` |
| `remote/index.ts` | 手机接入总控 `RemoteManager`：读写 `settings.remote`，维护配对码（8 位、10 分钟、单次有效）、设备表、pane 索引与消息缓存；把 pi 事件转成手机端的 `pane` / `live` / `messages` / `ui` / `notice` 广播，并在 `message_end` / `turn_end` / `agent_settled` 后回读 `get_messages`（同 pane 合并请求）；对外只暴露白名单动作，启动/停止服务与隧道，退出时清理；`library()` 汇总项目与历史会话（缓存 5 秒，最多 300 条），`openSession()` / `newSession()` 通过主进程的请求-应答让桌面渲染进程真的开 pane（同 key 并发合并），打开前校验文件必须在 pi 会话目录内且真实存在；**权限闸门 `can(scope)`**（manage / files / terminal，来自 `settings.remote.permissions`，默认只开 manage，手机只能收紧不能提权）与**项目面/执行面**：`assertProjectPath` 只放行项目列表内的目录，`listFiles` / `readTextFile` / `writeTextFile` / `makeDirectory` / `renameEntry` / `deleteEntry`（空目录校验 + 回收站）/ `downloadInfo` / `saveUpload`，以及 `RemoteTerminal` 实例的 `terminalState/Run/Stop/Clear`，`dispose()` 里一并收掉终端子进程；**绑定项目**：`dirs()` 只列文件夹名（起始页给用户目录 / 桌面 / 文档 / 下载 / 各盘符，走 `app.getPath` 的 known folder，OneDrive 重定向也能找对；隐藏目录与系统目录不列），`makeDir()` 就地建目录，`createProject()` 校验绝对路径后请桌面渲染进程 `adoptProject()`，桌面侧边栏与手机同时多出一项 | `remote:status/update/start/stop/rotate-code/revoke/revoke-all/download-cloudflared/pick-cloudflared` + 事件 `remote:status`、`remote:download`（下载进度/测速来源）；`pi:start` 注册、`pi:stop` 注销、pi 事件 sink 转发 | `server.ts`、`tunnel.ts`、`devices.ts`、`registry.ts`、`format.ts`、`mobile.html` |
| `remote/server.ts` | 手机接入的 HTTP 层：只监听 `127.0.0.1`；`/` 返回移动端单页，`/app.apk` 无需 cookie 直接下发当前那份手机安装包（解析顺序见 `remote/apkStore.ts`：下载过的优先，没有才用安装包里那份）（手机安装 App 的入口），`/api/pair` 用配对码换设备 token 并下发 HttpOnly Cookie（https 时加 Secure），其余接口要 cookie 或 Bearer；`/api/live` 返回当前 pane 的流式片段（供轮询模式使用）；`/api/pair` 缺 `name` 时按 UA 兜底命名、并接受 `clientId` 供设备记录复用；每个已配对请求都读 `x-device-name` 头用于纠正设备名；`/api/library` 返回项目 + 历史会话，`/api/open`、`/api/new` 触发桌面打开会话或新建对话（各 20 次/分钟限流，失败返回 409）；SSE `/api/events` 推送事件（先写 8KB 注释垫片逼中间层立刻回传），15 秒心跳；配对按 IP 限流（30 次 / 10 分钟）、消息 40 条 / 分钟、普通 JSON 请求体 256 KB；`/api/prompt` 放宽到 24 MB 并校验图片（JPG/PNG/WebP/GIF，最多 4 张、单张 8MB、总计 16MB，超限 413，不收 SVG），`interrupt:true` 时先 abort 当前轮再发（手机端「打断再发」），`queue:true` 时带 `streamingBehavior:'steer'` 让 pi 把这条排进当前轮（不打断），响应回执 `mode: direct | steer | followUp` 说明实际怎么进去的；`/api/image/<sha1>.<ext>` 直出图片（需 cookie、内容寻址、`immutable` 缓存）；`/api/update?code=<本机versionCode>` 返回桌面端版本、当前提供的那份 apk 的 versionName/versionCode/size 与 `hasUpdate`（需 cookie，网页端不带 code 只展示版本）；`/api/local-image?p=<绝对路径>` 把模型正文里引用的本机图片读盘直出（只放行 jpg/jpeg/png/webp/gif、必须绝对路径、单张 16MB 以内，否则 404，本地文件只缓存 60 秒）；**项目面**：`/api/files`（列目录）、`/api/file`（GET 读文本 / PUT 写文本）、`/api/file/mkdir|rename|delete|download|upload`，删除要求空目录或明确「只删我把这个」、进回收站，上传走原始字节（≤64MB，`readRaw` 收流）；**执行面**：`/api/terminal`（GET 带 `since` 取增量状态）、`/run`、`/stop`、`/clear`；**手机端会话管理**：`/api/pane/close` 让桌面端关掉一个打开中的对话（只关窗口，不动记录）；`/api/pane/reload` 让桌面端**重新加载**这个对话（走渲染进程 `useApp.reloadPane`：pi.stop + 按原会话文件重起，所以桥那边超时给 90 秒；正在生成时回 409「先停止再重新加载」，不悄悄掐掉用户正在跑的活）；**绑定项目**：`GET /api/dirs?path=`（只回文件夹名，管理权限，120 次/分钟）、`POST /api/dir/mkdir`、`POST /api/project/create`（后两条在 `MANAGE_ROUTES` 里，走管理闸门与 60 次/分钟限流）；三面各自限流（管理 60 次/分钟、文件与终端各一档），`/api/state` 与 SSE `hello` 都下发 `permissions`，供手机「我的」页显示并把没开的入口置灰；；**手机诊断上报**：`POST /api/device-report` 收一份手机自己组的诊断（异常退出原因 + 堆栈开头 + 内存里的日志环形缓冲 + root 探测结果），交给 `remote/diagnostics.ts` 落盘。不列进 `MANAGE_ROUTES`（不碰桌面状态）但**必须鉴权**；超 200KB 直接拒。旧桌面端回 `{error:"Not found"}`，手机会把这句原文当 message 给用户看——调用点要按 404 换成中文（别指望通用友好化能接住，它只在对方不给 `error` 字段时才走）；带 CSP（`img-src` 含 `blob:` 供本地预览）/ `X-Frame-Options: DENY` / `no-store` 响应头 | 由 `RemoteManager` 调用 | `remote/index.ts`、`remote/images.ts`、`mobile.html` |
| `remote/tunnel.ts` | 公网通道：`resolveCloudflared`（显式路径 → userData/bin → PATH），`downloadCloudflared`（先并发探测 GitHub 官方与 gh.monlor.com / gh-proxy.com / ghfast.top 各镜像的速度，按速度依次尝试下载，低于 40KB/s 视为不可用；下载中回报 `DownloadProgress`，落盘前校验 PE/ELF 魔数、Windows 的 Authenticode 签名与 `--version`；macOS 提示用 brew），`CloudflaredTunnel` 启动 `cloudflared tunnel --url http://127.0.0.1:<port>`、从输出解析 `*.trycloudflare.com`、30 秒超时、退出/失败回传状态，`stop()` 用 `taskkill /T /F` 结束进程树 | 由 `RemoteManager` 调用 | `remote/index.ts` |
| `remote/devices.ts` | 已配对设备持久化到 userData/`remote-devices.json`：token 为 32 字节随机值，只存 sha256；`verify` 用 `timingSafeEqual` 比较、更新最近活跃，并在手机带上 `x-device-name` 且与记录不同时改名落盘（用于纠正旧版的 `navigator.platform` 名字）；`create(name, clientId)` 按手机 localStorage 里的稳定 clientId 复用原记录并换发 token；`touch` 最多每分钟落盘一次 | 由 `RemoteManager` / HTTP 层调用 | `remote/index.ts` |
| `remote/registry.ts` | 主进程侧的 pane 索引：只在 `pi:start` 成功后登记，记录 cwd、项目名、会话文件、模型、状态与最近活跃；标题取自桌面 `pane.title`（新对话是「新对话」，从历史打开是会话名），桌面重命名时由 `session_info_changed` 事件同步，**不要用 cwd 的 basename 兜底**（会和项目名重复）；手机端看到的对话都对应这里登记的 pane——手机触发打开历史会话/新建时，由桌面渲染进程走同一条 `pi:start` 路径创建并登记 | `registerPane` / `patch` / `remove` / `list` | `remote/index.ts`、`main/index.ts` |
| `remote/format.ts` | 把 pi 原始消息压成手机端最小结构：跳过 system，提取 text / thinking / toolCall，toolResult 回填工具状态并把其中的图片单独转成 note，bashExecution 转成 note；用户/助手/工具结果里的 `type:'image'` 块交给 `ImageSink` 落盘，消息里只留 `/api/image/<sha1>` 引用（**不能内联 base64**，否则 2 秒轮询会把整张图重发一遍）；手机端只渲染完整列表，不做增量拼接 | 由 `remote/index.ts` 回读消息时调用 | `remote/index.ts`、`remote/images.ts`、`mobile.html` |
| `remote/images.ts` | 手机端图片仓库 `RemoteImages`：base64 → 内容寻址文件 `<sha1>.<ext>`（jpg / png / webp / gif），存在即复用（同一张图只落盘一份），超过 240 张按 mtime 清理；`resolve()` 只接受严格文件名正则，目录限定在 userData/`remote-images`；**只收位图，SVG 直接拒绝**（带脚本，直出有 XSS 风险） | `save` / `resolve` | `remote/index.ts`、`remote/server.ts`、`remote/format.ts` |
| `remote/terminal.ts` | 手机端「终端」`RemoteTerminal`：**没有伪终端**（node-pty 是原生模块，Electron 里打包与 ABI 代价太大），改成每条命令 `spawn(shell, ['-lc', cmd])`——shell 优先取 pi 的 `shellPath`（Windows 退化到 Git Bash → cmd），环境固定 `TERM=dumb` / `PAGER=cat`；stdout/stderr 与退出码追加进环形缓冲（上限 240KB），用累计长度 `total` 当 `seq`，手机带 `since` 取增量（最多 24KB）；`cd` 由服务端接管（子进程退出后工作目录就没了），支持 `cd`、`cd ..`、`~`、绝对/相对路径，找不到目录回 `[退出 1]`；`stop()` 在 Windows 走 `taskkill /PID <pid> /T /F`（Git Bash 会再套一层子进程，必须整树收），POSIX 走进程组 SIGINT；`clear()` 只清缓冲；`dispose()` 在应用退出前收掉子进程。全屏程序与交互式输入不支持 | `state(since)` / `run(line)` / `stop()` / `clear()` / `dispose()` | `remote/index.ts`、`remote/server.ts` |
| `remote/geetestClick.ts` | 极验**九宫格点选**验证码的自动解答：读 `.geetest_item` 九格与 `.geetest_commit` 的真实矩形 → `capturePage` 只截验证码面板 → 逐个试 `modelConfig.listVisionModels()` 里「声明支持图片」的模型，只要它回 `{"target","cells":[0-8]}` → 用 `webContents.debugger` 的 CDP `Input.dispatchMouseEvent`（可信事件，退路 `sendInputEvent`）点格心与提交。**模型只答格子编号、不答坐标**；不是九宫格就直接放弃、交回人工 | `modelConfig.ts`（`listVisionModels` / `readProviderEntry` / `resolveSecret`）、被 `remote/sakuraSign.ts` 调用 |
| `android/` | 手机 App（`dev.pistudio.remote`，minSdk 24 / target 34，**Gradle + Kotlin + Jetpack Compose**，纯白浅色、不做深色模式，底部三页签 对话/文件/我的，**手机上不放终端**）。`app/src/main/java/dev/pistudio/remote/`：`PiApp`（装 OkHttp/Cookie/证书指纹与 Coil）、`MainActivity`（路由与分享预填）、`app/Store`（唯一状态源：SSE 事件流 + 静默降级轮询、乐观气泡 `pending` 合并、路由与弹窗状态。**掉线判定只问「距最后一次成功同步多久」（阈值 `STALLED_MS`），绝不问「有没有请求抛过错」**——`stop()`（`MainActivity.onStop`）会同时取消事件流与 5 秒轮询，而唯一的重启入口在 `start()` 里；有一次 `onStart` 没补上就永久静默：不轮询、不重连、**也不会有任何异常**，界面于是停在最后一次成功的样子上（2026-12-11 用户报「一直是轮询模式」的真实原因）。配套两条：`startWatchdog()` 每 15 秒自检一次（`WATCHDOG_MS`），每一轮先 `computeStalled()` 再决定拉不拉，可见性问自己的任务列表（`taskVisible()` 用 `ActivityManager.getAppTasks`，**不把生命周期回调当事实来源**）并把停摆的连接拉回来；`logOncePerMinute()` 给失败路径留痕（不弹提示 ≠ 不留日志）。另外三条同源的防守（2026-12-11 真机现场逼出来的，别退回旧写法）：`net/Api.absolute()` 在**地址为空时直接抛中文 ApiError，绝不把裸路径交给 OkHttp**（旧写法会让用户看到英文 `Expected URL scheme…`）；`reconnect()` 的 catch **只在配对本身没成时才回滚地址**（旧写法会在「退出配对」之后把已配对设备的地址写回空串，表现就是「进得去界面、什么都读不到、冒一串英文」，而服务端其实还能认证成功）；`surface()` 把任何错误提示给用户时**同时写一条日志并带上当时有没有地址**（`界面报错（有没有地址=…）`）；`start()` 遇到「有 token 却没地址」直接回连接页写清楚要做什么，而不是停在主界面上全线报错。「我的」页与顶栏两处状态行都读同一个 `showStalled()` 并且点按走 `retrySync()`，别各写一套判据（`showStalled()` = `stalledUi` **并且**「距 `lastSyncAt` 太久」：只读前一半会出现「网都通了还红十几秒」，只读后一半在完全没有状态变化时永远红不起来）。**`stalledUi` 必须是状态、不能是函数**：掉线是「按时间算」的，而 Compose 只在状态变化时重组——先写成 `fun stalled(): Boolean` 现算的那版实测根本不会自己改口（那一行永远停在第一次算出的结果上），2026-12-11 改成由自检写回才真的会红）、`app/App`（根路由、返回键、新建/改名/删除弹层）、`net/Api`（配对、Cookie 按 host 存、`Authorization: Bearer`、证书指纹、SSE 手解）、`net/Prefs`（配对信息、草稿、设备名——**进 header 必须 ASCII**）、`net/Models`（服务端结构映射）、`ui/Theme`+`ui/Widgets`（浅色主题、顶栏/底部页签/面板/行/开关/对话框/动作面板/Toast）、`ui/Markdown`（自渲染 Markdown 与表格，`Text`+`pointerInput` 自己分发点击与长按。**有序列表的编号自己数**：`ordCounter` 按缩进分层，第一项用标记里的数字、往后递增——不能照抄标记数字，`marker.firstOrNull()` 会把 `10.` 显示成 `1.`（2026-12-11 真机），而且模型常把每一项都写成 `1.`，照抄就整屏都是 1.；编号列只给 `widthIn(min=20.dp)`，死宽会把两位数编号挤掉）、`ui/ChatsScreen`（已打开+按项目分组历史、搜索、长按管理）、`ui/ChatScreen`（`reverseLayout` 锚底、思考/工具压一行——**有思考的消息一定给那行入口，不管它调了几个工具**：以前按「≥2 个工具」才渲染折叠块，而「是不是中间步骤」按「有没有正文」判，两条线不一致，于是凡是带正文的回答（想一句直接答、或想一句 + 跑一个命令）一落库就没地方看思考，而生成中走 live 那条路径照样看得见——2026-12-10 修「回答一出，前面的思考就都看不见了」；时间与 token 写在这同一行右边，别在下面再写一遍、`停止/排队/打断、发图、回溯）、`ui/ChatScreen` 的「选择文字」（2026-12-12，他要“能选一段再复制”，不是整段）：长按已落库的消息 → 菜单「选择这段文字」→ **只给那一条**包 `Selectable(...)`（定义在 `ui/Widgets`，里面是 `SelectionContainer`），顶栏换成「退出选择」、副标题写提示；`Store.selectingKey` 一次只允许一条，`LaunchedEffect(paneId)` 换会话就清。**不全局开**：`SelectionContainer` 会抢走长按菜单/链接/图片的手势；**正在流式输出的那条不给选**（它属于 `ChatItem.Stream`，内容还在变）。选择模式下必须去掉 `combinedClickable`，**而且屏蔽条件是“全局在选择期间”，不是“这一条被选中”**：写成 `longBlocked: Boolean = AppLocals.store.selectingKey.isNotEmpty()` 这个**默认值**（从调用点传会漏“正在生成的那条”那条路径，他 13:40 / 13:47 连报两次同一个）。**返回键**：`androidx.activity.compose.BackHandler(enabled = 选择期间)` 先取消选择（会话页读 `store.selectingKey`，文件页读 `choosing`），否则一按就整页退出。`ui/FilesScreen`（项目→目录→文件；**打开文件只读预览**：`.md/.markdown/.mdx` 逐块走 `MdBlockView` 渲染成文档，其他文本逐行走 LazyColumn（代码类后缀等宽）；**2026-12-12 把整份编辑删了**（他说“用不到，能复制就行了”；而且整份编辑必然要把整篇塞进一个输入框 = 就是下面那条崩溃），换成顶栏「复制全文」+「选择文字」模式 + 长按某段复制那一段（`blockPlain` 把块还原成纯文本）。为什么不能直接把整篇塞给一个 `Text`/`TextField`：那会被测成一个超高元素，42KB 的 README 就是 30 万像素高，Compose 约不出这种约束→ **直接崩**（`Can't represent a width of 0 and height of 307985 in Constraints`，2026-12-12 他报的“点文件就闪退”）。所以 `Markdown.kt` 把单块渲染拆成了公开的 `MdBlockView`（`MarkdownBody` 自己还是整篇 Column，聊天里每条消息本来短），文档视图自己 `splitMarkdown` + 长段落/代码块按 `CHUNK` 切小再逐块交给 LazyColumn。**注意 `Markdown.kt` 里的 `ParagraphText`/`BulletRow` 自己挂了 `detectTapGestures`（点链接 + `onLongPress` 消息菜单）——消息正文的手势在文字层，不在外层容器**：要禁正文的长按，只能给 `MarkdownBody(..., onLong = null)`（`onLongPress` 为 null 就不注册长按，手势让给 `SelectionContainer`）；改外层 `combinedClickable` 对这一段无效（2026-12-12 为此连错两版）。导出到手机、上传）、`app/AppLog`（日志同时走 logcat 与**内存环形缓冲**（上限 240 行）：Android 7 之后普通 App 读不到 logcat（`READ_LOGS` 是签名级），而「没调试桥时也让我看到崩溃前后」需要它）、`app/Diagnostics`（诊断采集：`getHistoricalProcessExitReasons` 取最近退出（原因/堆栈开头/当时内存与前台状态）、`su -c id` 探 root、有 root 时额外带一份真·logcat；**root 是可选增强不是依赖**，探不到照样能报。三个 API 名字踩过坑：常量叫 `REASON_INITIALIZATION_FAILURE`（不是 `REASON_INITIALIZING`）、堆栈 getter 叫 `getTraceInputStream()`（文档写的 `getTraceStream()` 在 SDK 桩里没有，而且可空）、`getHistoricalProcessExitReasons` 的 pid 参数在 Kotlin 里非空不能传 null）、`Store.reportDiagnostics()`（手动与自动各一路；自动只在「有比上次报过的更新的异常退出」时跑，**每进程只自动一次**）、`ui/MeScreen` 的「手机诊断」页（权限、技能与插件、用量、对话设置、**手机诊断**、检查更新、退出配对）、`ui/DirPickerScreen`（绑定磁盘文件夹建项目）、`ui/ConnectScreen`（地址+配对码+相册识码）。**「往上一层」统一走 `app/Store.filesUp()`**（顶栏返回箭头与系统返回键调同一个：看文件→回列表→上一层目录→项目根就取消选择回到项目列表）；顶栏 `onBack` **不能只在子目录给**——项目根才是最需要回去的地方，服务端 `parent` 在项目根为空，别拿它当「有没有返回」的开关（用户报的「文件页没有返回、按返回直接退出」就是这么来的）。保存到大图里的图片走 `net/PhoneSave`（API 29+ 用 MediaStore 写 `Pictures/Pi Studio`，老系统落应用外部目录并说明路径；**取图与写盘必须在 IO 线程**，`Api.bytes()` 是同步 `execute()`）；版本号唯一来源 `android/gradle.properties`；签名 `android/keystore/pi-remote.jks`（不入库）；旧纯 Java 版整体冻结在 `android-legacy/` 只读不改 | `PiApp`、`Store`、`Api`、`App`、`ui/*` | `scripts/build-apk.mjs`、`remote/server.ts` |
| `scripts/build-apk.mjs` | 驱动 Gradle 打 APK：从 `android/gradle.properties` 读 `pi.versionCode/pi.versionName`（**唯一版本源**）→ 找 JDK（`JAVA_HOME`→`D:\java`）与 Gradle（`android/gradlew`→`PI_GRADLE`→本机 `D:\gradle\gradle-8.9`→PATH）→ 缺 `android/local.properties` 时自动补 `sdk.dir`（**必须正斜杠**，反斜杠会被 properties 当转义）→ `:app:assembleRelease`（`--debug` 出 debug 包）→ 拷成 `dist-android/pi-remote-<版本>.apk` 并同步 `resources/pi-studio-remote.apk`，写 `resources/pi-studio-remote.apk.json`（检查更新靠它）→ `aapt2 dump badging` 复核 apk 里的版本号，不一致直接失败 | `npm run android` | `android/`、`remote/server.ts` |
| `remote/mobile.html` | 移动端单页（经 `?raw` 打进主进程，无需单独构建）：配对/登录、会话抽屉（已打开 + 历史会话搜索/点开 +「＋ 新建」项目选择）、消息流（**自带轻量 markdown 渲染**：标题/列表/引用/分隔线/链接/GFM 表格/代码块，表格列少撑满、列多横向滚动；图片走 `imageSrc` → `/api/local-image` 读本机文件、点开看大图）、思考折叠、工具 chip、token/费用、图片缩略图、输入区图片选择（相册/相机，最多 4 张，预览与逐张移除，发送时转 base64 走 `/api/prompt.images`）、SSE 实时流（被链路缓冲时自动降级为 2 秒轮询 state + live + messages）、发送/中断/**生成中补充消息**（有内容时输入框上方出现「当前生成中」提示条：`排队发送` = 带 `queue:true` 不打断、让 pi 在当前工具批次后读；`打断再发` = 带 `interrupt:true` 先 abort 再发；空输入时只留停止）、扩展请求底部弹层、抽屉底部「检查更新」（`/api/update`，只展示版本）与 Android 上的「下载手机安装包」（`/app.apk`）、断线重连与 401 退回登录；深色模式跟随系统，处理安全区与软键盘 | 由 `remote/server.ts` 在 `/` 返回 | `remote/server.ts` |
| `promptEnhance.ts` | 增强提示词：把改写要求写入临时 system prompt 文件，启动一次性 `pi -p` 子进程（`--no-session --no-tools --no-extensions --no-skills --no-mcp --no-context-files --no-prompt-templates --thinking off`，可带 `--model`）做纯文本改写；草稿经 **stdin** 传入避免 Windows 转义，90 秒超时并按进程树清理，临时目录用后删除；输出去掉代码围栏与「增强后：」前缀，连接拒绝 / 无模型 / 401 转成中文提示 | `prompt:enhance` | `Composer.tsx`（`enhanceDraft`）、`piManager.ts`（`resolvePiExecutable`）、`store.ts`（`piCommand`） |
| `store.ts` | Pi Studio 自己的持久化：`settings.json`、`projects.json`（userData 目录），原子写入、默认值、项目增删改 | `settings:*`、`projects:*` | `index.ts`、`useApp.ts` |
| `paths.ts` | 解析 pi 相关路径：`PI_CODING_AGENT_DIR`、sessions 目录、models/settings/mcp 文件；`assertInside` 路径越界校验；`projectNameFromPath`；`pathKey`（路径比较归一化）。（原来的 `assertDeletableProjectPath` 已删：删除项目不再动文件夹，那道闸门没有保护对象了） | 被 files/sessions/config 使用 | `files.ts` 的安全边界 |
| `files.ts` | 目录列举（目录优先）、文本读取（2 MB 上限、二进制 NUL 嗅探、可选 root 边界校验）、写入 | `files:list-dir/read/write` | `Explorer`、`FileViewer`、`Composer` 的附件插入路径 |
| `terminal.ts` | `TerminalManager`：按 id 管理 `cmd.exe /Q /K`（Windows）或 `$SHELL -l`，统一切 UTF-8，转发 stdout/stderr 与退出码 | `terminal:create/write/kill` + `terminal:data/exit` | `BottomPanel` |

> 会话与项目的归属按 `paths.pathKey()`（统一分隔符、去尾斜杠、Windows 忽略大小写）判定；`sessions:list` 默认返回全量会话，由侧栏在渲染层按 cwd 分组，避免“只有选中项目才有会话”。

> 安全约定：所有 IPC handler 都先校验 `trusted(event)`（只接受本应用窗口）；文件读写可传 root 做越界保护。删除项目/会话统一走 `shell.trashItem` 移入系统回收站（不直接 unlink）。「删除项目」只删该项目的会话记录（校验必须位于 pi 会话目录且是 `.jsonl`）与侧栏条目，**不删除项目文件夹**（项目常常是随手选的已有目录，删掉会误删用户原本的东西）。界面上删除单个会话只需一次确认，删除项目或会话文件夹才要求两次确认。

> 图片协议：主进程注册 `pi-image` 自定义协议（`registerSchemesAsPrivileged` + `protocol.handle`），只读磁盘图片；地址必须是 `pi-image://local/?p=<encodeURIComponent(绝对路径)>`——写成 `pi-image:///E:/...` 时 `E:` 会被当成 host。渲染进程 CSP 白名单为 `img-src 'self' data: blob: pi-image: http: https:`。

> 能力开关：单个技能/插件写入 pi 的 `settings.json`（`skills` / `extensions` 数组的 `-绝对路径` 覆盖项，切换时只增删这一条，其余字段原样保留），MCP 写入 `mcp.json` 的 `enabled`。分类总开关只存 Pi Studio 自身的 `settings.json`，启动 pi 时转成 `--no-skills` / `--no-extensions` / `--no-mcp`，因此关掉总开关不会改写任何子开关状态。

> 会话工具：每个会话可单独选择 pi 的内置工具，配置只存 Pi Studio 的 `settings.json.sessionTools`（键为规范化后的会话文件路径，关闭即删除记录）。`pi:start` 读取该会话的配置，以 pi 自身 `defaultTools` 为基准换算成 `--tools +name,-name`，因此不会影响插件与 MCP 工具；目标集合为空时改用 `--no-builtin-tools`。删除会话、会话文件夹或项目时会同步清理对应记录。

> 模型配置：provider 与模型写入 pi 的 `models.json`（写前备份为 `models.json.bak`，未知字段原样保留；密钥只按 pi 的语法存放，Pi Studio 不额外落盘）。本地服务的启动脚本、工作目录、健康检查地址、就绪超时与 `autoStart` / `stopOnExit` 只存 Pi Studio 的 `settings.json.localServices`，**不写入 pi**。`pi:start` 前会检查目标 provider：离线且允许自动启动时执行脚本并等待健康检查；使用期间每 10 秒复查，掉线按 60 秒冷却自动重启；**切换模型（`set_model`）不会启动服务**，需要时由输入框旁的连接状态控件手动启动。退出应用时对 `stopOnExit` 的服务执行可选停止脚本并结束启动脚本拉起的整个进程树。停止时除了跟踪的进程树，还会从 Base URL 解析出本机端口、按 `netstat -ano` 找到监听进程一并结束，并对端口释放做最多 3 轮确认（应对 `.bat` 用 `start` 派生进程或守护逻辑重新拉起）；停止后重新探测，端口仍在响应则返回 `state:'error'`，界面提示失败而不是假报成功。关闭本地模式或删除 Provider 时，主进程会先调用 `stopLocalService` 回收已拉起的进程（即使配置已被移除，只要进程仍在跟踪表中也会结束）。

---

## 4. 预加载与共享契约

| 文件 | 职责 |
| --- | --- |
| `src/preload/index.ts` | 通过 `contextBridge` 暴露 `window.piStudio`：`window` / `clipboard` / `app` / `projects` / `sessions` / `pi` / `files` / `terminal` / `settings` / `sessionTools` / `capabilities` / `context` / `models` / `prompt` / `remote` / `dialogs`；`subscribe()` 统一封装事件解绑 |
| `src/shared/types.ts` | 唯一类型契约：`AppSettings`（含 `enableSkills/enablePlugins/enableMcp` 总开关、`toolOverrides` 工具逐项覆盖、`localServices` 本地服务配置、`sessionTools` 会话级工具配置）、`SessionToolProfile/SessionToolSetRequest`、`LocalServiceConfig/LocalServiceStatus/LocalServiceState`、`ProviderDraft` / `ModelDraft` / `ModelCost`、`ProviderProbe`、`Project`、`SessionSummary`（含 `parentSession`）、`DeleteProjectResult`、`DeleteSessionsResult`、`SessionForkRequest/SessionForkResult`（含自动生成的 `title`）、`SessionRenameRequest`、`UsageReport`、`ModelInfo`、`ProviderConfig`、`PiInfo`、`SkillInfo`（含 `enabled`）、`PluginInfo`（含目录型扩展的 `dir`）、`McpServerInfo`、`BuiltinToolInfo`、`CapabilityKind/CapabilityTarget/CapabilityDeleteTarget/CapabilitySnapshot`、`ContextDocKind/ContextDocInfo/ContextDocsSnapshot/ContextSaveRequest`、`SystemPromptSection/SystemToolPrompt/SystemPromptSnapshot`、`RemoteConfig/RemoteStatus/RemoteDeviceInfo/RemotePaneInfo/RemoteMessage`、`DirEntry`、`FileContent`、`PiRecord`、`PiEventEnvelope`、`ExtensionUiRequest`、`BootstrapData`、`MenuCommand`、`WindowApi`（`models` 含 `create/update/remove/deleteModel/probe/localStatus/startLocal/stopLocal/saveLocal/pickScript`，`projects` 含 `rename`，`sessions` 含 `fork/rename`，另有 `clipboard.write`） |

**改动规则**：新增 IPC 时，先改 `types.ts` 的 `WindowApi`，再改 preload，再改 main handler，最后在 store 里封装 action。

---

## 5. 渲染进程 `src/renderer`

### 5.1 入口与壳层

| 文件 | 职责 | 关联 |
| --- | --- | --- |
| `index.html` | 渲染进程 HTML：CSP、`#root`、`/src/main.tsx` | Vite |
| `src/main.tsx` | 创建 React root、按顺序引入 6 个样式表、挂载调试句柄 `window.__piStudio.store` | `App.tsx`、`styles/*` |
| `src/App.tsx` | 应用骨架：启动 `init()`、订阅 `pi:event`、响应手机端 `remote.onAction`（打开历史会话/新建对话）、转发主进程菜单命令、全局快捷键（Esc/Ctrl+K/N/O/B/J/,//R）、路由分发、挂载所有浮层（命令面板/快捷键/AgentHub/文件预览/**右键菜单**/Toast） | `store/useApp.ts`、`store/contextMenu.ts`、所有组件与页面 |
| `src/env.d.ts` | 引入 `vite/client` 类型（`import.meta.env`） | — |

### 5.2 状态与工具

| 文件 | 职责 |
| --- | --- |
| `store/useApp.ts` | 全局唯一 zustand store：bootstrap/init、主题应用、设置更新、Toast、项目与会话刷新（`refreshSessions` 始终拉取全量会话，侧栏再按项目分组）、`refreshCapabilities`（按当前项目重扫技能/插件/MCP/内置工具）、`setCapabilityEnabled`（乐观更新 + 主进程快照回填）、`setToolEnabled`（内置工具开关，写入 Pi Studio `toolOverrides`）、`setSessionTools`（会话级工具，乐观更新 + 串行写入队列，避免连续点击时读改写互相覆盖）、`setCapabilityGroup`（三个分类总开关，写入 Pi Studio 设置）、`newChat` / `selectSession` / `timeTravel`（时间回溯：调 `sessions:fork` 后创建以返回标题「原标题 · 回溯 N」命名的新 pane 并打开，用户消息把原问题回填草稿）、pane 增删与布局、`sendPrompt`（始终带 `streamingBehavior:'steer'`，空闲时 pi 忽略、忙时按插话排队，避免状态慢半拍被 `already processing` 拒掉后降级成 followUp）/ `interruptAndSend`（命令卡住时插话：pi 的 steer 只在工具批次结束后送达，所以先 `abort` 停掉整轮、等 pi 空闲，再把这句话作为新一轮 prompt 发出；不能先 steer 再 abort，那样消息会留在上下文里没人回答）/ `cancelQueueItem`（撤回排队消息：pi 只给 `clear_queue`，所以先清空拿回快照，再把要保留的按原类型 `steer` / `follow_up` 重新入队，被撤回的原文放回草稿；不在快照里说明已被取走，只提示不还原）/ `stopPane` / `setPaneModel` / `setPaneThinking` / `compactPane` / `reloadPane` / `respondUi`、面板开关、文件预览读写、Git 刷新、`renameProject`（写回项目显示名并同步 pane 上的 `projectName`）/ `archiveProject` / `deleteProject` / `renameSession`（写入 `session_info` 后更新会话列表与 pane 标题）/ `deleteSession` / `deleteWorkspace`（删除工作区全部会话，先关闭该工作区打开的 pane）、`applyProviders`（模型增删改后同步列表）、`handlePiEvent`（pi 事件 → 界面状态的总入口）、`handleExtensionUi`；模块级 `startPane/hydratePane/resyncPane/refreshPaneStats` 负责与 pi 握手和状态回填；`refreshPaneStats` 会在助手消息 `message_end` 与每轮 `turn_end` 立即回读，不再只等 `agent_end/agent_settled`，同一 pane 的并发回读会合并成一次补跑，流式 `message_update.usage` 每 400ms 估算一次 `contextUsage`；`startPane` 会把 `pi:start` 返回的 `localWarning` 转成 Toast |
| `lib/view-types.ts` | 纯前端视图类型：`Pane`、`ChatMessage`、`ToolState`、`SessionStats`、`PendingUi`、`GitState`、`AppRoute`、`PaneLayout`、`PaneColor` |
| `lib/commands.ts` | 输入框「/ 命令面板」的命令目录（`compact` / `reload` / `new` / `model` / `thinking` / `session` / `copy` / `clear` / `stop` / `history` / `capabilities` / `context` / `shortcuts`）与分段构建（常用 / 近期 / 全部，按字母与中文关键词打分匹配）；命令使用记录存 `localStorage` 的 `pi-studio:command-usage`，用于生成「常用」「近期」列表 |
| `lib/confirmSpecs.tsx` | 删除 / 归档确认弹窗的共享文案与明细：`sessionConfirm`（单会话，一次确认、危险按钮）、`projectConfirm`（项目，两步确认）、`archiveConfirm`（归档，不删文件）、`capabilityConfirm`（技能/插件/MCP 单项删除，一次确认）；侧栏、会话历史页与能力中心共用，保证标题、说明、路径行与按钮文字一致 |
| `lib/utils.ts` | `cn`、`formatTokens/formatCost`、`timeAgo/formatClock`、`shortPath/baseName`、`uid`、`PANE_COLORS/nextPaneColor`、`truncate`、`extractText/extractThinking/extractToolCalls`（兼容 pi 的 content block）、`toolSummary`、`diffStats` |
| `lib/Markdown.tsx` | `react-markdown` + `remark-gfm`；自定义 `CodeBlock`（highlight.js 高亮 + 复制按钮）、外链走系统浏览器；自定义 `img`（`resolveImageSrc` 解析后交给 `SmartImage`，点击开灯箱）与 `urlTransform`（放行 `pi-image://`，否则 react-markdown v10 会把非标准协议清空）；渲染前用 `normalizeMarkdownImagePaths` 修掉 `![alt](C:\path)` 里反斜杠吞掉括号的写法 |
| `lib/images.ts` | 图片地址解析：`resolveImageSrc`（http/https/data/`pi-image://`/绝对路径/相对路径 → 可直接渲染的 src）、`toLocalProtocolUrl`（`pi-image://local/?p=<encodeURIComponent>`，不能用 `pi-image:///E:/...`，`E:` 会被当成 host）、`normalizeMarkdownImagePaths`、`joinPath`（`..` 不越过盘符） |
| `lib/useTextContextMenu.tsx` | 全局右键菜单（`App` 挂一次）：可编辑元素给「剪切 / 复制 / 粘贴 / 全选」，只读文本给「复制选中文字 / 复制这段文字」。Electron 默认不弹系统菜单，这里用 document 级 `contextmenu` 兜住所有没被组件自己接管的位置（对话正文、工具输出、上下文文档、文件预览…）；已调用 `openContextMenu` 的组件（消息气泡、侧栏、项目菜单）事件已 `preventDefault`，不会叠两层。编辑类动作走 `edit:command` 让 Electron 执行原生编辑命令，受控输入框的 React 状态与撤销栈都能同步 |
| `lib/systemPrompt.ts` | `buildSystemPromptSnapshot`：按 pi 的规则回放 system 消息（`sections` patch、`toolsAdded/toolsRemoved`），输出带中文标签的提示词分段与工具声明；`captureSystemPrompt` 通过 `pi.command(get_messages)` 读取当前 pane |
| `lib/endpoint.ts` | `isLocalEndpoint(baseUrl)`：判断地址是否指向本机 / 局域网（localhost、127.x、`::1`、`host.docker.internal`、`*.local`、192.168.x、10.x、172.16–31.x）。本地模型服务的连接状态芯片与「新会话沿用上次模型」的可达性检查共用同一套判断，避免两处规则漂移 |

### 5.3 壳层组件

| 文件 | 职责 |
| --- | --- |
| `components/Logo.tsx` | 自制品牌：`PiMark`（π 线稿 SVG）与 `PiLogoTile`（渐变方块）。**不使用 OMP 的图标/Logo** |
| `components/TitleBar.tsx` | 无边框标题栏：**最左侧固定侧边栏开关**（`sidebarCollapsed` 决定图标与高亮，侧栏收起后仍可点开）、文件/编辑/视图/帮助下拉菜单、会话标签页（颜色点 + 关闭）、Token/上下文百分比胶囊、压缩按钮、面板与主题开关、最小化/最大化/关闭 |
| `components/Switch.tsx` | 统一开关按钮（`role="switch"`、`aria-checked`、`disabled`、`size=sm/md`）。总开关关闭时子开关 `checked` 仍取自身状态，仅置为 `disabled`，用于表达「关闭总开关不改变子开关状态」 |
| `components/ActivityRail.tsx` | 56px 左侧活动栏：π 标识、路由导航（首页/工作台/历史/能力/提示词设置/模型/设置；**不显示会话数量角标**）、命令面板入口、下载入口、头像 |
| `components/Sidebar.tsx` | 侧栏：品牌头（搜索入口）、新建对话、**技能与插件内联树**（点击不再跳转：原地展开「技能 / 插件 / MCP」三类，每类可继续折叠；类别行有总开关，条目行有单个开关，总开关关闭时子开关变灰不可操作但保留原状态）、按项目分组的历史会话（运行中/已打开/历史标签、展开更多）、资源管理器、底部统计与 pi 版本；项目行「…」菜单提供**重命名 / 归档 / 删除项目**（归档一次确认；删除两步确认，且只解除关联——删该项目关联的会话记录与侧栏条目，不删文件夹），会话行悬停出现**重命名 / 会话工具 / 删除会话**按钮（已开启自定义工具的会话常驻紫色扳手），重命名复用 `RenameDialog`，点击扳手在行旁弹出 `SessionToolsPopover`；**项目行、会话行、已归档行都支持右键菜单**（新建对话 / 重命名 / 打开文件夹 / 复制路径 / 归档 / 删除，会话另有会话工具与在文件夹中显示），复制统一走 `clipboard:write`；底部「已归档」分组可展开并恢复或删除；树底部保留「打开能力中心」入口；**不自带收起按钮**（统一由标题栏左上角控制） |
| `components/PageHeader.tsx` | 次级页面头部：返回、标题、居中导航（含「提示词设置」）、搜索与主题按钮 |
| `components/Explorer.tsx` | 懒加载目录树（`files.listDir`），文件类型图标，点击打开 `FileViewer`；节点右键提供「打开/展开、在文件管理器中显示、复制完整路径、刷新此目录」；同时被侧栏与右侧面板复用 |
| `components/Workbench.tsx` | 工作台容器：根据 `layout`（single/columns/rows/grid）渲染可见 pane（优先当前激活），空态引导与最近会话，底部面板与右侧面板 |
| `components/RightPanel.tsx` | 右侧面板三个页签：上下文（模型/上下文占用/用量/待处理队列；队列卡片常驻，空时显示「没有待处理任务」）、文件（复用 Explorer）、工具（最近调用记录）；面板由标题栏右侧按钮、`Ctrl+B`、命令面板或输入框的上下文入口打开，关闭后不再有悬浮按钮条 |
| `components/BottomPanel.tsx` | 底部面板：终端（多标签、行式输入、清屏、关闭）与「输出」（汇总当前 pane 的工具输出） |
| `components/FileViewer.tsx` | 文件预览弹层：只读行号视图 / 编辑模式（Ctrl+S 保存）、脏标记、还原、在系统文件管理器中显示 |
| `components/CommandPalette.tsx` | 命令面板：分组命令（会话/导航/视图/项目）+ 项目快速打开、模糊过滤、↑↓/Enter/Esc |
| `components/SessionToolsPopover.tsx` | 单个会话的工具配置面板（`position: fixed` 贴在会话行旁，空间不足时向上翻转）：总开关关闭 = 跟随全局默认、开启 = 显示 pi 的 10 个内置工具逐项开关，支持全选 / 全不选 / 跟随默认；保存即时生效到 `settings.json.sessionTools`，并提供「重新加载对话」按钮（会话已打开时；生成中禁用）让 pi 以新工具集重启。插件总开关关闭时 codemode/tool_search 置灰并说明原因 | `store.setSessionTools`、`store.tools`、`store.reloadPane`、`settings.sessionTools` |
| `components/ShortcutsDialog.tsx` | 快捷键说明弹窗（四组） |
| `components/ConfirmDialog.tsx` | 通用删除确认框：遮罩 + 卡片，支持标题、说明、键值明细（路径/会话数）、补充提示、危险主按钮；Esc / 点遮罩 / 取消只关闭，不执行任何操作；侧栏与会话历史页共用，删除单会话一次确认，删除项目/会话文件夹两步确认；标题变化（进入第二步）后 260ms 内禁用确认键，避免连点跳过二次确认 |
| `components/RenameDialog.tsx` | 项目 / 会话重命名弹窗：预填当前名称并全选，Enter 保存、Esc 或点遮罩取消，空名称禁用保存；输入框内的按键不冒泡到全局快捷键。项目只改 `projects.json` 的显示名，会话写入 `session_info` |
| `components/ContextMenu.tsx` | 全局右键菜单宿主（portal 到 body，避免被侧栏/消息区裁剪）：标题 + 图标 + 分割线 + 危险项 + 禁用项 + 右侧提示；用 `offsetWidth/offsetHeight` 测量并在靠近窗口右/下边缘时向左上翻转（入场 scale 不会影响定位）；Esc、外部点击、滚动/滚轮、窗口 resize/blur 关闭；↑↓ 循环选择、Enter 执行；Esc 处理会阻止冒泡，避免同时触发「停止生成」 |
| `store/contextMenu.ts` | 右键菜单状态：`openContextMenu(event, items, title?)` 在鼠标位置打开、`close()` 关闭；`ContextMenuEntry` 支持 `separator`；`ReactNode` 图标直接存在 store 中（不序列化） |
| `components/AgentHub.tsx` | 角色预设面板：维护者/审查员/架构师/测试/文档，一键新建会话并预填开场提示词 |
| `components/models/ProviderDialog.tsx` | Provider 新增/编辑弹窗：模板（DeepSeek 官方 / OpenAI 兼容 / Anthropic / Ollama / llama.cpp，DeepSeek 模板会带入 `deepseek` + `https://api.deepseek.com`，保存后直接继承 pi 内置的 `deepseek-flash` 与 `deepseek-v4-pro`）、ID 与 Base URL 校验、API 类型、密钥（支持 `$ENV_NAME` / `!command` 写法，可清除）、「本地模型服务」区块（启动脚本或命令、选择脚本、工作目录、健康检查 URL、就绪超时、停止脚本、离线自动启动、退出时停止）；保存后由主进程写 `models.json` 与 Pi Studio 的 `localServices` |
| `components/models/ModelDialog.tsx` | 模型新增/编辑弹窗：模型 ID（支持「从 API 读取模型列表」，调 `models.probe` 列出 `/models` 结果并点选填入）、显示名称、reasoning / 图片输入开关、**思考等级映射**（开启 reasoning 时出现：6 个档位按钮显示 可用 / 不支持 / 未启用，点一下即可切换；`xhigh` / `max` 两个输入，留空 = 该档位不出现，值原样作为 `reasoning_effort` 发给模型服务；**「自动探测」**逐档发一次极小请求判定端点接受哪些 `reasoning_effort`，接受的填同名值、被拒的写 `null`（pi 会把它从等级菜单去掉），结果存进 `models.json` 长期生效；`全部撤销` 清掉探测标记）、上下文窗口与最大输出、**自动压缩阈值**（余量 + 保留最近，占位符显示 pi 全局值，实时算出压缩触发点）、**采样参数**（`temperature` / `top_p` / `top_k` / `min_p`，非 OpenAI 兼容 API 会提示不生效）、**图片预处理**（最大宽高、体积 KB、JPEG 质量，仅开启图片输入时显示）、输入/输出价格；数值校验在提交前完成 |

### 5.4 会话工作台 `components/workbench/`

| 文件 | 职责 | 关联 |
| --- | --- | --- |
| `ConversationPane.tsx` | 单个会话面板：pane 头部（项目/标题/运行指示/会话号/布局切换/面板/最大化/关闭）、自动贴底滚动、空态建议、`MessageList` + `Composer` + `ExtensionDialog` | `ToolCard`、`MessageList`、`Composer` |
| `MessageList.tsx` | 消息流：用户气泡（右对齐）、助手消息（π 头像、模型、Markdown、工具组折叠、usage 元信息）、`ThinkingBlock`、流式打字块、运行行（计时 + 停止）、队列框、错误面板。用量行：`↑` 未缓存输入、`↓` 总输出（思考 + 回答）、`思考 X · 回答 Y`（回答 = `usage.output - usage.reasoning`，来自 pi 消息的 `usage.reasoning`）、`缓存` 命中缓存的输入、费用。每条用户/助手消息底部有 `msg-footer`：**复制**（`clipboard:write` 走主进程）与**时间回溯**（`store.timeTravel`，按消息分叉新会话）；消息正文为空时只显示回溯。整条消息支持右键菜单（复制全文 / 复制选中文字 / 时间回溯），选中文字时菜单首项会变成「复制选中文字（N 字）」 | `ToolCard`、`Markdown`、`store.timeTravel` |
| `ToolCard.tsx` | 工具调用卡片：按工具类型选图标、摘要行、状态（运行中/失败/耗时）、展开体（bash 命令与输出、edit 的真实 `diffLines` diff、write 全增 diff、通用 JSON）、`+/-` 统计；工具结果里的图片（如 read 读图）在卡片内以 `ImageGrid` 缩略图展示 |

### 5.5 图片渲染

| 文件 | 职责 |
| --- | --- |
| `components/SmartImage.tsx` | 统一图片元素：先按 `resolveImageSrc` 的结果加载；`file://` 下 http(s) 被 Chromium 私网策略拦住时，改走 `window.piStudio.image.remote()` 由主进程 fetch 转 data URI；加载失败显示占位与原始地址（不静默消失）；不用 `loading="lazy"`（窗口未聚焦时可能永不触发） |
| `components/ImageGrid.tsx` | 消息 / 工具结果里的缩略图网格，点击打开灯箱 |
| `components/ImageLightbox.tsx` | 全屏预览（portal 到 body）：深色遮罩 + 居中大图，点任意处、右上角 X 或 Esc 关闭 | `lib/utils.diffStats/toolSummary` |
| `Composer.tsx` | 输入区：自增高 textarea（Enter / Ctrl+Enter 按设置）、附件按钮插入文件路径、**`@` 技能面板**（只列已启用技能，选中插入 `/skill:名称`，支持字母筛选与 ↑↓/Enter）、**`/` 命令面板**（点击或输入 `/` 打开，常用 / 近期 / 全部三段，按输入字母实时筛选）、**重新加载对话按钮**、自动执行权限胶囊、上下文百分比、**增强提示词按钮**（星形，用当前模型改写草稿，改写中转圈并禁用，草稿被改动时不覆盖）、**模型连接状态控件 `ModelHealthChip`**、模型选择 popover（`set_model`）、思考等级 popover（`set_thinking_level`）、停止/发送（有 bash 在跑时回车改为「停下这一轮并发送」，旁边给「只排队」）、**命令执行中提示条**、底部提示 | `lib/commands`、`CommandMenu`、`ModelHealthChip`、`prompt:enhance`、`store.sendPrompt/interruptAndSend/stopPane/setPaneModel/setPaneThinking/compactPane/reloadPane/newChat` |
| `ModelHealthChip.tsx` | 输入框模型旁的本地服务连接状态：当前 provider 有 `localServices` 配置时渲染，绿色「已连接」/ 红色「未连接」/ 灰色「检测中 · 连接中」；每 6 秒调用 `models:local-status` 探测并订阅 `models:local-status` 事件。未连接时点击弹出 `ConfirmDialog`（模型、启动脚本、工作目录、健康检查地址），确认后直接 `models:start-local` 执行脚本，成功后变绿；已连接时点击只提示 PID | `store.providers`、`models:local-status/start-local`、`ConfirmDialog` |
| `CommandMenu.tsx` | 命令面板浮层：搜索框（按钮打开时聚焦）、分组标题、`/命令 + 中文标题 + 分类` 行、选中高亮、底部当前命令说明与 ↑↓/Enter 提示；点击或键盘执行命令 | `lib/commands`、`Composer` |
| `ExtensionDialog.tsx` | pi 扩展 UI 请求：`select` / `confirm` / `input` / `editor`；响应 `{id,value}`、`{id,confirmed}`、`{id,cancelled}`（协议见 pi `rpc-types.d.ts`） | `store.respondUi` |

### 5.5 次级页面 `src/renderer/src/pages/`

| 文件 | 职责 | 数据来源 |
| --- | --- | --- |
| `HomePage.tsx` | 首页：问候、pi 版本与配置目录、快捷动作、最近项目卡片、30/90 天用量（SVG 折线 + 90 天热力图）、快捷入口、最近会话 | `sessions/usage/projects/piInfo` |
| `HistoryPage.tsx` | 会话历史：按项目工作区（`pathKey(cwd)`，即 pi 的会话文件夹）分组，文件夹头可折叠并显示名称、会话数、路径；**文件夹可整体删除该工作区的全部会话记录（两步确认），单条会话卡片也有删除按钮（一次确认）**，文案与侧栏共用 `lib/confirmSpecs.tsx`；卡片右键提供「继续该会话 / 重命名 / 在文件管理器中显示 / 复制路径 / 删除记录」（重命名复用 `RenameDialog`）；另有时间范围与项目筛选、搜索、会话卡片（模型、消息数、tokens、费用、预览）、继续会话/定位文件/复制路径、右侧 Time Travel 说明与汇总（介绍卡；实际回溯入口在每条消息下方） | `sessions`、`selectSession`、`deleteSession`、`deleteWorkspace`、`renameSession` |
| `ModelsPage.tsx` | 模型配置：**Provider** 页签（服务商卡片：内置/本地标识、Base URL、密钥状态、模型数、连接探测结果、本地服务状态/PID/启停按钮，以及「启动输出」控制台：完整命令行 + 实时 stdout/stderr + 复制，停止后保留上次输出）、**模型** 页签（跨 provider 的模型总表与搜索，显示上下文/输出/价格/reasoning/vision，可编辑）、**配置文件** 页签（`models.json` 原文核对）；底部可一键停止全部本地服务；Provider / 模型的新增编辑分别走 `ProviderDialog` / `ModelDialog`，删除走主题化 `ConfirmDialog`；Provider 卡片右键提供「编辑 / 测试连接 / 添加模型 / 复制 Base URL / 复制 Provider ID / 删除（内置为移除覆盖）」；不再提供「设为默认模型」，新建对话沿用上次使用的模型 | `providers`、`piInfo`、`settings.lastModel`、`models:*`、`models:onLocalStatus` |
| `CapabilitiesPage.tsx` | 能力中心：技能（用户级/项目级、描述、路径、复制 `/skill:name`、单个开关）、**插件**（扩展文件、描述、作用域、定位、单个开关）、MCP 服务（启停开关）、**内置工具**（只列 pi 真实提供的 8 个内置工具与内置扩展的 codemode/tool_search，按 `defaultTools` + `toolOverrides` 标注已启用/已停用/默认关闭，每行带开关，并说明插件与 MCP 工具不在此列）；每张技能卡、插件行、MCP 行都有删除按钮（`ConfirmDialog` + `capabilityConfirm`，一次确认），删除后主进程回填最新快照；头部提供当前分类的总开关，与侧栏使用同一份状态 | `skills`、`plugins`、`mcp`、`tools`、`capabilities:set-enabled`、`capabilities:set-tool`、`capabilities:delete` |
| `ContextDocsPage.tsx` | 提示词设置（路由 `context`，原「上下文文档」）：三栏（系统提示词 / AGENTS.md / 工具提示词）；系统页回放当前对话的生效提示词分段（只读折叠）并可编辑用户级/项目级 SYSTEM.md、APPEND_SYSTEM.md；AGENTS 页列出全局与祖先链文档，项目外只读；工具页展示 toolsAdded 回放的工具描述与参数 Schema；支持草稿、还原、Ctrl+S 保存 | `context:list/save`、`pi.command(get_messages)`、`lib/systemPrompt.ts` |
| `SettingsPage.tsx` | 设置：外观（主题/侧栏）、对话与输入（发送键、思考过程、工具展开）、pi 运行时（命令、状态、配置目录）、面板布局、**手机接入**（开关、端口、公网通道、cloudflared 下载/选择、二维码与配对码、设备移除、安全说明）、关于与许可（版本、Electron/Chromium/Node、MIT 文本） | `settings`、`bootstrap`、`remote:*`、`remote:onStatus` |

### 5.6 样式 `src/renderer/src/styles/`

| 文件 | 职责 |
| --- | --- |
| `tokens.css` | 设计变量源：浅/深两套颜色、tint、Git/diff 色、阴影、滚动条、圆角与关键尺寸（标题栏 36、页头 46、rail 56、侧栏 276、右栏 336、底栏 236） |
| `base.css` | reset、滚动条、选择色、`.app` / `.app-body` 骨架 |
| `shell.css` | 标题栏与菜单、窗口按钮、rail、侧栏、页头、通用控件（btn/chip/kbd/seg/field/switch/spinner）、浮层与命令面板、模态、Toast、文件预览 |
| `workbench.css` | 工作台画布与布局、pane 外观与配色、消息线程与 Markdown/highlight.js 主题、思考块、工具卡与 diff、运行状态与队列、Composer、右侧面板、底部终端、扩展对话框 |
| `pages.css` | 首页、历史、模型、能力、设置、快捷键、Agent Hub 的页面级样式与响应式断点 |
| `extra.css` | 补齐组件用到但基础表未覆盖的类：启动态、工作台外壳、项目块、资源管理器、右侧面板补充、消息工具组、文件预览页脚、Hub 提示词、文本按钮/旋转/用量条、**侧栏技能与插件内联树 + 紧凑开关（`.switch.sm` / `:disabled`）+ 能力中心分类总开关**、**输入框命令面板（`.command-menu` / `.command-item` / `.command-name` / 底部说明）与技能面板空态**、**会话历史分组（`.hist-group*`）与删除确认框（`.confirm-*`）**、**上下文文档（`.ctx-*`：文档卡、编辑器、提示词分段、工具卡）**、**模型配置（`.mp-*`：Provider 卡片与默认态、服务状态与日志、模型弹窗表单、候选模型 chip）** 等 |

---

## 6. 常见改动定位

| 想改什么 | 看这里 |
| --- | --- |
| 新增一个 pi RPC 命令 | `shared/types.ts`（如需）→ `store/useApp.ts` 的 action → `piManager.command` 已通用，无需改 main |
| pi 崩了/“怎么断连了”要查原因 | `%APPDATA%/pi-studio/logs/pi-exit.log`（`piManager.writeExitDiary` 写的）；面板错误条只带最后一行 stderr，完整尾部在日志里 |
| 给某个区域加右键菜单 | 在目标元素上 `onContextMenu={(event) => openContextMenu(event, items, title)}`（`store/contextMenu.ts`）；菜单项支持图标、`hint`、`danger`、`disabled` 与 `separator`，样式在 `styles/contextmenu.css` |
| 处理新的 pi 事件 | `store/useApp.ts` → `handlePiEvent` 的 switch |
| 调整消息/工具卡渲染 | `components/workbench/MessageList.tsx`、`ToolCard.tsx` |
| 改图片渲染 / 新增图片来源 | `lib/images.ts`（地址解析与 `pi-image://` 拼接）→ `components/SmartImage.tsx`（加载与远程回退）→ `Markdown.tsx` 的 `img` / `urlTransform` 或 `ImageGrid`；主进程侧改 `main/index.ts` 的 `pi-image` 协议与 `image:remote` |
| 改主题色/尺寸 | `styles/tokens.css`（颜色与尺寸变量），必要时 `shell.css` |
| 新增页面 | `lib/view-types.ts` 的 `AppRoute` → `App.tsx` 路由 → `components/PageHeader.tsx` 的 NAV/TITLES → `components/ActivityRail.tsx` → `pages/` |
| 改侧栏项目/会话分组 | `components/Sidebar.tsx` + `store/sessions.ts`（数据） |
| 改项目/会话重命名 | `components/RenameDialog.tsx`（弹窗）+ `components/Sidebar.tsx`（入口）+ `store/useApp.ts` 的 `renameProject/renameSession` + `main/index.ts` 的 `projects:rename` / `sessions:rename` + `main/sessions.ts` 的 `appendSessionName`（未打开会话） |
| 改会话历史的分组或删除流程 | `pages/HistoryPage.tsx`（分组与确认步骤）+ `lib/confirmSpecs.tsx`（共享文案）+ `store/useApp.ts` 的 `deleteSession/deleteWorkspace` + `main/index.ts` 的 `sessions:delete*` + `components/ConfirmDialog.tsx` |
| 改会话级工具（配置存哪、如何生效、界面在哪） | `main/sessionTools.ts`（配置读写与 `--tools` 换算）+ `main/index.ts` 的 `pi:start` / `session-tools:set` + `store/useApp.ts` 的 `setSessionTools` + `components/SessionToolsPopover.tsx` + `components/Sidebar.tsx` 的会话行按钮 |
| 改技能/插件/MCP/内置工具的扫描、开关或删除 | `main/capabilities.ts`（读写 pi 配置）+ `store/useApp.ts`（`refreshCapabilities` / `setCapabilityEnabled` / `setToolEnabled` / `deleteCapability` / `setCapabilityGroup`）+ `Sidebar.tsx` / `CapabilitiesPage.tsx`（界面） |
| 改提示词设置的发现或保存 | `main/contextDocs.ts`（路径白名单/AGENTS 祖先扫描）+ `pages/ContextDocsPage.tsx` + `lib/systemPrompt.ts`（系统提示词回放） |
| 改模型配置 / 接入新 API / 调整本地模型保活 | `main/modelConfig.ts`（`models.json` 读写与探测）+ `main/piCompaction.ts`（压缩阈值写入 pi `settings.json`）+ `main/localServices.ts`（启动脚本、健康检查、自动重启、退出停止）+ `pages/ModelsPage.tsx` 与 `components/models/*`（界面）+ `main/index.ts` 的 `models:*` 与 `pi:start` |
| 改输入框的连接状态 / 一键启动本地模型 | `components/workbench/ModelHealthChip.tsx`（6 秒轮询 + 事件订阅 + 启动确认弹窗）+ `Composer.tsx`（传入当前 model 的 provider） |
| 改增强提示词的改写要求 / 超时与禁用项 | `main/promptEnhance.ts`（`SYSTEM_PROMPT`、`TIMEOUT`、`pi -p` 参数）+ `Composer.tsx` 的 `enhanceDraft`（替换草稿与防覆盖逻辑） |
| 增删输入框命令 / 调整常用与近期逻辑 | `lib/commands.ts`（命令目录、匹配打分、localStorage 使用记录）→ `Composer.tsx` 的 `runCommand`（执行分派）→ `CommandMenu.tsx`（展示） |
| 改 Git 面板 | `main/git.ts` + `RightPanel.tsx` 的 `GitTab` |
| 改手机接入 | `main/remote/*`（`index` 总控与文件/权限、`server` 白名单与 `/api/image`、`terminal` 手机 shell、`mobile.html` 单页、`devices`/`tunnel`/`images`）+ `main/index.ts` 的 `remote:*` 与 `remote:action` 请求-应答 + `preload` 的 `remote.*` + `SettingsPage.tsx` 的 `RemoteCard` |
| 改手机端图片（大小/格式/存放） | `main/remote/images.ts`（白名单、内容寻址、240 张上限）+ `server.ts` 的 `MAX_IMAGE_BYTES` / `MAX_IMAGES_TOTAL` / `parseImages` + `mobile.html` 的 `MAX_SHOTS` / `addFiles` / `readImageFile` |
| 改手机 App（Kotlin + Compose） | `android/app/src/main/java/dev/pistudio/remote/`：`app/Store.kt`（状态、事件流、发送语义）、`net/Api.kt`（接口与 SSE）、`net/SessionCache.kt`（本机会话记录：一条会话一份**追加式** jsonl，电脑上压缩掉的历史靠它继续往上翻；标识只按会话路径，旧记录的归属按消息指纹认领，**别把电脑地址写进标识**）、`ui/*.kt`（各页面与基础件）、`ui/Theme.kt`+`ui/Widgets.kt`（视觉与控件）；**「手机说连不上/一直轮询/点了没反应」这类先看** `app/Store.kt` 的 `stalledUi`/`computeStalled()`、`startWatchdog()`、`taskVisible()`、`syncLabel()` 和 `MainActivity` 的 `onStart`/`onStop`（排查三步见 `.pi-memory/topics/remote-android.md`）；版本号 `android/gradle.properties`；构建 `scripts/build-apk.mjs`；旧纯 Java 版参考 `android-legacy/java/dev/pistudio/remote/` |
| 改终端行为 | `main/terminal.ts` + `BottomPanel.tsx` |
| 改输入框的图片附件（粘贴 / 拖入 / 随消息发送） | `components/workbench/Composer.tsx`（`addImages` 上限与缩略图条、`onPaste`、`.composer` 的 drop）→ `store/useApp.ts` 的 `setDraftImages` / `sendPrompt`（`command.images = [{type:'image',data,mimeType}]`，与 `remote/index.ts` 给手机端的同一形态；带图超时 90s、失败把图放回输入框）→ 类型 `lib/view-types.ts` 的 `DraftImage` + `Pane.pendingImages`（**只在内存，不持久化**）。图片渲染复用 `ImageGrid`（`ChatMessage.images` 收 data URL） |
| 改顶部会话标签栏（切换 / 关闭） | `components/TitleBar.tsx` 的 `.titlebar-tabs` + `styles/shell.css`。**整条标题栏是 `-webkit-app-region: drag`（拖窗口），里面任何要点的元素都必须显式 `no-drag`**，否则点击被拖拽区吃掉——表现就是"标签看得到但点不动"（`.titlebar-tabs` 已加，新加控件同理） |
| 改时间回溯的自动编号 | `main/sessions.ts`：`nameForkBranches()` 按族（沿 `parentSession` 追根）补「原标题 · 回溯 N」；`parseLines()` 里的 **`named` 判定**（名字条目的时间早于本文件创建 = 继承来的，不算用户重命名）；`forkSession()` 写文件时**必须剔掉链路里的 `session_info`**，否则新分支一出生就带着源会话的名字，永远不参与编号 |
| 改窗口图标 / 托盘行为 | 图标：`resources/icon.png`（源图）→ `scripts/make-icon.py` 生成 `resources/icon.ico` 与 `resources/tray.ico` → `main/index.ts` 的 `appIconFile()`、`package.json` 的 `extraResources`；托盘：`main/tray.ts`（菜单与单击回到窗口）+ `main/index.ts`（`close` 拦截、`settings:update` 同步开关）+ `SettingsPage.tsx` 的「窗口与托盘」分区。**AUMID 与 `appId` 必须一致，且换图标后若任务栏仍是旧图，说明 Windows 按 AUMID 缓存了图标，要换新 AUMID 才刷新**。**2026-12-08 查过一轮，结论只到「已排除哪些」**：图标资源、exe 内嵌图标、快捷方式（目标/图标/AUMID 与运行时一致）、`WM_GETICON`（拿到的 16/32 就是 π）、桌面快捷方式（Shell 渲染出来是 π）**全部正确**；`SHChangeNotify`/`ie4uinit` 改不动它；**「装在非系统盘所以进不了开始菜单」这个说法被证伪**（`D:\Microsoft VS Code\Code.exe` 就在 D 盘，正常出现在「应用」里）。同目录同方法的 A/B 只证明了「我们的 exe 不会成为应用条目、`calc.exe` 会」，变量在目标 exe 的注册上：VS Code 另有 `HKCU\Software\Classes\Applications\Code.exe\DefaultIcon`，但**照抄一份给我们用后仍然没出现**（也可能是需要重启动 Application Manager/重建成索引才能看到，未验证）。**已经落地且实测有效的一半**：安装时登记 `App Paths` —— 之后开始菜单里能搜到并运行（分类是「命令」）。剩下的属于显示层，别再从图标文件查起。 |
| 调整启动数据 | `main/index.ts` 的 `bootstrap()` 与 `shared/types.ts` 的 `BootstrapData` |

---

## 7. 测试与验证辅助

- `npm run typecheck`：全量 TypeScript 检查（无 emit）。
- `npm run build`：electron-vite 产出 `out/main`、`out/preload`、`out/renderer`。
- `PI_STUDIO_SCREENSHOT=1 PI_STUDIO_SCREENSHOT_PATH=... npm start`：启动后自动截图并退出。
  - `PI_STUDIO_SCREENSHOT_DELAY`：等待渲染的毫秒数（默认 4200）。
  - `PI_STUDIO_SCREENSHOT_SCRIPT`：截图前在渲染进程执行的 JS（用于构造场景）。
  - `PI_STUDIO_SCREENSHOT_SCRIPT_WAIT`：脚本执行后的额外等待。
  - `PI_STUDIO_SCREENSHOT_ROUTES=home,history,...`：逐路由截图，输出 `<name>-<route>.png`。
- 注意：若终端环境设置了 `ELECTRON_RUN_AS_NODE=1`，需先 `env -u ELECTRON_RUN_AS_NODE` 再启动，否则 Electron 会以 Node 模式运行。
- 隔离测试：`PI_CODING_AGENT_DIR=E:/GPI/_shots/test-agent` 可让 pi / Pi Studio 读写临时 `models.json`，不影响本机真实配置。
- 本地服务链路可用一个临时 HTTP 服务验证：在 Pi Studio `settings.json` 的 `localServices` 写入测试 provider 的启动脚本，脚本里起一个返回 `/v1/models` 的 node 服务，截图脚本调用 `window.piStudio.models.startLocal(id)`，退出后确认端口已关闭、无残留进程。
- 手机接入可用隔离数据目录验证：在 `<user-data-dir>/settings.json` 写入 `remote.enabled=true`、固定端口（如 18787）、`tunnel:"off"`，以 `PI_STUDIO_REMOTE_CODE=123456` 启动后，`/health`、`/api/pair`、`/api/state`、`/api/events` 用 curl 检查；`/api/state` 未带 cookie 必须 401，配对码只能用一次。渲染层可用 `--remote-debugging-port=9222` + CDP 调用 `newChat()` 打开真实会话，再用浏览器打开 `http://127.0.0.1:<port>/#p=<code>` 验证扫码路径。
- Android 端可在本机模拟器上跑真机流程：`sdkmanager "emulator" "system-images;android-34;google_apis;x86_64"`，没有 Hyper-V 时装 AEHD（`sdkmanager "extras;google;Android_Emulator_Hypervisor_Driver"`，再以管理员执行 `silent_install.bat`；`emulator -accel-check` 输出 `AEHD (version 2.x) is installed and usable` 才算可用）。建机 `avdmanager create avd -n pistudio -k "system-images;android-34;google_apis;x86_64" -d pixel_6`，启动 `emulator -avd pistudio -no-window -gpu swiftshader_indirect -no-audio -no-boot-anim`，装包 `adb install -r android/app/build/outputs/apk/debug/app-debug.apk`（debug 也用线上那把签名密钥，否则 `install -r` 报 `INSTALL_FAILED_UPDATE_INCOMPATIBLE`）；模拟器里访问宿主机固定用 `http://10.0.2.2:<port>`。自动化点按：**键盘弹起后坐标会变**，一律 `uiautomator dump` 再按 `content-desc`/`text` 算 bounds（`grep -F` 匹配带括号的文案；`input text` 发不了中文；长按要用 `input swipe x y x+2 y+2 800`，`input tap` 不触发长按）；Git Bash 下先 `export MSYS_NO_PATHCONV=1`，否则 `/sdcard/...` 会被改写成 Windows 路径（`adb push` 的本地路径则要写 `E:/x/y.png`）。调试日志 `adb logcat -s pi-remote`。没有可用模型时，可临时在 `models.json` 加一个本地 mock provider（OpenAI 兼容 SSE）跑通流式渲染，测完删除并向 `~/.pi/agent/sessions` 清掉测试会话。
- 打包产物验证：`npm run dist` 后 `dist/win-unpacked/Pi Studio.exe` 可直接运行；用 `--user-data-dir=<临时目录>` 隔离数据、配合 `PI_STUDIO_SCREENSHOT=1` 截图确认渲染，同样要 `env -u ELECTRON_RUN_AS_NODE`。校验 `dist/win-unpacked/resources/app.asar` 是否含 `out/main/index.js`、`resources/pi-studio-remote.apk` 与 `node_modules/qrcode`（`npx asar list`）。
- 打包时的删除守卫：本机若通过 `NODE_OPTIONS` 注入 safe-delete 钩子，electron-builder 重新解压 `win-unpacked` 会被拦（`SAFE_DELETE_BULK_CONFIRM_REQUIRED`），用 `env -u NODE_OPTIONS npm run dist` 绕过；被标记删除的目录若仍有句柄占用，重启后再清理。

---

## 8. 已知限制

1. 底部终端是**行式**交互（`cmd.exe /K`），不是完整 PTY：没有光标定位、全屏 TUI、Ctrl+C 中断整行等能力；交互式程序（vim、top）不可用。
2. 会话消息依赖 pi 的 `get_messages` 与事件流；若 pi 版本改动协议字段，需要在 `normalizeMessages` 与 `handlePiEvent` 同步适配。
3. 模型可用性取决于本机 pi 配置；本机默认 `ninfer`（127.0.0.1:18200）未启动时，界面会显示重试提示与错误面板。
4. 打包走 electron-builder（`npm run dist`）产出 NSIS 安装版与 portable 免安装版；**未做代码签名**，首次运行会触发 SmartScreen「已保护你的电脑」，需「更多信息 → 仍要运行」。目前只出 Windows x64，macOS / Linux 需在对应系统上构建。安装版与开发版共用 `%APPDATA%/pi-studio`（`pinUserDataDir()` 在单实例锁之前固定 userData），升级不会丢配置与手机配对；传 `--user-data-dir` 时不干预。
5. Agent Hub 的角色是提示词预设，不含真正的多智能体编排。
6. 能力开关（单个与分类总开关）只在 pi 进程启动时读取：新建或重开对话后生效，已在运行的会话不会热更新；分类总开关通过 `--no-skills` / `--no-extensions` / `--no-mcp` 实现，不写入 pi 的单项配置。内置工具的逐项开关保存在 Pi Studio 的 `toolOverrides`，启动 pi 时转成 `--tools +name,-name`，同样不修改 pi 的 `defaultTools`；只有与 pi 解析结果不同的项才会写入，因此直接运行 pi CLI 时不受这些开关影响。
7. 上下文文档只允许保存固定白名单中的文件（用户级/项目级 SYSTEM.md、APPEND_SYSTEM.md、AGENTS.md、AGENTS.override.md、CLAUDE.md）；祖先目录的 AGENTS.md 只读。项目级 SYSTEM/APPEND 需要 pi 信任该项目后才会加载。
8. 系统提示词与工具提示词预览来自当前对话 `get_messages` 的 system 消息：需要对话已发送过消息并留下系统提示词记录；工具描述由 pi/扩展注册生成，页面只读。
9. 模型配置写入 `models.json` 后，**已在运行的 pi 进程不会热更新**：需要「重新加载对话」或新建对话才会读到新 provider / 模型（`pi:start` 时会重新读取）。模型页的「测试连接」直接请求 Base URL 的 `/models` 或本地服务健康检查地址，部分服务不支持该接口时只能确认连通性。
10. 本地服务启动脚本以 shell 运行：命令需能在系统 PATH 中找到，Windows 下通过隐藏的 `cmd.exe` 执行（`windowsHide`，不会弹出控制台窗口；若脚本内部用 `start` 主动开新窗口则无法阻止），`.ps1` 用 PowerShell（`-WindowStyle Hidden`）、`.sh` 需有 bash；脚本路径不存在会在界面上直接报错。启动输出保留最近 200 行，界面接收尾部 80 行。`pi:start` 会等待健康检查通过或 `readyTimeout` 超时（默认 60 秒）后才返回，期间界面处于启动状态。自动重启只在 Pi Studio 使用该 provider 的会话期间生效（每 10 秒检查，冷却 60 秒），退出应用时默认结束由它拉起的整个进程树。**切换模型不会触发启动脚本**；停止时会同时结束启动进程树与 Base URL 端口上的监听进程，并对端口释放做最多 3 轮确认，由外部独立启动、Pi Studio 从未跟踪的服务也能被停止按钮回收。
11. 输入框的连接状态控件只对**配置了本地服务启动脚本**的 provider 显示（`settings.json.localServices` 中有对应项）；纯远程 API provider 不显示该控件，仍通过模型配置页的「测试连接」确认连通性。状态每 6 秒探测一次健康检查地址，探测失败会显示「未连接」，但不会自动执行启动脚本——需要点击控件确认后才执行。
12. 增强提示词会启动一次性的 `pi -p` 进程并产生一次独立模型调用（不写入会话记录，不加载工具、扩展、技能、MCP 与上下文文件），因此速度取决于当前模型；本地模型未就绪时只提示先启动，不会自动拉起。结果会整段替换草稿，不提供逐句 diff 或撤销；若等待期间草稿被编辑则放弃覆盖。
13. 上下文占用以 pi 的 `get_session_stats` 为准，在助手消息结束与每轮 `turn_end` 时回读；若 provider 不在流式过程中提前上报 usage，则同一轮生成期间数值保持不变，该轮结束立刻更新。流式期间若拿到 usage 会按 pi 的 `calculateContextTokens` 口径（`totalTokens` 或 `input + output + cacheRead + cacheWrite`）每 400ms 估算一次，轮末用权威值覆盖。
14. 会话工具只覆盖 pi 的 10 个内置工具（含内置扩展的 codemode/tool_search）；插件注册的工具与 MCP 工具仍由「技能与插件」的能力开关控制，不在会话工具列表里。配置在 `pi:start` 时读取，修改后需要「重新加载对话」或下次打开会话才生效；新会话需先由 pi 创建会话文件、出现在侧栏后才能配置。会话工具记录以会话文件路径为键，手动移动/重命名 JSONL 后旧配置不会跟随。删除全部内置工具时使用 `--no-builtin-tools`，插件/自定义工具仍可用。
15. 时间回溯依赖已落盘的 JSONL 记录：正在生成的回复没有按钮；匹配键是 `message.timestamp`（刚发出、界面仍是本地乐观记录的用户消息会退回按文本匹配）。用户消息回溯到提问之前并回填原文；助手消息会把紧随其后的 `toolResult` / `context_edit` 一起保留，避免悬空工具调用。分支写在源文件同目录，header 的 `parentSession` 指向源文件，源会话不改；删除源会话不会连带删除已经创建的分支。分支标题由 `listSessions` 动态生成（「原标题 · 回溯 N」，同族按 `createdAt` 排序编号），没有 `session_info` 的历史分支也会自动补号；用户手动命名过的分支保留自己的名字。来源文件被删除或会话目录整体搬迁后，族关系只能靠 `parentSession` 字符串维持，可能重新从 1 开始编号。
16. 重命名只影响显示：项目改名写 `projects.json` 的 `name`，不重命名磁盘目录；会话改名追加 `session_info`，不改文件名、`id` 或 `cwd`。会话已打开时通过 pi 的 `set_session_name` 写入（追加到当前叶子），未打开时由主进程直接 append 到 JSONL；如果 pi 正在写同一文件（生成中改名），仍以 pi 的写入顺序为准。重命名不改变历史消息内容，也不会让回溯分支的来源关系失效。
17. 樱花每日签到必须过官网的 GeeTest：`sakuraSign.ts` 不保存账号密码，复用 `persist:sakura` 分区里的网页登录态，到点自动点「签到」（真实文案是「点击这里签到」，所以按「含『签到』的可点元素」匹配并排除「记录/统计」这类跳转）。**弹出来的是九宫格点选、不是滑块**：`remote/geetestClick.ts` 只截面板交给「models.json 里声明支持图片」的模型，只要它回答点哪几格（0–8），再用可信鼠标事件点那些格与提交（≤2 轮，答错极验会换题）。认不出才 `show()+focus()` + 系统通知请人点两下（Windows 开发态下通知经常不弹，窗口才是主路径），等 8 分钟；超时不算失败，状态留在 `waiting` 并再监视 30 分钟。**任何状态都落盘并记日期**，界面只允许用今天的文案兜底，否则显示「今天还没签到」（以前只落成功，重启后拿旧成功文案兜底会自相矛盾）。**最终成功文案末尾带这轮验证码的经过**（`· 验证码已自动识别：识别为「…」→ 第 N 格（模型，秒）` / `· 验证码由人工完成` / 没弹就什么都不加）：自动识别答对时磁盘上不留取证文件、中间那句「已自动识别」又会被成功文案覆盖，这里是不新增字段就能回答「这次是模型识的图吗」的唯一地方（2026-12-10）。落到人工前先自动留现场：`userData/sign-evidence/` 存截图与页面节点（留最近 5 组）。详见 `docs/sakura-signin.md` §13。
