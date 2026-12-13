"""Embed all eight mono goal mixes for both hosts. No runtime decoder."""
from pathlib import Path
import sys
import wave

MIXES = Path(__file__).resolve().parents[1] / 'media/goal/mixes'
SAMPLES = 61920  # 2.58 seconds, including the fade before the fastest restart.


def row(path):
    with wave.open(str(path), 'rb') as sound:
        if sound.getparams()[:4] != (1, 2, 24000, SAMPLES):
            raise ValueError(f'{path}: expected 2.58s of mono 16-bit PCM at 24000 Hz')
        pcm = sound.readframes(SAMPLES)
    if len(pcm) != SAMPLES * 2:
        raise ValueError(f'{path}: truncated audio')
    samples = memoryview(pcm).cast('h')
    return ''.join(','.join(map(str, samples[i:i+24])) + ',\n' for i in range(0, SAMPLES, 24))


def emit(folder):
    rows = [row(MIXES / f'{i:02d}.wav') for i in range(1, 9)]
    if len(set(rows)) != len(rows):
        raise ValueError('Duplicate goal mixes')
    data = f'static const int16_t calls[][{SAMPLES}] = {{\n'
    data += ''.join('{\n' + samples + '},\n' for samples in rows) + '};\n'
    target = Path(folder) / 'goal_audio.inc'
    if not target.exists() or target.read_text() != data:
        target.write_text(data, encoding='ascii', newline='\n')


if __name__ == '__main__':
    emit(sys.argv[1])
