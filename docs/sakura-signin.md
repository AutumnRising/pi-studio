# 樱花每日签到 · 技术交接

> 范围：`src/main/remote/sakuraSign.ts` 及其在 `remote/index.ts`、`SettingsPage.tsx` 中的接线。
> 阅读前提：知道 Pi Studio 是 Electron 主进程 + React 渲染进程，IPC 契约在 `src/shared/types.ts`。

---

## 1. 一句话结论

签到**必须**过极验（GeeTest）验证码，所以不存账号密码：
**用一个长期保留 cookie 的隐藏窗口，到点自动打开官网、自动点「签到」；弹出来的九宫格点选题由本机模型识图（只回答"点哪几格"），程序用可信鼠标事件点那些格并提交；认不出才把窗口闪到人面前 + 发系统通知。**

> ⚠️ 本文件 2026-12-08 之前写的地方凡提到"**滑块**"都是错的——实测是**九宫格点选**（「请选中下图中所有的：<目标小图>」，题目是图片）。见 §13。

因此它的可靠性上限不是"无人值守 100% 成功"，而是"**绝不静默失败**"——要么签上，要么界面上写清楚卡在哪一步、需要人做什么。

---

## 2. 为什么不能纯 API

| 尝试 | 结果 |
|---|---|
| `POST /cgi/v4/user/sign` | 服务端要求 `validate` 参数（GeeTest 产物），缺失直接拒 |
| `GET /cgi/v4/user/sign?gt` | 只下发 `gt` / `challenge`，不返回签到结果 |
| 用访问密钥（`Authorization: Bearer`）调 `api.natfrp.com/v4/user/info` | **能读状态**（`sign.signed/days/traffic/last`），但**不能签到** |
| `GET/POST api.natfrp.com/v4/user/sign` | 接口**存在**，但回 `{"code":401,"msg":"当前接口仅支持 SESSION 鉴权"}`；把网页的 `PHPSESSID` 一起带上仍然被拒 → **这条路是死的**，代码里不再试（2026-12-08 实测） |

结论：**访问密钥只用于"查"，网页登录态才用于"签"**。这两套凭据互相独立，配置里也分开存：

- `remote.sakuraToken` —— 访问密钥，用于 API 探测、拉账号/隧道信息。
- `persist:sakura` 分区里的 cookie —— 网页登录态，用于真正签到。

---

## 3. 文件与调用链

```
渲染进程 SettingsPage.tsx
  ├─ 开关 / 时间框  → remote.update({ sakuraSignin, sakuraSigninAt })
  ├─ 「登录樱花」    → IPC remote:sakura-login   → RemoteManager.openSakuraLogin()
  ├─ 「立即签到」    → IPC remote:sakura-checkin → RemoteManager.sakuraCheckin()
  └─ 订阅 remote:sakura 推送 → setSakuraPanel()

主进程 RemoteManager（src/main/remote/index.ts）
  ├─ new SakuraSign({ onChange })        // 状态变化 → 推送 + 落盘
  ├─ init(): sign.setRunner(runScheduledCheckin)
  │          sign.schedule(enabled, at)
  └─ update(): signChanged → sign.schedule(...)   // 改开关/时间只重排，不重启隧道

SakuraSign（src/main/remote/sakuraSign.ts）
  ├─ 调度：planNext / armKick / tick（30s 兜底）
  ├─ 执行：checkin({ interactive })
  │    ├─ ensureWindow(partition: 'persist:sakura')
  │    ├─ loadUserPage → readInfo（页面内 fetch /cgi/v4/user/info）
  │    ├─ CLICK_SIGN（含「签到」的可点元素，排除「记录/统计/说明…」这类跳转）
  │    ├─ waitFor(signed) 4s / 1.5s —— 没成说明要验证码
  │    ├─ solveGeetestClick（≤2 轮，见 §13）→ 成了就 finish
  │    ├─ captureEvidence（截图 + 页面节点 → userData/sign-evidence/，留最近 5 组）
  │    ├─ waitFor(signed) 8 分钟（等人）
  │    └─ 超时 → startWatch 30 分钟
  └─ 状态：emit(patch) → hooks.onChange

GeetestClick（src/main/remote/geetestClick.ts）—— 极验九宫格点选的自动解答
  ├─ 读 .geetest_item × 9 与 .geetest_commit 的矩形（不是九宫格就直接放弃，不猜）
  ├─ capturePage(面板矩形) 只截验证码那一块
  ├─ modelConfig.listVisionModels() 逐个试「声明支持图片」的模型 → 要 {"target","cells":[0-8]}
  └─ webContents.debugger 的 CDP Input.dispatchMouseEvent 点格心与提交（退路 sendInputEvent）
```

类型契约（`src/shared/types.ts`）：

- `SakuraSignStatus` —— 签到状态机 + 三个时间戳（`lastAt` / `lastTryAt` / `nextRunAt`）。
- `SakuraPanel` —— 设置页一次性拿全（账号、隧道、`sign`、frpc 就位情况）。
- `RemoteConfig.sakuraSignin*` —— 4 个持久化字段（开关、时间、上次成功、上次尝试、结果文案）。

IPC 通道：

| 通道 | 方向 | 说明 |
|---|---|---|
| `remote:sakura-status` | invoke | `refresh !== false` 时先刷一次账号 API；传 `false` 只读内存态 |
| `remote:sakura-tunnels` | invoke | 强制刷新并只回隧道列表 |
| `remote:sakura-login` | invoke | 打开登录窗口 |
| `remote:sakura-checkin` | invoke | **立即返回**，进度靠推送 |
| `remote:sakura` | main → renderer | 状态变化推送，payload 是完整 `SakuraPanel` |

> 注意 `remote:sakura-status` 的参数是「是否刷新」，不是「是否使用缓存」，容易看反。

---

## 4. 调度模型

### 4.1 双定时器

| 定时器 | 周期 | 作用 |
|---|---|---|
| `kick`（`setTimeout`） | 一次性，精确到 `nextAt` | 主路径，准点触发 |
| `timer`（`setInterval`） | 30 秒 | 兜底：休眠唤醒、改系统时间、`setTimeout` 漂移 |

`armKick()` 每次 `setNext()` 都重排；`tick()` 发现"还没到点"就重新 `armKick()`，发现"已经跑过"就重新 `planNext()`。两个定时器都只调 `tick()`，`tick()` 内部用 `runDay` 去重，所以重复触发是安全的。

### 4.2 `planNext()` 的四条分支

```ts
if (!enabled)                       → nextAt = 0（界面隐藏"下次执行"）
else if (今天的目标时刻已过 && runDay !== 今天) → nextAt = now + 8s   // 启动/唤醒补签
else if (今天的目标时刻已过 && runDay === 今天) → 目标推到明天
else                                → nextAt = 今天目标时刻 + 抖动
     最终 nextAt = max(now + 20s, ...)   // 防止立刻触发把自己打爆
```

- **抖动** `0–3 分钟`，按"目标日期"缓存（`jitterDay`），同一天多次调用不会变。
- **为什么是 8 秒**：`init()` 里主窗口还没渲染完，太快弹窗会打断启动；8 秒足够，又不至于让人等。
- **为什么用 30 秒轮询兜底而不是长 `setTimeout`**：笔记本合盖休眠后 `setTimeout` 不补偿，`setInterval` 醒来会立刻补一拍，配合 `planNext` 的补签分支正好把漏掉的当天补上。

### 4.3 去重与"先记账再执行"

```ts
// tick()
const day = dayKey(new Date(this.nextAt))
if (this.runDay === day) { this.planNext(); return }   // 今天已跑
this.runDay = day          // 先记账
this.planNext()            // 再排下一次
await this.runner()        // 最后才执行（可能几分钟）
```

必须按这个顺序：签到可能卡在等滑块上 8 分钟，如果先 `await` 再记账，这 8 分钟里 ticker 每一拍都会再进一次。

`runDay` **只在内存**，重启会丢——这是有意的：重启后如果今天还没签，应该补。代价是同一天重启两次会跑两次，第二次被 API 的 `signed:true` 拦下，只多一次请求。

---

## 5. 状态机

```
idle ──checkin──▶ running ──┬─▶ done        已签（含"今天已经签过"）
                            ├─▶ waiting     需要人：未登录 / 要拖滑块 / 找不到按钮
                            └─▶ error       加载失败、登录超时等硬错误
waiting ──人拖完，waitFor/startWatch 捕获──▶ done
```

| 状态 | 界面表现 | 是否终态 |
|---|---|---|
| `idle` | 「尚未签到」/ 未登录提示 | 否 |
| `running` | 「正在签到…」 | 否（可能持续几分钟） |
| `waiting` | 琥珀色，显示 `message`（"需要完成验证码…"） | 否，人一动就转 `done` |
| `done` | 绿色成功文案 + 连续天数 | 是（次日重来） |
| `error` | 红色 `message` | 是（需手动重试） |

关键点：**超时不算 error**。8 分钟没人拖，状态留在 `waiting` 并启动 30 分钟监视器——用户晚点回来拖完，照样记 `done`。这是"绝不静默失败"的具体落点。

---

## 6. 页面操作细节（最容易踩坑的部分）

### 6.1 窗口

- 单例复用：`this.win`，分区固定 `persist:sakura`。第一次 `show=true`（用户点登录），定时任务 `show=false`（隐藏创建）。
- `setWindowOpenHandler`：登录会跳 `openid.13a.com`，**同窗口内导航**，返回 `deny`。否则弹新窗，`this.win` 就指向一个空壳。
- `safeLoad` 把 `ERR_ABORTED` 当正常：未登录访问 `/user/` 会 302 到登录页，Electron 视作导航中断。
- 加载上限 25 秒，超时主动 `webContents.stop()` 并抛"页面加载超时，请检查网络或代理"。

### 6.2 读状态

```js
// READ_INFO：页面内同源请求，带 cookie
fetch('/cgi/v4/user/info', { credentials: 'include', headers: { accept: 'application/json' } })
```

`readInfo()` 有前置判断：**当前 URL 必须以 `https://www.natfrp.com/` 开头**，否则返回 `not-on-site`。原因是在 `openid.13a.com` 上执行同源 fetch 会打到登录站，拿到 404 或 HTML，误判成"未登录"。

`loadUserPage()` 固定等 1800ms：这是 SPA，首屏渲染后才发 `/cgi` 请求，不等会读到空数据。

### 6.3 点签到

```js
const wanted = ['立即签到', '签到', '每日签到', '点击签到', '签到领流量']
// 只匹配 textContent 完全等于白名单的 button/a/[role=button]，且 !disabled
```

**必须精确匹配**：页面上还有「签到记录」「签到规则」这类只做跳转的元素，`includes` 会点错。

返回 `clicked:xxx` 或 `no-button`，后者会走"请手动点一下"的分支，同时仍然等 8 分钟。

### 6.4 等人

- `waitFor(test, timeout)`：2.5 秒一轮，每轮 `readInfo`；窗口被销毁立即返回 `false`。
- 调用点三处：等登录（8 分钟）、点完等结果（4 秒 / 1.5 秒，只为吃掉请求延迟）、等滑块（8 分钟）。
- `callAttention()`：`show()` + `focus()` + `flashFrame(true)` + 系统 `Notification`。
  **Windows 开发态下 `Notification` 经常不弹**，所以 `show()+focus()` 才是主路径，通知只是补充。
- `startWatch()`：超时后用 60 秒间隔再盯 30 分钟，命中 `signed` 就 `finish()` 并 `hide()`。
- `raiseWindow()`：`busy` 期间用户又点「立即签到」，不重入流程，只把窗口提到前面并停掉闪烁。

---

## 7. 持久化与合并

`onChange` 里做两件事（都在 `RemoteManager` 构造时注入）：

```ts
// 1) 成功落盘：state=done 且 lastAt 变化
sakuraSigninLast = status.lastAt
sakuraSigninResult = status.message

// 2) 尝试落盘：lastTryAt 变化（成功失败都记，用来证明定时任务真跑过）
sakuraSigninLastTry = status.lastTryAt
```

两处都是**变化才写**，但用的是同一个 `this.config` 对象 + 全量 `saveSettings({ remote })`。短时间内连续两次 `emit` 会触发两次写盘，目前可接受（文件小、串行 await 在 Electron 主进程里不会真的并行覆盖）。

`touchAttempt()` 在 `runScheduledCheckin()` 最开头调用——**先记时间再干活**，所以哪怕后面整轮挂住，界面上也能看到"上次尝试 22:03"。

`sakuraPanelSync()` 的合并优先级：

```
sign（内存态）  >  config.sakuraSigninLast / LastTry / Result（上次落盘）
account.signed 只在 state !== 'done' 时覆盖 signedToday/days（API 更新）
```

这样重启后界面立刻有内容，不会显示"尚未签到"。

---

## 8. 配置项

| 字段 | 默认 | 说明 |
|---|---|---|
| `sakuraSignin` | `false` | 自动签到开关 |
| `sakuraSigninAt` | `'09:30'` | `HH:mm`，非法值回退 `09:30` |
| `sakuraSigninLast` | `0` | 最近成功时间戳 |
| `sakuraSigninLastTry` | `0` | 最近尝试时间戳（含失败） |
| `sakuraSigninResult` | `''` | 最近一次结果文案 |

**新增字段必须四处同步默认值**：`src/shared/types.ts`、`src/main/store.ts`、`src/main/remote/index.ts`（`config` 初值）、`src/renderer/src/store/useApp.ts`。漏一处会得到 `undefined`，`undefined > 0` 为 false，界面会静默不显示——不报错，很难查。

改开关或时间走 `update()` 的 `signChanged` 分支，只调 `sign.schedule()`，**不重启隧道**（重启会断手机连接）。

---

## 9. 排障手册

| 症状 | 先看什么 | 常见原因 / 处理 |
|---|---|---|
| 「上次成功」停在好几天前 | 账号 API 的 `sign.signed` | 确实没签上；看「上次尝试」有没有更新 |
| 「上次尝试」也不更新 | 应用是否重启过、`sakuraSignin` 是否为 true | 主进程代码没 `npm run build`；开关关了 |
| 有「上次尝试」但一直 `waiting` | 签到窗口是否开着、是否在登录页 | 登录态过期；点「登录樱花」重登一次 |
| 窗口弹了但没人管 | 机器是否锁屏/远程桌面断开 | 锁屏时无法拖滑块，属已知限制 |
| `no-button` / "没找到签到按钮" | 官网是否改版 | 改 `CLICK_SIGN` 白名单；先用 DevTools 看按钮真实文案 |
| `error: 页面加载超时` | 网络 / 代理 / 是否开了全局代理 | 樱花域名被代理拦；关代理或加直连规则 |
| 提示"还没登录"但明明登录过 | `persist:sakura` 分区是否被清 | 清理缓存会连 cookie 一起删 |
| 到点没动，晚几分钟才动 | `nextRunAt` 是否比设定时间晚 0–3 分钟 | 正常抖动，不是 bug |
| 时间改了不生效 | `sakuraSigninAt` 是否合法 `HH:mm` | 非法值回退 09:30；看设置页右侧时间框 |

调试入口：设置页 → 手机接入 → 「樱花每日签到」卡片，四行小字分别对应 开关状态 / 上次成功 / 上次尝试 / 下次执行。

---

## 10. 本地验证方法

> 主进程有单实例锁，**必须用独立 `--user-data-dir`**，否则会顶掉用户正在用的实例。

```bash
# 1) 造配置：开关 true，时间设成"刚刚过去"，清空两个时间戳触发补签
#    写到 <tmp>/settings.json 的 remote 段
#    sakuraSignin=true, sakuraSigninAt=<now-1min>, sakuraSigninLast=0, sakuraSigninLastTry=0

# 2) 启动（注意 env -u，否则 Electron 退化成 Node）
env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe . \
  --user-data-dir=<tmp> --remote-debugging-port=9333

# 3) 读状态（CDP 执行渲染进程表达式）
window.piStudio.remote.sakuraStatus(false).then(p => p.sign.state + '|' + p.sign.message)
```

预期时间线（全新 profile，无 cookie）：

```
t+0s    启动
t+8s    state=running  "正在检查签到状态…"
t+12s   state=waiting  "还没登录，请在窗口里登录樱花账号"   ← 跳到 openid.13a.com
        nextRunAt 自动排到次日 <设定时间> + 抖动
```

有 cookie 且已签：`t+8s` 直接 `done`，窗口不显示。
有 cookie 未签但拦住滑块：`waiting`，窗口 `show()+focus()`，任务栏闪烁。

清理：删临时 `user-data-dir`，**按 PID 结束进程**。绝对不要 `taskkill /F /IM electron.exe`——会连用户正在用的 Pi Studio 一起杀掉，隧道随即断开。

---

## 11. 已知限制与后续可做

**设计上不做**：
- 不破解 GeeTest（滑块/点选）。这是站点反机器人机制，绕过它既不稳定也不合规。
- 不保存账号密码。登录只发生一次，靠 cookie 长期复用。

**当前限制**：
1. **必须有人在场**才能完成带滑块的签到。锁屏、远程桌面断开、无人在电脑前时，会停在 `waiting` 直到 30 分钟监视结束。
2. **登录态过期没有主动探测**。只有到点跑一次才知道，可能白等一轮。`peek()`（隐藏窗口读一次状态）已经写好但**目前无调用点**，可用于"每天首次启动时预热检查"。
3. **单窗口复用**。用户在签到窗口里手动导航到别的页面，`loadUserPage()` 只在 URL 不在站点内时才导航回去；停在站内子页面会照常工作，但点不到按钮。
4. **失败不落盘**。只有成功写 `sakuraSigninLast`，失败只更新 `lastTryAt` 和内存里的 `message`；重启后失败文案会回落到上一次的 `sakuraSigninResult`（可能是"签到成功"），有轻微误导。
5. **`runDay` 不持久化**，同日重启会重复跑一次（被 API 的 `signed` 拦下，无害）。
6. **站点改版的脆弱点**集中在两处：`READ_INFO` 的接口路径与字段名、`CLICK_SIGN` 的按钮文案。改版后表现为 `no-button` 或读不到 `loggedIn`，不会崩。

**值得做的改进**（按性价比排序）：
1. 失败也落盘一条 `sakuraSigninResult`（加个 `state` 字段区分成功/失败），解决限制 4。
2. 启动时若距上次成功 > 20 小时，先 `peek()` 一次，过期就提前弹登录窗，而不是等到点才发现。
3. 托盘图标加角标/红点，`waiting` 时提示"需要拖滑块"——目前只有窗口和通知，容易被忽略。
4. 把 `CLICK_SIGN` 的文案白名单挪到配置里，改版时无需改代码。

---

## 12. 改动检查清单

改这个功能时逐条过一遍：

- [ ] 改主进程代码后 `npm run build` 并**重启**（`electron.exe .` 不会热更新）
- [ ] 新增配置字段：四处默认值同步（见 §8）
- [ ] 新增 `SakuraSignStatus` 字段：`sakuraSign.ts` 的 `current` 初值 + `types.ts`
- [ ] 动调度逻辑：确认 `tick()` 里"先 `runDay` 再执行"的顺序没被改掉
- [ ] 动状态语义：确认超时仍走 `waiting + startWatch`，没有退回 `error`
- [ ] 改页面选择器：用真实页面验证 `clicked:` 返回值，别只看代码
- [ ] 文案、日志、示例配置里不出现真实访问密钥（只写 `abcd1234` 这类占位）
- [ ] 手动跑一遍隔离实例，确认"上次尝试 / 下次执行"两行都更新

---

## 13. 2026-12-08 实测更正：验证码是「九宫格点选」，不是滑块

这一天用 CDP 直接驱动正在运行的应用（`--remote-debugging-port=9223` + 一个零依赖客户端）把整条路
跑通了一次，今天的签到就是这么签上的。以下是**实测**结论，纠正本文件此前的假设。

**1）验证码长什么样。** 极验 v3 的 **点选题**：`static/js/click.3.1.2.js`、`type=click`；
面板 `.geetest_panel_box`，九格 `.geetest_item`（99×99），提交 `.geetest_commit`（选中后去掉
`geetest_disable`）；**题目本身是一张图**（`.geetest_tip_img` 的 background），DOM 里读不到"要点什么"。
→ 只能看图，所以必须有识图。

**2）谁来看图。** `models.json` 里 `input` 含 `image` 的模型（实测三个本地 provider 全都标了
`['text','image']`——**别拿模型名里的量化后缀推断能力**）。两个硬性条件：

- `max_tokens` 要给够（1200）：这类模型先思考，80 的预算会被 reasoning 吃光，`content` 返回空串；
  content 空时再退回去看 `reasoning_content`。
- **不能钉死"当前会话在用的模型"**：实测同一时刻三个 provider 只有一个连得上。
  正确做法是 `listVisionModels()` 拿到候选后逐个试，谁答得上来用谁。

**2.5）目标是什么，代码里没有任何常量。** 目标每天变（今天是领带），但它**只存在于模型返回的 JSON 里**，
程序不解释它、也不跟任何固定值比较；判断只看 `cells`（数组，全部点）。让模型同时报 `target`
只为了失败时能分辨「目标看错了」和「格子找错了」——这两类故障的修法不同。
`target` 为空也算有效答案。
⚠️ 唯一与界面文字有耦合的是提示词里那句「顶部"请选中下图中所有的："右边那张小图就是目标物体」——
它是从真图上抄下来的。**极验改了这句措辞时，先拿一张真截图再改提示词**，别猜。

**3）模型只回答格子编号，不回答坐标。** 提示词让它按行优先编号 0–8 输出
`{"target":"领带","cells":[2]}`；坐标由程序用 `.geetest_item` 的真实矩形算。实测（真图）：
`qwen3.8-flash-next-nvfp4` 3.8s 答对 `cells=[2]`，推理过程也在 `reasoning_content` 里。

**4）点击必须是可信事件。** 用 `webContents.debugger` 的 CDP `Input.dispatchMouseEvent`
（与实测成功那条路一致，`isTrusted`），DevTools 占着调试器时退回 `sendInputEvent`。
JS 里 `el.click()` 只够打开验证码，过不了极验的行为分析。

**5）按钮文案是「点击这里签到」。** 旧实现只认几个精确文案，所以永远报"没找到签到按钮"。
现在：只在可点元素里找、含「签到」即候选、带「点击/立即」优先、排除「记录/统计/说明/规则/历史/中心/帮助」。

**6）取证目录。** 落到"需要人工"那一支时先自动留现场：`userData/sign-evidence/<日期-序号>.png` +
同名 `.txt`（像验证码的节点 + 几何 + 背景图 URL，含所有可点元素的真实文案），只留最近 5 组。
**自动解验证码的代码必须先有真实 DOM/像素，靠猜一定写错**——这一天的第一版就是照着"拖滑块"写的。
截图要等弹窗淡入结束再拍，半透明帧白拍一张。

**7）`sign.traffic` 是累计 GiB 数，不是本次获得的字节数。** 按字节除 `1024³` 会显示
"签到成功，获得 0.00 GiB" 这种假话；现在只说「签到成功，连续 N 天」。

**8）状态必须落盘（任何状态）。** 以前只有 `done` 落盘，重启后界面拿上次成功的旧文案兜底，
会出现"今天已签到"而接口说没签的矛盾。现在写 `sakuraSigninResult` 时同时写
`sakuraSigninResultDay`，界面只允许用**今天的**文案兜底，否则显示「今天还没签到」。

## 14. 首次无人值守成功（2026-12-09 10:00）

到这天为止的自动签到都是人工触发的。第一次**没有任何人碰电脑**的运行发生在 10:00，记录就是 App 自己那份：

```
remote.sakuraSigninLastTry = 10:00:01     ← 定时器按 sakuraSigninAt=10:00 触发
remote.sakuraSigninLast    = 10:00:27     ← 点按钮到确认成功，25 秒
remote.sakuraSigninResult  = 签到成功，连续 18 天
remote.sakuraSigninResultDay = 2026-12-09
```

**排查时别被取证目录骗了**：`sign-evidence/` **只在「验证码挡住了签到」那条分支写文件**（`captureEvidence`
只有一处调用），成功且没弹验证码时什么都不留。所以**「今天没有截图」不等于「今天没跑」**——
跑没跑只看上面那四个字段（`settings.json` 的 `remote.sakura*`）。反过来说，
只要哪天目录里出现了当天的图，说明的是**极验挡路而且自动识别没答成（或没有可用模型）→ 要人工**：
自动识别**答对了**的那次同样不写文件（`captureEvidence` 在识图那一段之后、只在交回人工之前调用），
所以「有图」不是"模型在干活"的证据，「没图」也不是"没弹验证码"的证据。`*.txt` 里带了提示词与模型原话，
想读模型答了什么，只有在这种落到人工的情况下才读得到。

**还没被真实跑到的**：极验点选的自动识别（§13 那套）。它至今只在人工触发下验过一次；
真出现验证码时先看 `sign-evidence/*.txt` 与 `sakuraStatus()` 里的「已自动识别 / 自动识别没成（原因）」。

## 15. 第二天：能证明跑成了，证明不了「是不是模型识的图」（2026-12-10）

```
remote.sakuraSigninLastTry = 10:02:52     ← 比 sakuraSigninAt=10:00 晚了近 3 分钟（应用开得晚，到点补跑）
remote.sakuraSigninLast    = 10:03:41     ← 整轮 49 秒
remote.sakuraSigninResult  = 签到成功，连续 19 天
remote.sakuraSigninResultDay = 2026-12-10
sign-evidence/ 里没有当天的文件
```

被问「这次是模型走的识图吗」，而**这份记录答不出来**。三条看着能用的推论都不成立：

- **「没有取证文件 = 没弹验证码」**不成立——见上面那条修正，答对了也不写文件。
- **「中间那句『已自动识别：…』能查到」不能**：`onChange` 把每个有文案的状态都落盘，
  成功文案在后面把同一个字段覆盖了，磁盘上只剩最后一条。
- **「49 秒比 26 秒长，所以走过识图」不可信**：识图 + 最多 10 秒确认确实要二十几秒，
  但页面慢、多点一次按钮也能吃掉同样的时间。耗时不是证据。

那天还往外找过别的证据，都没有：主进程不写日志文件，`geetestClick.ts` 不写盘，
`sakura` 分区的 `Network/Cookies` 被运行中的应用独占（`Copy-Item` 与 `esentutl /y` 都是 sharing violation），
所以连「极验的域名今天有没有被访问过」都拿不到。

**改法**（不动状态机、不加配置项）：`finish()` 多一个 `note` 参数，把这轮的经过拼到最终文案后面——
自动识别成功是 `· 验证码已自动识别：识别为「…」→ 第 2,5 格（模型，3.4s）`，人工补做是 `· 验证码由人工完成`，
没弹验证码就什么都不加。这条文案本来就要落盘（`sakuraSigninResult`）并显示在设置页，
于是**不新增字段**就多了一个能回答这句话的地方；带上模型名与耗时，顺带回答「用的是哪个模型」。
代价是这一行可能变长换行——它是状态行，不是按钮文案。**装了这份代码的机器之后的下一次签到**就不用推了。
