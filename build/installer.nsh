# ---------------------------------------------------------------------------
# Pi Studio 安装器自定义脚本（electron-builder 的 nsis.include）
#
# 作用：升级安装时沿用已有安装目录，并在就地升级后清掉旧版注册项。
#
# 背景：electron-builder 判断"是否已安装"只看 HKCU/HKLM 下 Software\<APP_GUID>
# 的 InstallLocation，而 APP_GUID = UUIDv5(appId)。0.1.0 的 appId 是
# com.pistudio.app，0.1.1 起改成 com.pistudio.desktop（修任务栏图标缓存），
# GUID 一变自动探测就落空，升级会退回默认目录，把老用户装出第二份。
#
# 为什么不能只改 $INSTDIR：交互式安装有"安装模式"页（为所有用户 / 仅为我），
# 点"下一步"时该页的 leave 会执行 setInstallModePerUser，它重新读一次
# HKCU\Software\<APP_GUID>\InstallLocation，读不到就把 $INSTDIR 刷回
# $LocalAppData\Programs\Pi Studio（见 multiUser.nsh 第 26 行）。.onInit 里
# 改 $INSTDIR 会被这一步覆盖（静默安装没有该页面，所以看不出问题）。
# 因此这里把老目录"登记"到当前 appId 名下，后续所有探测都读得到同一份事实。
#
# 注意：本文件被插在 installer.nsi 最前面（早于 common.nsh），所以逻辑必须
# 全部写在宏里 —— 宏体是在 .onInit / 安装段展开的，那时 APP_EXECUTABLE_FILENAME
# 和 LogicLib 才已定义；顶层不能直接写 Function 或引用这些常量。
# ---------------------------------------------------------------------------

# com.pistudio.app 对应的 GUID（UUIDv5(appId, electron-builder 命名空间)）
!define PISTUDIO_LEGACY_GUID "31f78d26-2204-58f8-8d80-ded7276b9203"
!define PISTUDIO_LEGACY_INSTALL_KEY "Software\${PISTUDIO_LEGACY_GUID}"
!define PISTUDIO_LEGACY_UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PISTUDIO_LEGACY_GUID}"

# .onInit 末尾（initMultiUser 之后）：确定安装目录
!macro customInit
  Push $0
  Push $1
  Push $2
  Push $3

  StrCpy $1 ""

  # 用户在命令行显式给了 /D 就尊重用户
  !insertmacro GetDParameter $0
  ${If} $0 == ""
    # ① 当前 appId 名下是否已有安装
    #    **只读不删**：以前这里遇到「目录里找不到 exe」会 DeleteRegValue 清掉登记，
    #    但这条记录是探测安装目录的**唯一正源**，一次误判（文件被占用、被安全软件短暂
    #    隔离、路径尾部多个空格、盘瞬时就绪）就把用户的安装位置永久弄丢了，
    #    下次升级直接退回系统盘的 Programs（实测踩过）。现在只是本次不用它，
    #    记录留着，后面②③还会从卸载项把目录找回来。
    ReadRegStr $1 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${If} $1 != ""
      ${Unless} ${FileExists} "$1\${APP_EXECUTABLE_FILENAME}"
        StrCpy $1 ""
      ${EndUnless}
    ${EndIf}

    # ② 没有就看上一代 appId 的安装目录（per-user 安装，只在 HKCU）
    ${If} $1 == ""
      ReadRegStr $1 HKCU "${PISTUDIO_LEGACY_INSTALL_KEY}" InstallLocation
      ${If} $1 != ""
        ${Unless} ${FileExists} "$1\${APP_EXECUTABLE_FILENAME}"
          StrCpy $1 ""
        ${EndUnless}
      ${EndIf}

      ${If} $1 != ""
        # 关键一步：登记到当前 appId 名下，安装模式页 leave 重新探测时才会读到
        WriteRegStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "$1"
        # 让安装模式页显示"已存在安装（原目录）/ 重新安装或升级"而不是"全新安装"
        !ifndef INSTALL_MODE_PER_ALL_USERS
          !ifndef ONE_CLICK
            StrCpy $hasPerUserInstallation "1"
            StrCpy $perUserInstallationFolder "$1"
          !endif
        !endif
      ${EndIf}
    ${EndIf}

    # ③ 还没找到就去卸载项里找。卸载项是静默/交互安装都会写的，而 electron-builder
    #    自己的**卸载器**就有这一道兜底（installUtil.nsh 里从 UninstallString 反推安装目录），
    #    但**安装器**没有 —— 只看 `HKCU\Software\<APP_GUID>\InstallLocation`，那个值没了就直接
    #    退回默认目录。这里补上同样的兜底：DisplayIcon 格式固定是
    #    `$INSTDIR\${APP_EXECUTABLE_FILENAME},0`，尾巴长度用 StrLen 在运行期算
    #    （`${#DEFINE}` 不可用，`"\"` 会吃掉引号，`"\\"` 在 NSIS 里是两个反斜杠），
    #    砍掉就是安装目录；再用 FileExists 卡一道，对不上就当没找到 ——
    #    宁可退回默认目录也不能把安装引到乱路径。
    ${If} $1 == ""
      ReadRegStr $2 HKCU "${UNINSTALL_REGISTRY_KEY}" InstallLocation
      ${If} $2 != ""
        ${If} ${FileExists} "$2\${APP_EXECUTABLE_FILENAME}"
          StrCpy $1 "$2"
        ${EndIf}
      ${EndIf}

      ${If} $1 == ""
        ReadRegStr $2 HKCU "${UNINSTALL_REGISTRY_KEY}" DisplayIcon
        ${If} $2 == ""
          ReadRegStr $2 HKCU "${PISTUDIO_LEGACY_UNINSTALL_KEY}" DisplayIcon
        ${EndIf}
        ${If} $2 != ""
          StrLen $3 "\${APP_EXECUTABLE_FILENAME},0"
          IntOp $3 0 - $3
          StrCpy $2 "$2" $3
          ${Unless} ${FileExists} "$2\${APP_EXECUTABLE_FILENAME}"
            # 不带 ",0" 的老写法，再试一次
            ReadRegStr $2 HKCU "${UNINSTALL_REGISTRY_KEY}" DisplayIcon
            ${If} $2 == ""
              ReadRegStr $2 HKCU "${PISTUDIO_LEGACY_UNINSTALL_KEY}" DisplayIcon
            ${EndIf}
            StrLen $3 "\${APP_EXECUTABLE_FILENAME}"
            IntOp $3 0 - $3
            StrCpy $2 "$2" $3
          ${EndUnless}
          ${If} ${FileExists} "$2\${APP_EXECUTABLE_FILENAME}"
            StrCpy $1 "$2"
          ${EndIf}
        ${EndIf}
      ${EndIf}

      ${If} $1 != ""
        WriteRegStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "$1"
        !ifndef INSTALL_MODE_PER_ALL_USERS
          !ifndef ONE_CLICK
            StrCpy $hasPerUserInstallation "1"
            StrCpy $perUserInstallationFolder "$1"
          !endif
        !endif
      ${EndIf}
    ${EndIf}

    ${If} $1 != ""
      StrCpy $INSTDIR $1
    ${EndIf}
  ${EndIf}

  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

# 安装段末尾（文件已复制、新卸载项已写入）：就地升级时清掉旧 appId 的注册项，
# 否则"应用和功能"里会同时列出 Pi Studio 0.1.0 和新版本两条。
# 只在旧安装目录 == 本次安装目录时删，避免误删装在别处的另一份。
!macro customInstall
  Push $0

  # 卸载项里补写一份安装目录。electron-builder 只把 InstallLocation 写到
  # `HKCU\Software\<APP_GUID>`，卸载项里那份一直是空的（实测），而控制面板与不少
  # 清理工具读的就是卸载项这份。写上也给上面的探测③多一个可靠数据源。
  WriteRegStr SHCTX "${UNINSTALL_REGISTRY_KEY}" InstallLocation "$INSTDIR"

  ReadRegStr $0 HKCU "${PISTUDIO_LEGACY_INSTALL_KEY}" InstallLocation
  ${If} $0 == "$INSTDIR"
    DeleteRegKey HKCU "${PISTUDIO_LEGACY_UNINSTALL_KEY}"
    DeleteRegKey HKCU "${PISTUDIO_LEGACY_INSTALL_KEY}"
  ${EndIf}

  # 沿用旧快捷方式时（KeepShortcuts=true 不会重建），把 AUMID 刷成当前 appId。
  # 否则老快捷方式的 AUMID 还是 com.pistudio.app，与运行时 setAppUserModelId
  # 不一致，任务栏会把"固定的图标"和"正在运行的窗口"当成两个应用。
  ${If} ${FileExists} "$newDesktopLink"
    WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
  ${EndIf}
  ${If} ${FileExists} "$newStartMenuLink"
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ${EndIf}

  # 登记 App Paths。实测（2026-12-08）：开始菜单的「应用」列表要求**快捷方式的目标在可索引位置**。
  # 同一目录、同一个脚本建的两个快捷方式，目标指向 C:\ 的那个正常出现（带图标、分类是「应用」），
  # 目标指向 D:\Pi Studio 的那个完全不出现——所以「装在非系统盘」才会「开始菜单里搜不到」。
  # 补上 App Paths 之后至少能搜到并运行（分类是「命令」，不是带图标的「应用」条目）；
  # 想进「所有应用」只能装到系统盘的默认位置。别指望靠删快捷方式或刷缓存解决。
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\App Paths\${PRODUCT_NAME}.exe" "" "$INSTDIR\${PRODUCT_NAME}.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\App Paths\${PRODUCT_NAME}.exe" "Path" "$INSTDIR"

  # 通知 Shell「东西变了」。静默安装（/S，应用内自升级也是这条路）不会像交互式安装那样把
  # shell 通知发全；这里只是补一次刷新，**不重启资源管理器**，对正在运行的东西没有影响。
  # 注：它并不能让上面的「应用」条目出现（那需要目标可索引），别把这个当那条修复。
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  Exec '"$SYSDIR\ie4uinit.exe" -show'

  Pop $0
!macroend
