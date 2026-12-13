"""Embed the five prepacked school portraits and shields for both renderers."""
from pathlib import Path
import sys


def emit(folder):
    raw = (Path(__file__).resolve().parents[1]/'media/hud/teams.bin').read_bytes()
    if len(raw) != 5*(112*68+32*32)*4:
        raise ValueError('Rebuild the HUD artwork with tools/pack-hud.mjs')
    logos = (Path(__file__).resolve().parents[1]/'media/stands/flags.bin').read_bytes()
    if len(logos) != (180*60+96*88+5*112*112)*4:
        raise ValueError('Rebuild the flag textures with tools/pack-flags.mjs')
    raw += logos
    words = [f'0x{int.from_bytes(raw[i:i+4], "little"):08x},' for i in range(0, len(raw), 4)]
    text = '\n'.join(''.join(words[i:i+12]) for i in range(0, len(words), 12))+'\n'
    out = Path(folder)/'hud_assets.inc'
    if not out.exists() or out.read_text() != text:
        out.write_text(text, encoding='ascii', newline='\n')


if __name__ == '__main__':
    emit(sys.argv[1])
