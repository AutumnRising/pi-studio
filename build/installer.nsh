# ---------------------------------------------------------------------------
# Pi Studio 安装器自定义脚本（electron-builder 的 nsis.include）
#
# 作用：升级安装时沿用已有安装目录，并在就地升级后清掉旧版卸载项。
#
# 背景：electron-builder 判断"是否已安装"只看 HKCU/HKLM 下 Software\<APP_GUID>
# 的 InstallLocation，而 APP_GUID = UUIDv5(appId)。0.1.0 的 appId 是
# com.pistudio.app，0.1.1 起改成 com.pistudio.desktop（修任务栏图标缓存），
# GUID 一变自动探测就落空，升级会退回默认目录，把老用户装出第二份。
#
# 注意：本文件被插在 installer.nsi 最前面（早于 common.nsh），所以逻辑必须
# 全部写在宏里 —— 宏体是在 .onInit / 安装段展开的，那时 APP_EXECUTABLE_FILENAME
# 和 LogicLib 才已定义；顶层不能直接写 Function 或引用这些常量。
# ---------------------------------------------------------------------------

# com.pistudio.app 对应的 GUID（UUIDv5(appId, electron-builder 命名空间)）
!define PISTUDIO_LEGACY_GUID "31f78d26-2204-58f8-8d80-ded7276b9203"
!define PISTUDIO_LEGACY_INSTALL_KEY "Software\${PISTUDIO_LEGACY_GUID}"
!define PISTUDIO_LEGACY_UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PISTUDIO_LEGACY_GUID}"

# .onInit 末尾：确定初始安装目录
!macro customInit
  Push $0
  Push $1

  StrCpy $1 ""

  # 用户在命令行显式给了 /D 就尊重用户
  !insertmacro GetDParameter $0
  ${If} $0 == ""
    # 当前 appId 的旧安装已由 electron-builder 写进 $INSTDIR；目录里真有主程序就不动
    ${Unless} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      # 所有已发布的安装包都是 per-user（perMachine: false），旧安装只在 HKCU
      ReadRegStr $1 HKCU "${PISTUDIO_LEGACY_INSTALL_KEY}" InstallLocation
      ${If} $1 != ""
        # 目录已被手工删掉时不要沿用一个不存在的路径
        ${Unless} ${FileExists} "$1\${APP_EXECUTABLE_FILENAME}"
          StrCpy $1 ""
        ${EndUnless}
      ${EndIf}
      ${If} $1 != ""
        StrCpy $INSTDIR $1
      ${EndIf}
    ${EndUnless}
  ${EndIf}

  Pop $1
  Pop $0
!macroend

# 安装段末尾（文件已复制、新卸载项已写入）：就地升级时清掉旧 appId 的注册项，
# 否则"应用和功能"里会同时列出 Pi Studio 0.1.0 和 Pi Studio 0.1.2。
# 只在旧安装目录 == 本次安装目录时删，避免误删装在别处的另一份。
!macro customInstall
  Push $0

  ReadRegStr $0 HKCU "${PISTUDIO_LEGACY_INSTALL_KEY}" InstallLocation
  ${If} $0 == "$INSTDIR"
    DeleteRegKey HKCU "${PISTUDIO_LEGACY_UNINSTALL_KEY}"
    DeleteRegKey HKCU "${PISTUDIO_LEGACY_INSTALL_KEY}"
  ${EndIf}

  # 沿用旧快捷方式时（KeepShortcuts=true 不会重建），把 AUMID 刷成当前 appId。
  # 否则老快捷方式的 AUMID 还是 com.pistudio.app，与运行时 setAppUserModelId 不一致，
  # 任务栏会把"固定的图标"和"正在运行的窗口"当成两个应用。
  ${If} ${FileExists} "$newDesktopLink"
    WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
  ${EndIf}
  ${If} ${FileExists} "$newStartMenuLink"
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ${EndIf}

  Pop $0
!macroend
