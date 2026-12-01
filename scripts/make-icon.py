# 从 resources/icon.png 生成 Windows 打包用的多尺寸 ico
# 用法：python scripts/make-icon.py
import os

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "resources", "icon.png")
OUT_DIR = os.path.join(ROOT, "build")
OUT = os.path.join(OUT_DIR, "icon.ico")
# 窗口与托盘图标必须是真实 ICO：Windows 只认 ICO，给 PNG 会退回 Electron 默认图标
RES_ICO = os.path.join(ROOT, "resources", "icon.ico")

# Windows 任务栏/资源管理器/Alt-Tab 会按场景挑尺寸，缺哪档就由系统粗暴缩放
SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]
TRAY_SIZES = [16, 20, 24, 32]
TRAY_ICO = os.path.join(ROOT, "resources", "tray.ico")


def main() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    img = Image.open(SRC).convert("RGBA")
    if img.width < 256 or img.height < 256:
        raise SystemExit(f"源图太小（{img.width}x{img.height}），至少需要 256x256")
    frames = [img.resize((s, s), Image.LANCZOS) for s in SIZES]
    frames[-1].save(OUT, format="ICO", sizes=[(s, s) for s in SIZES])
    print("wrote", OUT, os.path.getsize(OUT), "bytes", SIZES)

    # 窗口图标：和打包图标同一份，放在 resources/ 里随应用一起分发
    frames[-1].save(RES_ICO, format="ICO", sizes=[(s, s) for s in SIZES])
    print("wrote", RES_ICO, os.path.getsize(RES_ICO), "bytes")

    # 托盘图标：只要小尺寸，避免系统从 256px 硬缩导致发糊
    tray_frames = [img.resize((s, s), Image.LANCZOS) for s in TRAY_SIZES]
    tray_frames[-1].save(TRAY_ICO, format="ICO", sizes=[(s, s) for s in TRAY_SIZES])
    print("wrote", TRAY_ICO, os.path.getsize(TRAY_ICO), "bytes", TRAY_SIZES)


if __name__ == "__main__":
    main()
