# Pi Studio

Pi Studio 是一个面向 [pi](https://github.com/earendil-works/pi) 编码智能体的桌面工作台（Electron + React + TypeScript）。
它不重新实现智能体，而是通过 `pi --mode rpc` 与你**本机已配置好**的 pi 通信：模型、技能、MCP、会话记录全部复用 pi 的配置，
界面只负责把「对话 / 工具调用 / 文件 / 终端」组织成一个可长期工作的桌面环境。

界面布局与设计语言参考了 MIT 许可的开源项目 **OMP Studio**，并为本机 pi 运行时重新实现；
所有图标、品牌标识与配色均为自制或来自 lucide-react，**未使用 OMP Studio 的任何品牌素材**（见 `NOTICE`）。

![工作台](docs/workbench-light.png)

## 下载

Windows x64 的安装包与免安装版发布在 [Releases](https://github.com/AutumnRising/pi-studio/releases)：

| 文件 | 说明 |
| --- | --- |
| `Pi-Studio-Setup-*.exe` | 安装版：可选安装目录，创建桌面与开始菜单快捷方式，自带卸载程序 |
| `Pi-Studio-Portable-*.exe` | 免安装版：单文件，双击即用，不写注册表 |
| `pi-remote-*.apk` | 手机端 App：装好后扫码配对，在外网遥控电脑上的会话 |

## 功能

- **多会话工作台**：单栏 / 左右分栏 / 上下分屏 / 四宫格，会话标签页，独立模型与思考等级。
- **完整对话流**：流式文本、思考过程折叠、工具调用卡片（bash 输出、edit/write 的真实 diff）、队列消息、停止生成、上下文一键压缩。
- **消息操作**：每条用户消息与模型回复下方都有「复制」与「时间回溯」。复制走主进程剪贴板；时间回溯会在该消息处把会话分叉成新的 JSONL 并打开为新标签页——点用户消息回到提问之前（原问题填回输入框），点助手回复则连同工具结果一起保留、可直接接着往下聊，原会话完全不变。回溯出的分支会在侧栏标成「原标题 · 回溯 1 / 2 / 3」，同一来源连续回溯自动续号。
- **重命名**：项目菜单可重命名项目（只改 Pi Studio 的显示名，不动磁盘文件夹）；会话行悬停出现铅笔按钮，可给会话起名（写入会话文件，侧栏、标签页与会话历史同步）。
- **会话即项目**：侧栏按项目分组历史会话，支持运行中/已打开/历史标记；首页聚合最近项目与最近会话。
- **项目管理**：项目菜单可「归档」（仅移出侧栏，不动文件与会话，可恢复）或「删除」（两步确认后把项目文件夹与该项目的全部会话移入回收站）；单个会话悬停即可删除对应 JSONL（一次确认）。
- **会话历史**：按项目工作区（pi 的会话文件夹）分组，文件夹与单个会话都可删除；两步确认后记录移入系统回收站，项目源码文件夹不受影响。
- **上下文与用量**：当前会话 token、费用、上下文占用百分比；每轮回答（含工具结果）结束就刷新，不必等整个任务停下，流式 usage 可用时还会即时估算；每条回复下方显示 `↑` 输入、`↓` 输出、`思考 X · 回答 Y` 与 `缓存` 命中量；首页 30/90 天用量折线与热力图（来自 pi 的 JSONL 会话记录）。
- **文件浏览**：懒加载目录树、带语法信息的只读预览 / 可编辑保存。
- **能力中心**：读取用户级与项目级技能、插件（pi 扩展）、MCP 服务与内置工具清单，支持逐项启停与删除。
  「内置工具」只列 pi 真实提供的 8 个内置工具（read/bash/powershell/edit/write/grep/find/ls）与 2 个内置扩展工具（codemode/tool_search），按 `settings.json` 的 `defaultTools` 解析出当前启用状态（默认仅 read/bash/edit/write）；每个工具都有独立开关，偏差保存在 Pi Studio 设置中，启动 pi 时以 `--tools +name,-name` 传入，不改动 pi 自身的配置。
- **提示词设置**：集中查看/编辑 `SYSTEM.md`、`APPEND_SYSTEM.md`、`AGENTS.md`（含祖先目录的只读展示），并回放当前对话的系统提示词分段与工具描述；工具提示词只读。
- **技能与插件面板**：侧栏「技能与插件」原地展开「技能 / 插件 / MCP」三类，每类可继续折叠；分类总开关关闭时，子开关保留各自状态但不可操作（pi 以 `--no-skills` / `--no-extensions` / `--no-mcp` 启动）。
- **会话工具**：侧栏每个会话悬停出现扳手按钮，可为该会话单独选择 pi 的内置工具。总开关关闭时完全跟随全局工具设置；开启后逐项配置（全选 / 全不选 / 跟随默认），配置只作用于该会话，保存后点「重新加载对话」即可以新工具集重启。插件与 MCP 工具仍由能力开关控制，不受会话配置影响。
- **模型配置**：统一管理 pi 的 provider 与模型。可接入任意 OpenAI / Anthropic / Gemini 兼容 API（密钥支持字面量、`$ENV_NAME` 与 `!command`），也可添加本地模型并绑定启动脚本；本地服务离线时会自动执行脚本拉活并持续健康检查，退出 Pi Studio 时关闭由它拉起的服务。支持从 `/models` 接口拉取模型列表、逐一设置上下文窗口 / 输出上限 / 价格与能力标记，并直接切换默认模型。
- **扩展协议**：支持 pi 扩展的 `select / confirm / input / editor` 请求，在会话内以对话框形式应答。
- **输入框命令与技能**：`@` 打开技能面板（只列已启用技能，选中插入 `/skill:名称`），`/` 打开命令面板（常用 / 近期 / 全部，按输入字母实时筛选，↑↓ + Enter 执行），旁边还有一键「重新加载对话」按钮（重启 pi 会话并重载技能、插件与 MCP）。
- **增强提示词**：输入框右下角的星形按钮会用当前模型把草稿改写为更具体、可执行的提示词（补足目标、上下文、约束与验收标准），成功后替换草稿并把光标放到末尾；改写期间继续编辑草稿时不会覆盖新内容。
- **命令面板与快捷键**：`Ctrl+K` 搜索命令、页面与项目；完整快捷键说明在应用内 `Ctrl+/`。
- **托盘驻留（可选）**：设置 →「窗口与托盘」可开启「关闭窗口时收进托盘」。开启后点关闭只隐藏窗口，正在跑的会话、手机接入与樱花签到都不中断；单击托盘图标回到主界面，右键托盘图标可真正退出。默认关闭，关闭窗口即退出。

| 首页 | 空工作台 |
| --- | --- |
| ![首页](docs/home.png) | ![空工作台](docs/empty.png) |

### 输入框：@ 技能与 / 命令

`@` 调用技能，`/` 调用指令：命令面板把常用命令、近期命令与全部命令分段列出，输入字母即时过滤；旁边的刷新按钮可重新加载当前对话。

| 命令面板 | 技能面板 |
| --- | --- |
| ![命令面板](docs/command-menu.png) | ![技能面板](docs/skill-menu.png) |

### 增强提示词

输入框右下角、模型名左侧的星形按钮会把当前草稿交给**当前模型**改写：保留原意与事实，补足目标、上下文、约束、输出格式与验收标准，只返回改写后的正文。

- 草稿为空时提示先输入内容；改写中按钮转圈并禁用，避免重复调用。
- 成功后在原位置替换草稿（光标移到末尾），并提示「提示词已增强」。
- 若等待期间你继续修改了草稿，结果不会覆盖新内容。
- 改写通过一次性的 `pi -p` 进程完成：不加载工具、扩展、技能、MCP 与上下文文件，也不写入会话记录，只消耗一次模型调用。
- 本地模型未启动时会直接提示「连接模型服务失败」，不会自动拉起服务（可点旁边的连接状态手动启动）。

![增强提示词](docs/enhance-prompt.png)

### 消息操作：复制与时间回溯

每条用户消息与 Pi 的回复下方都有两个小按钮：

- **复制**：把这条消息的正文写入系统剪贴板（走主进程，不依赖浏览器剪贴板权限）。
- **时间回溯**：在这条消息处分叉出一个新会话并打开，原会话与源 JSONL 完全不变。
  - 点**用户消息**：新会话截止到这条提问之前，原问题自动填回输入框，改完即可重新发送。
  - 点**助手回复**：新会话包含这条回复及其工具调用结果，可以直接接着往下聊，适合换一个方向重试。
  - 新分支与源文件同目录，header 记录 `parentSession`；标签页与侧栏使用同一个名字「原标题 · 回溯 N」。
  - 同一来源的分支按创建时间自动续号（删掉某个分支后其余会顺延）；给源会话改名后，未单独命名的分支会跟着换成新名字。
  - 想给某个分支起独立名字，用侧栏的「重命名会话」即可，它不会再被自动编号覆盖。

![时间回溯](docs/time-travel.png)

### 右键菜单

侧栏、消息、历史与模型页里的小按钮不容易点，常用操作都可以右键呼出菜单。菜单位置会自动避开窗口边缘；支持 ↑↓ 选择、Enter 执行、Esc 或点击别处关闭。

- **项目行**：在此项目新建对话、重命名项目、在文件管理器中打开、复制项目路径、归档、删除项目。
- **会话行**：重命名会话、会话工具（右侧显示「跟随默认」或已配置数量）、复制会话文件路径、在文件夹中显示、删除会话。
- **消息**：复制全文；选中一段文字后右键会多出「复制选中文字（N 字）」；时间回溯。
- **会话历史卡片**：继续该会话、重命名、在文件管理器中显示、复制会话路径、删除记录。
- **资源管理器节点**：打开（目录为展开/收起）、在文件管理器中显示、复制完整路径、刷新此目录。
- **模型 Provider 卡片**：编辑、测试连接、添加模型、复制 Base URL / Provider ID、删除（内置 provider 为「移除覆盖」）。

### 重命名项目与会话

- **项目**：点项目行右侧的 `···` → 「重命名项目…」。只改 Pi Studio 里显示的名称，磁盘文件夹、会话路径与 `cwd` 都不变；已打开的标签页会同步显示新名字。
- **会话**：鼠标移到会话行，点铅笔按钮打开命名弹窗。改名会作为 `session_info` 写入该会话的 JSONL（与 pi 自己的重命名格式一致）：会话已打开时交给 pi 追加，未打开时直接写文件，两种情况下侧栏、标签页、首页最近会话与会话历史都会立即更新。
- 弹窗里 Enter 保存、Esc 取消；名称两端空白会被去掉，空名称无法保存。

![重命名项目与会话](docs/rename.png)

### 模型配置

「模型配置」页分三个页签：**Provider**（服务商卡片）、**模型**（跨 provider 的模型总表与搜索）、**配置文件**（`models.json` 原文核对）。

- **接入远程 API**：填入 Provider ID、Base URL、API 类型与密钥即可。密钥按 pi 的写法保存（字面量、`$ENV_NAME` 或 `!command`），Pi Studio 只写 `models.json`，不额外落盘密钥。内置 DeepSeek / OpenAI / Anthropic / Ollama / llama.cpp 模板，保存前可「测试连接」。
- **DeepSeek 官方模型**：选「DeepSeek 官方」模板会带入 ID `deepseek`、`https://api.deepseek.com` 与 `openai-completions`，只需粘贴 [DeepSeek 开放平台](https://platform.deepseek.com) 的 API Key。保存后 pi 内置的 `deepseek-flash`（V4.1 Flash，1M 上下文 / 384K 输出 / 图片输入 / 思考模式）与 `deepseek-v4-pro` 会直接出现在该 Provider 下，无需手抄模型参数；已开着的会话点「重新加载对话」即可切换。
- **添加本地模型**：在 Provider 表单里打开「本地模型服务」，填写启动脚本（支持 `.bat` / `.cmd` / `.ps1` / `.sh`、可执行文件或完整命令行）、工作目录、健康检查地址与就绪超时。启动脚本保存在 Pi Studio 的 `settings.json`，**不写入 pi 的模型配置**。
- **自动保活**：启用「离线时自动启动」后，新建或打开对话时会先检查服务；离线就在后台执行启动脚本并轮询健康检查。使用期间每 10 秒复查一次，掉线会按冷却时间自动重启。**切换模型只切换会话内的模型，不会启动本地服务**；需要时点输入框旁的连接状态控件手动启动。服务状态、PID 与最近日志直接显示在 Provider 卡片上。
- **无窗口执行 + 启动输出**：启动脚本通过隐藏的 `cmd.exe` 运行（`windowsHide`，不会弹出命令行窗口），实际执行的完整命令与 stdout/stderr 会显示在卡片下方的「启动输出」区域，实时滚动、可一键复制；停止后保留最后一次输出，便于对照退出原因。
- **退出即停**：默认「退出时停止服务」，关闭 Pi Studio 会结束启动脚本拉起的整个进程树；也可配置停止脚本，或关闭该选项保留服务。停止时先结束启动进程树，再清理监听该端口的进程（启动脚本用 `start` 派生出独立进程时也能回收），完成后会重新做健康检查，端口仍在响应会明确提示停止失败，不会假报成功。关闭某个 Provider 的「本地模型服务」开关或删除 Provider 时，同样会先停掉它已拉起的进程，避免留下无人管理的服务。
- **输入框连接状态**：当前模型来自本地 Provider 时，模型名旁显示「已连接」（绿）或「未连接」（红）；未连接时点击该状态即可确认执行启动脚本，启动成功后自动变为已连接，状态每 6 秒复查一次。
- **模型参数**：每个模型可设置上下文窗口、最大输出、输入/输出价格、是否支持 reasoning 与图片输入；「从 API 读取模型列表」会调用 `/models` 并把候选模型列出来，点选即可填入，省去手抄 model id。
- **本地模型调优**：编辑模型时还可以设置**自动压缩阈值**（压缩余量 `reserveTokens` 与保留最近 `keepRecentTokens`，写入 pi 的 `settings.json` → `compaction.modelOverrides`，留空跟随全局）、**采样参数**（`temperature` / `top_p` / `top_k` / `min_p`，只对 OpenAI 兼容 API 生效，留空不发送）与**图片预处理**（最大宽高、体积、JPEG 质量，写入 `inputLimits.images.resize`）。上下文窗口减压缩余量就是本模型的压缩触发点，表单里会实时算出；小上下文本地模型（如 32K）建议把余量降到 4K–8K，否则默认 16K 余量会让压缩点过早到来。

![模型配置](docs/models.png)

### 技能与插件面板

侧栏「技能与插件」原地展开为「技能 / 插件 / MCP」三类：每类可继续折叠、带分类总开关，每个条目还有独立开关。
关闭分类总开关不会改动子开关状态，只是让它们在当前分类下不可操作（pi 以 `--no-skills` / `--no-extensions` / `--no-mcp` 启动）。

能力中心里每个技能、插件与 MCP 服务都带删除按钮：技能删除整个技能目录、插件删除扩展文件或目录（均移入系统回收站，
并清理 `settings.json` 中对应的失效覆盖项），MCP 只从 `mcp.json` 移除该条目、不动其它服务。删除均只需一次确认。

![技能与插件](docs/capabilities.png)

### 会话工具

每个会话可以有自己的一套内置工具，不必为了一个只读排查的会话给所有会话打开 `grep`、`find` 或 `bash`。

- 鼠标移到侧栏的会话行，点右侧扳手打开「会话工具」。总开关关闭时该会话**完全跟随全局默认**（不保留任何会话记录）。
- 开启后可逐个选择 pi 的 10 个内置工具（read / write / edit / bash / powershell / grep / find / ls / codemode / tool_search），并支持「全选」「全不选」「跟随默认」。已启用自定义工具的会话会常驻紫色扳手，方便一眼识别。
- 配置保存在 Pi Studio 的 `settings.json.sessionTools`，以会话文件路径为键；只保存「开启」的会话，关闭即删除记录。删除会话、会话文件夹或项目时会同步清理。
- 生效方式是 `pi:start` 时以 pi 自身的 `defaultTools` 为基准换算成 `--tools +name,-name`，只增减内置工具，**不会误伤插件与 MCP 工具**；选择为空时使用 `--no-builtin-tools`。
- 修改后点面板里的「重新加载对话」让该会话的 pi 进程重启并应用；会话未打开时下次打开生效。生成过程中按钮禁用，避免打断回答。

![会话工具](docs/session-tools.png)

### 提示词设置

「提示词设置」页面（原「上下文文档」）把 pi 自动注入会话的文本集中起来：

- **系统提示词**：编辑用户级 / 项目级 `SYSTEM.md` 与 `APPEND_SYSTEM.md`，并回放当前对话实际生效的分段（基础人设、工具清单、规则、项目上下文、技能索引等）。
- **AGENTS.md**：全局、仓库根到项目目录的 `AGENTS.md` / `AGENTS.override.md` / `CLAUDE.md` 都会列出；项目外的祖先文件只读，避免误改。
- **工具提示词**：从当前会话的 `toolsAdded` / `toolsRemoved` 回放工具描述与参数 Schema，只读；需要补充规则时编辑 `APPEND_SYSTEM.md`。

系统提示词与 AGENTS 文档支持草稿、还原、`Ctrl+S` 保存；保存写入真实文件，已打开的对话需要重新加载（或新建对话）才会采用新内容。

### 会话历史

会话历史页按项目工作区（对应 pi 的会话文件夹）分组：组头显示名称、会话数与路径，可一键删除该工作区的全部会话记录；
单条会话卡片也有删除按钮。删除单个会话一次确认即可，删除会话文件夹需要两步确认；删除的记录会移入系统回收站，
**不会删除项目源码文件夹**。侧栏的删除会话 / 删除项目 / 归档复用同一套主题化确认弹窗与文案。

![会话历史](docs/history.png)

### 手机接入（远程遥控）

「设置 → 手机接入」可以把电脑上正在跑的对话接到手机浏览器里，出门在外用 4G/5G 也能继续。它不是把 Pi Studio 搬到手机上，手机只是遥控器：`pi`、工具、文件与 shell 始终只在你的电脑上。

- **配对**：开启后生成二维码与 8 位配对码，手机扫码（或手动输入）即完成配对；配对码 10 分钟有效、用一次就换新，已配对设备可在设置页单独移除。设备名按 UA 显示为「Android SM-S9180 · Chrome」这类形式（早期版本存的是 `navigator.platform`，会显示成 `Linux aarch64`，手机刷新页面后自动纠正）；同一台手机重新配对会复用原记录并换发 token，不会在设备列表里越堆越多。
- **公网通道**：推荐**樱花 frp**（`natfrp.com`，免费隧道够用）——它给固定地址，电脑重启、隧道重连都不变，App 记住一次就能一直用；走 TCP 直连也不缓冲 SSE，手机端能真正看到流式输出。界面里选「樱花 frp（推荐，地址固定）」后填访问密钥（16 或 32 位）再挑一条隧道即可，frpc 由应用托管，退出时连带结束进程树。**免费隧道多为 TCP 类型、只转发明文 http**：应用给出的地址直接就是 `http://节点:端口`，扫码即连；只有手动填了 https 地址才会先弹一次证书确认，那时选「改用 http 重试」即可。其余通道：Cloudflare 快速隧道（免账号免域名，但地址每次重启都变，且会把 SSE 缓冲成整段结束）、Cloudflare 固定隧道（自有域名）、ngrok 免费固定域名，或自建 frp / Tailscale 填进「手动地址」。服务只监听回环地址，不会在局域网里裸奔。
- **装成 Android App**：`npm run android` 用本机已有的 JDK 与 Android SDK（build-tools 34+、platform 34）直接产出 `dist-android/pi-remote-2.0.4.apk`，不需要 Gradle 或 Android Studio；同一个文件会同步到 `resources/pi-studio-remote.apk`，手机浏览器打开公网地址后即可下载安装。2.0 起是原生界面（纯 Java + 系统控件，无 AndroidX）：连接页填地址 + 8 位配对码，也能从相册识别二维码；配对凭据保存在 App 本地，地址不变就一直有效。从 1.x 的 WebView 版升级需要重新配对一次。
- **App 里能做什么**：底部三个页签——「对话」列出电脑上已打开的会话，点「新建对话」选项目即可开新会话；「历史」按项目分组浏览 pi 的历史会话并支持搜索，点开会在电脑上作为 pane 打开；「我的」看设备与连接状态、重新配对或断开。对话页支持流式输出、工具 chip、思考过程折叠、Markdown 渲染、发图、停止生成，以及扩展的确认/选择/输入请求；长按消息可复制。生成期间输入框右侧会换成「停止」按钮——模型重试、工具执行这些阶段同样可停，停下后可以立刻补一句说明再发。
- **发图片**：输入框左侧的图片按钮可以从相册或相机选图（一次最多 4 张，单张 8MB、总计 16MB 以内），发送前可以预览并逐张移除；图片会随消息一起交给电脑上的 agent（走 pi 的 `prompt.images`，按模型配置自动缩放），对话里点缩略图可看大图。agent 读图类工具产出的图片也会以缩略图出现在消息流里。
- **图片存放**：图片按内容哈希存在 `userData/remote-images/`，同一张图只落盘一份，只保留最近 240 张；消息里只带 `/api/image/<哈希>` 引用，轮询时不会重复传输 base64。该地址同样要求设备 cookie，未配对直接 401。
- **手机上不能做什么**：读写文件、开终端、改设置。需要这些操作时回电脑上做。
- **安全边界**：设备 token 只保存 sha256；接口是白名单（`state` / `library` / `open` / `new` / `events` / `live` / `messages` / `prompt` / `abort` / `ui` / `image`），没有通用 RPC 通道；手机只能打开 pi 会话目录里真实存在的记录，新建对话只接受项目列表里的 id；图片只接受 JPG/PNG/WebP/GIF（不收 SVG，避免脚本注入），文件名由服务端按内容哈希生成，手机无法指定路径；配对失败按 IP 限流，设备被移除后立即断开。
- **弱网与代理**：Cloudflare 快速隧道会把 SSE 响应缓冲到整段结束，手机端因此在 2 秒内自动退回轮询（`state` + `live` + `messages`），SSE 正常时则拉长到 12 秒对账；重连或切回前台会立即同步一次。

限制：电脑必须保持运行且不休眠；打开历史会话/新建对话会在电脑上真的开一个 pane，桌面正在使用时会被切过去。公网通道里只有樱花 frp、Cloudflare 固定隧道、ngrok 和手动填的地址是**固定**的，App 配一次即可；Cloudflare 快速隧道每次重启都换新域名，手机需要重新填。

## 环境要求

- Node.js 22+（开发时使用 26.x）
- 已安装并配置好的 pi：`pi --version` 可用，且 `~/.pi/agent` 下有可用的 provider / 模型
- Windows / macOS / Linux（当前主要在 Windows 上验证）

## 运行

```bash
npm install
npm run dev        # 开发模式（热更新）
npm run build      # 构建到 out/
npm start          # 预览构建产物
npm run typecheck  # 类型检查
npm run android    # 打包手机端 APK（需要 JDK + Android SDK）
npm run dist       # 打包桌面版：NSIS 安装包 + 免安装单文件（产物在 dist/）
```

> **提示**：如果终端里设置了 `ELECTRON_RUN_AS_NODE=1`（某些 Node/工具链会设置），Electron 会以 Node 模式启动而无法开窗。
> 此时使用 `env -u ELECTRON_RUN_AS_NODE npm run dev`（Git Bash）或先 `set ELECTRON_RUN_AS_NODE=`（cmd）。

## 打包发布

```bash
npm run dist      # 安装版 + 免安装版，产物在 dist/
npm run dist:dir  # 只解包成 dist/win-unpacked，用来排查"打包后才有"的问题
```

| 产物 | 说明 |
| --- | --- |
| `dist/Pi-Studio-Setup-0.1.3.exe` | NSIS 安装器：可选安装目录、桌面与开始菜单快捷方式、自带卸载程序 |
| `dist/Pi-Studio-Portable-0.1.3.exe` | 单文件免安装版，双击即用，不写注册表 |

几个必须知道的点：

- **数据目录固定**：安装版与开发版共用 `%APPDATA%/pi-studio`。主进程在拿单实例锁之前把 userData 固定回 `pi-studio`，否则 productName 变成「Pi Studio」会让老配置、会话记录、手机配对全部"消失"。传 `--user-data-dir` 时不干预（自动化测试用）。
- **依赖划分**：只有 `qrcode` 留在 `dependencies`（主进程被 externalize），其余前端库都在 `devDependencies`，由 vite 打进渲染包。放错会让 `app.asar` 从 3.8 MB 涨到 42 MB。
- **图标**：`build/icon.ico` 是 9 档尺寸的成品，改了 `resources/icon.png` 后要重跑 `python scripts/make-icon.py`（同时生成窗口用的 `resources/icon.ico` 和托盘用的 `resources/tray.ico`）。本机有 `node_modules/electron/dist` 时构建会直接拷它（免去联网解包），这时 electron-builder 不替换 exe 图标，所以 exe 图标由 `scripts/after-pack.cjs` 用 resedit 写回；Windows 的任务栏图标按 AUMID 缓存，换图标后若仍显示旧图，需要把 `appId` 与 `setAppUserModelId` 一起换成新值。
- **构建配置在 `electron-builder.config.cjs`**（不在 `package.json` 里）：`electronDist` 只在 `node_modules/electron/dist/electron.exe` 存在时才生效，CI 上没有该目录就走正常下载，不会再报 `The specified electronDist does not exist`。因为 `.cjs` 不会被自动发现，脚本与工作流都显式带 `--config electron-builder.config.cjs`。
- **托盘**：设置 →「窗口与托盘」可开启「关闭窗口时收进托盘」（默认关闭）。开启后窗口 `close` 只隐藏，pi 会话、手机接入与樱花签到继续运行；托盘菜单只有「打开 / 退出」，单击图标回到主界面。
- **手机端 APK**：`resources/pi-studio-remote.apk` 由 `npm run android` 生成，已入库（约 354 KB），CI 才能打出带「下载手机 App」入口的安装包。重新构建会改写这个文件，提交时留意 diff。`android/keystore/` 是签名密钥，**不进仓库**，换机器构建前要先拷回去。
- 目前只出 Windows x64（`electronLanguages` 裁到 `zh-CN` / `en-US`）；macOS / Linux 需在对应系统上执行 `electron-builder --mac` / `--linux`。

对外发布只需推标签，构建与发 Release 都在 CI 完成：

```bash
git tag v0.1.3
git push origin --tags
```

## 配置

Pi Studio 自身只保存两类数据（位于 Electron userData 目录）：

- `settings.json`：主题、发送键、是否展开思考/工具、面板状态、pi 命令路径，技能/插件/MCP 三个分类总开关，逐工具开关偏差（`toolOverrides`），本地模型的启动脚本、健康检查与自动保活配置（`localServices`），按会话文件路径保存的工具配置（`sessionTools`），以及手机接入配置（`remote`：开关、端口、公网通道）
- `projects.json`：项目列表（路径、名称、最近打开时间）
- `remote-devices.json`：已配对的手机（设备名、token 哈希、最近活跃时间）
- `bin/cloudflared.exe`：在界面里下载的隧道客户端（Windows / Linux）

其余全部读取自 pi：

| 内容 | 位置 |
| --- | --- |
| 会话记录 | `~/.pi/agent/sessions/--<cwd>--/<timestamp>_<id>.jsonl` |
| 模型与 provider | `~/.pi/agent/models.json` |
| 默认模型/思考等级 | `~/.pi/agent/settings.json` |
| 技能 | `~/.pi/agent/skills`、`~/.agents/skills`、项目内 `.pi/skills`、`.agents/skills` |
| 插件（扩展） | `~/.pi/agent/extensions`、项目内 `.pi/extensions` |
| MCP | `~/.pi/agent/mcp.json`、项目内 `.pi/mcp.json` |

单项开关会写回 pi 的配置：技能/插件在对应 `settings.json` 的 `skills` / `extensions` 数组中增删 `-绝对路径` 覆盖项（其余配置原样保留），MCP 则写 `mcp.json` 的 `enabled`。开关在 pi 启动时读取，**新建或重开对话后生效**。

模型配置页写入 `models.json` 前会自动备份为 `models.json.bak`，并保留文件内 Pi Studio 不认识的字段；工具开关以 `--tools +name,-name` 在启动时传给 pi，不修改 pi 的 `defaultTools`。

可用 `PI_CODING_AGENT_DIR` 覆盖配置目录（与 pi 一致）。

## 快捷键

| 操作 | 快捷键 |
| --- | --- |
| 新建对话 / 打开项目 | `Ctrl+N` / `Ctrl+O` |
| 命令面板 | `Ctrl+K` |
| 右侧面板 / 侧边栏 | `Ctrl+B` / `Ctrl+Shift+B` |
| 底部终端 | `Ctrl+J` |
| 设置 / 快捷键说明 | `Ctrl+,` / `Ctrl+/` |
| 发送 / 换行 | `Enter` / `Shift+Enter`（可在设置中改为 `Ctrl+Enter` 发送） |
| 停止生成 | `Esc` |

## 结构

```
src/main       窗口、pi RPC 子进程、文件/Git/终端、IPC
src/preload    window.piStudio API
src/shared     IPC 与数据类型契约
src/renderer   React 界面（壳层 / 工作台 / 次级页面 / 样式）
```

逐文件说明见 [`PROJECT_FILES.md`](PROJECT_FILES.md)。

## 许可

MIT。第三方归属与素材声明见 [`NOTICE`](NOTICE)。
