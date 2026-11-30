# 代码签名：SignPath Foundation 免费路线

> **当前状态：已评估，暂缓申请。** 这个项目只自用，未签名的包在本机运行没有任何障碍，不值得为它引入「构建必须全 CI + 每次发版人工审批」这套流程。方案原文保留在下面，将来真要对外分发，从第 2 节开始走即可。
>
> 流水线已经就绪但**默认关闭**：配好密钥后把仓库变量 `SIGN_ENABLED` 设为 `true`，推 `v*` 标签才会做两轮签名；不设则只构建、发一个未签名的 Release。

给 Windows 安装包加上可信签名，消除「未知的发行者」。本方案不花钱，代价是**发布包必须由公开仓库的 CI 构建**。

---

## 0. 它到底给你什么

SignPath Foundation 为开源项目免费签发 OV 级代码签名证书，私钥存放在基金会的 HSM 里，证书主体是 **SignPath Foundation**，不是「Pi Studio」，也不是你的名字。

基金会替你背书的方式是：验证这个二进制**确实由你的公开仓库构建出来**，而不是验证你的身份证。所以：

- 拿到签名不需要营业执照、身份证、话费发票；
- 本地 `npm run dist` 打出来的包**不能签**，必须走 GitHub Actions；
- 用户看到的发布者是 `SignPath Foundation`，点开能追到你的仓库。

这不是「白嫖证书」，是基金会用它的公信力给开源项目做担保，所以它对构建透明度有要求。

---

## 1. 资格自查

| 条件 | 本项目现状 |
| --- | --- |
| OSI 认可的开源许可 | MIT，`LICENSE` 已在仓库根目录 |
| 公开可访问的仓库 | 已公开：<https://github.com/AutumnRising/pi-studio> |
| 活跃维护 | 是，有版本号、README、截图 |
| 可复现的 CI 构建 | 已写 `.github/workflows/release-windows.yml` |
| 公开下载页 | GitHub Releases 即可 |

个人身份完全可以申请，基金会不看你的主体类型。

---

## 2. 申请流程

### 2.1 仓库已经推上去了

代码在 <https://github.com/AutumnRising/pi-studio>，`main` 分支就是本地历史，没有重建。

**这台机器推不了 HTTPS**：`github.com` 被 DNS 投毒（解析到 `57.155.223.240`），443 连不通，而 `ssh.github.com:443` 正常。所以 remote 走 SSH：

```bash
git remote -v
# origin  git@github.com:AutumnRising/pi-studio.git

# 仓库内已写入 core.sshCommand，直接用即可
git push origin main
```

私钥在 `E:/GPI-ssh/id_ed25519`（非 repo 目录），配置 `E:/GPI-ssh/config` 把 `github.com` 指到 `ssh.github.com:443`。认证方式是**只读写在 pi-studio 这一个仓库**的部署密钥，不涉及账号级别的密钥。密钥标题是 `pi-studio push (workbuddy)`，在仓库 Settings → Deploy keys 里可以随时删除（删了就推不了，需要重新生成）。

换机器或想恢复用 GitHub Desktop：Desktop 走 HTTPS，在目前网络下同样推不上去，得先让 `github.com` 可达（代理）。

推到公开仓库前已经确认过：

1. **没有凭据**：`git ls-files` 全量扫描过，`.workbuddy/`、`.env`、`android/keystore/` 都在忽略列表里。
2. **没有个人隐私截图**：`docs/*.png` 抽查过，只有本地 `127.0.0.1` 地址与打码的密钥字段。
3. **手机端 APK**：`resources/pi-studio-remote.apk`（366 KB）随仓库公开。它由 `npm run android` 生成、用你自己的 keystore 签名，keystore 本身不进仓库。

### 2.2 不签名的构建已经跑通了

首次手动触发跑到第 13 步失败：短选项 `-c.directories.output=...` 在 pwsh 下被拆成两个参数，electron-builder 把值当成配置文件路径去读，报 `ENOENT`。已改成默认 `dist/` 输出并加 `--publish never`，第二次全绿（签名步骤按预期跳过）。

### 2.3 提交申请

从 <https://signpath.org> 首页的 **Apply for Free Code Signing** 进入（表单会要求登录 SignPath 账号，免费注册）。

可直接粘贴的英文材料：

```
Project name: Pi Studio
Repository: https://github.com/AutumnRising/pi-studio
Download page: https://github.com/AutumnRising/pi-studio/releases
License: MIT
Primary language: TypeScript (Electron + React), with a small Java/Android companion client

Description:
Pi Studio is a Windows desktop workbench for the pi coding agent. It drives a local
`pi --mode rpc` process, manages sessions, tools, models, skills and MCP servers, and can
expose a loopback HTTP endpoint so a companion Android client can attach.

What we ship:
- Pi Studio-Setup-<version>.exe  (NSIS installer, x64)
- Pi Studio-Portable-<version>.exe (single-file portable, x64)

Build system:
GitHub Actions, windows-latest, workflow .github/workflows/release-windows.yml
Triggered by pushing a v* tag. `npm ci && npm run build`, then electron-builder.

Why we need signing:
Users download the installer from GitHub Releases and Windows SmartScreen reports an
unknown publisher, which is the main blocker for non-technical users.
```

审核通常 1–2 周。可能被追问的点：构建是否可复现、有没有夹带第三方二进制、发布页在哪。仓库里 `README.md`、`docs/`、本文件都能直接当材料。

---

## 3. 批准之后要配的六项

### SignPath 后台

| 项目 | 值 | 在哪 |
| --- | --- | --- |
| Organization ID | 一串 GUID，复制备用 | 组织设置页 |
| Project slug | `pi-studio` | 新建项目时填 |
| Signing policy slug | `release-signing` | 项目 → Signing Policies |
| Artifact configuration | `win-unpacked` 和 `installers`（**两个**） | 项目 → Artifact Configurations |
| API token | 只勾签名请求权限 | 用户设置 → API Tokens |

两个工件配置的 XML 就在 `signpath/` 目录，直接粘进后台的 XML 编辑器，Slug 必须和上表一致。

签名策略里务必打开 **Origin Verification / Trusted Build System**，把来源限定为：

- 仓库：`AutumnRising/pi-studio`
- 工作流：`release-windows.yml`
- 分支/标签：`v*`

这样即使 token 泄露，别人也没法拿你的名义签一个来路不明的 exe。

### GitHub 仓库

```bash
# secrets（敏感）
gh secret set SIGNPATH_API_TOKEN
gh secret set SIGNPATH_ORGANIZATION_ID

# variables（不敏感，会明文显示在日志里，别放 token）
gh variable set SIGNPATH_PROJECT_SLUG --body "pi-studio"
gh variable set SIGNPATH_SIGNING_POLICY_SLUG --body "release-signing"
```

没有 `gh` 就在仓库 Settings → Secrets and variables → Actions 里手工加，名字必须一模一样。

批准后还有一件事：在 `README.md` 的「许可」一节补上归属声明，这是计划要求：

```
Windows 代码签名由 SignPath.io 赞助，证书由 SignPath Foundation 签发。
Code signing on Windows sponsored by SignPath.io, certificate by the SignPath Foundation.
```

---

## 4. 流水线做了什么

```
npm ci → typecheck → build
   ↓
electron-builder --dir            # 解包，得到 dist/win-unpacked
   ↓
zip → 上传 artifact
   ↓
SignPath 第一轮：只签 Pi Studio.exe        ← signpath/win-unpacked.xml
   ↓
把签好的 exe 替换回去（Get-AuthenticodeSignature 校验）
   ↓
electron-builder --win nsis portable --prepackaged dist/win-unpacked
   ↓                                 # 安装器里装的是已签名的主程序
zip → 上传 artifact
   ↓
SignPath 第二轮：签 Setup 与 Portable 外壳 ← signpath/installers.xml
   ↓
校验 → 推 tag 时创建 GitHub Release
```

**为什么必须两轮**：NSIS 安装器是自解压外壳，SignPath 无法对它做深度签名。只签外壳的话，装出来的 `Pi Studio.exe` 依然没有签名——开启 Smart App Control 的 Windows 11 会直接拦掉。所以先签主程序，再用 `--prepackaged` 重新封装。

---

## 5. 日常发版

```bash
# 1. 改版本号（package.json 的 version）
# 2. 提交
git commit -am "release: 0.1.1"
git tag v0.1.1
git push origin main --tags
```

推 tag 会自动构建、签名、发 Release。两条保护：

- 标签推送**必须**签名，缺 secrets 会直接失败，不会把未签名包发出去；
- 手动运行默认不签名，只产出 artifact，用来验证构建。

---

## 6. 怎么验证签好了

```powershell
Get-AuthenticodeSignature ".\Pi Studio-Setup-0.1.0.exe" |
  Format-List Status, StatusMessage, SignerCertificate

signtool verify /pa /all "Pi Studio-Setup-0.1.0.exe"
```

期望结果：`Status = Valid`，`SignerCertificate.Subject` 里含 `SignPath Foundation`，并且带时间戳（`TimeStamperCertificate` 非空）。

资源管理器里右键 exe → 属性 → 数字签名，也能看到签名人和时间戳。

---

## 7. 需要提前知道的坑

1. **发布者名字不是你的**。显示 `SignPath Foundation`。想显示自己的名字，只能走付费证书（Certum 个人 OV 约 500–800 元/年）。
2. **第一个版本仍可能弹 SmartScreen**。信誉是按文件哈希累积的，签名只解决「你是谁」。但证书信誉可以继承，后续版本通常不再弹；未签名的话每次发版都从零开始。
3. **本地包不能发布**。绕过 CI 手动上传本地包，等于破坏「二进制由仓库构建」这个前提，也违反计划条款。发版统一走 tag。
4. **别取消时间戳**。证书有效期只有几百天，没有时间戳的签名在证书过期后全部失效。SignPath 默认加，不要关。
5. **第三方 dll 不要签**。Electron 运行时的 dll、`resources/elevate.exe` 都不属于本项目，拿基金会的证书去签是越权。
6. **APK 是仓库里的二进制**。`resources/pi-studio-remote.apk` 现在入库（366 KB），CI 才能打出带「下载手机 App」入口的安装包。它由 `npm run android` 构建，keystore 在 `.gitignore` 里。
7. **签名请求有配额**。每次发版两次请求，正常频率完全够用；不要拿它当测试工具反复触发。

---

## 8. 如果被拒，或者改主意

| 情况 | 退路 |
| --- | --- |
| 审核被拒（常见原因：仓库太空、构建不透明、夹带第三方二进制） | 补 README 与构建说明、先发一版、再申请一次 |
| 不想公开源码 | Certum 个人 OV，约 500–800 元/年，云签名，1–3 天签发 |
| 暂时不想折腾 | 不签名，下载页给出 SHA256 与「更多信息 → 仍要运行」的说明 |

---

## 9. 时间线

| 时间 | 事项 |
| --- | --- |
| D0（已完成） | 仓库公开、CI 跑通、工件配置与文档就位 |
| 现在 | **提交申请**（`signpath.org` → Apply for Free Code Signing） |
| D1–D14 | 审核（可能要求补充材料） |
| 批准当天 | 配 secrets 与两个工件配置，勾 `sign` 跑一次 |
| 之后 | `git tag v* && git push --tags` 自动发版 |

---

## 10. 红线

- API token 只放 GitHub Secrets，不写进任何文件、不打印到日志。
- 不把「已通过微软认证」「微软官方签名」写进发布说明——签名来自 SignPath Foundation，不是微软。
- 不为了过 SmartScreen 去改用户的安全设置，也不建议用户关 Defender。
