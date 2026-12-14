"""复制原创封面，按源视频的解码顺序保留每一帧。"""
import argparse
import shutil
import subprocess
import sys
from pathlib import Path

import imageio_ffmpeg
from PIL import Image


ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / ".tmp" / "apple-promo"
ASSETS = WORK / "assets"
FRAMES = WORK / "frames"
SIZE = (540, 1200)


def covers():
    originals = [ROOT / ".tmp" / "film" / f"art{i}.png" for i in range(4)]
    if not all(p.is_file() for p in originals):
        subprocess.run([sys.executable, ROOT / "promo" / "art.py"], check=True)
    for src in originals:
        shutil.copy2(src, ASSETS / src.name)
    print(f"封面共 {len(originals)} 张，保存至 {ASSETS}")


def extract(name, count, force):
    source = ROOT / "promo" / f"android-{name}.mp4"
    files = [FRAMES / f"{name}_{i:04d}.jpg" for i in range(1, count + 1)]
    cached = not force and all(p.is_file() and p.stat().st_size for p in files)
    if not cached:
        # 两段实录均为恒定 60 帧，禁止按时间戳自动补帧、丢帧。
        subprocess.run([
            imageio_ffmpeg.get_ffmpeg_exe(), "-nostdin", "-hide_banner",
            "-loglevel", "error", "-y", "-i", source, "-map", "0:v:0",
            "-vf", "scale=540:1200:flags=lanczos:out_range=full",
            "-fps_mode", "passthrough", "-q:v", "2", "-start_number", "1",
            FRAMES / f"{name}_%04d.jpg",
        ], check=True)
    if sorted(FRAMES.glob(f"{name}_*.jpg")) != files:
        raise RuntimeError(f"{name} 序列不连续或数量有误，预期 {count} 帧")
    for p in (files[0], files[-1]):
        with Image.open(p) as im:
            if im.size != SIZE or im.format != "JPEG":
                raise ValueError(f"{p} 格式或尺寸不符，请用 --force 重建")
    print(f"{name} 共 {count} 帧，{SIZE[0]}×{SIZE[1]}，"
          f"{'复用缓存' if cached else '提取完成'}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--force", action="store_true", help="重建两套帧序列")
    args = parser.parse_args()
    ASSETS.mkdir(parents=True, exist_ok=True)
    FRAMES.mkdir(exist_ok=True)
    covers()
    extract("stage", 1200, args.force)
    extract("glass", 720, args.force)
