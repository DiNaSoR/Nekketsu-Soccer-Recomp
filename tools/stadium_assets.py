"""Embed the indexed, ROM-free plates shared by desktop and web."""
from pathlib import Path
import sys


def emit(folder):
    raw = (Path(__file__).resolve().parents[1]/'media/stadium/stadium.bin').read_bytes()
    if len(raw) != 7 * 768 + 1024 * (6 * 352 + 192):
        raise ValueError('Repack the stadium with tools/pack-stadium.mjs')
    out = Path(folder)/'stadium_assets.inc'
    text = ''.join(','.join(map(str, raw[i:i+48])) + ',\n' for i in range(0, len(raw), 48))
    if not out.exists() or out.read_text() != text:
        out.write_text(text, encoding='ascii', newline='\n')


if __name__ == '__main__':
    emit(sys.argv[1])
