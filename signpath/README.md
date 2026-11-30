# SignPath 工件配置

这两个 XML 是**仓库内的副本**，SignPath 不会来这里读。实际生效的是 SignPath 后台
「Project → Artifact Configurations」里保存的版本，Slug 必须与工作流里写的一致：

| 文件 | SignPath 里的 Slug | 签什么 | 输入 |
| --- | --- | --- | --- |
| `win-unpacked.xml` | `win-unpacked` | 只签 `Pi Studio.exe` | `dist/win-unpacked` 打成的 zip |
| `installers.xml` | `installers` | 签 Setup 与 Portable 两个外壳 | `release/*.exe` 打成的 zip |

改动流程：在 SignPath 后台编辑 XML → 保存 → 把同样的内容同步回这里，保持两边一致。
反过来也可以：先在后台用「Update from an artifact sample」上传一个真实产物让系统自动生成，
再把生成结果精简成现在这样（自动生成通常会把 Electron 的 dll 也列进去，那些不能签）。

## 为什么分两轮

`electron-builder` 的 NSIS 安装器是个自解压外壳，SignPath 没法对它做深度签名。
如果只签外壳，安装出来的 `Pi Studio.exe` 仍然没有签名，开启 Smart App Control 的
Windows 11 会直接拦掉它。所以流水线先签主程序，再用 `--prepackaged` 把签好的目录
重新封装成安装器，最后签外壳。
