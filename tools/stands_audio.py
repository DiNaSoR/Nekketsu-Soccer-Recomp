"""Run --master once after changing sources. Both builds pack the same mastered WAVs."""
from array import array
from pathlib import Path
import math
import sys
import wave

ROOT = Path(__file__).resolve().parents[1] / 'media/stands'
RATE = 12000
FRAME = RATE // 60
# In and out points chosen between phrases. The rain bed is from the opening.
BEDS = {'murmur': 10, 'wind': 7, 'rain': 11}
CUES = {
    'team0': (0, 4.35), 'team1': (0, 4.45), 'team2': (0, 3.75),
    'team3': (0, 4.25), 'team4': (0, 3.85),
    'ganbare': (0, 4.1), 'ike': (0, 3.25), 'defence': (.53, 5.58),
    'claps': (0, 4.6), 'swell': (.08, 3.35),
    'drive': (0, 3.95), 'rush': (0, 5.20), 'eruption': (0, 6.35),
    'voices': (.22, 4.66), 'thunder': (.17, 5.53)
}


def master():
    import numpy as np
    import subprocess
    from imageio_ffmpeg import get_ffmpeg_exe
    (ROOT / 'mix').mkdir(exist_ok=True)
    for name in [*BEDS, *CUES]:
        if sys.argv[2:] and name not in sys.argv[2:]:
            continue
        folder = ROOT.parent / 'intro/audio' if name == 'rain' else ROOT / 'source'
        pcm = subprocess.check_output([
            get_ffmpeg_exe(), '-v', 'error', '-i', str(folder / (name + '.mp3')),
            '-af', 'highpass=f=95,lowpass=f=5300', '-ac', '1', '-ar', str(RATE), '-f', 'f32le', '-'])
        x = np.frombuffer(pcm, '<f4').astype(float)
        assert np.isfinite(x).all() and np.max(abs(x)) > .005
        if name in BEDS:
            # Close the loop away from its wrap. The first sample follows
            # the last on the same recording, even for a nonlooping source.
            n, overlap = RATE * BEDS[name], RATE // 2
            assert len(x) >= n + overlap
            x = x[:n+overlap]
            weight = np.linspace(0, math.pi/2, overlap)
            x[n:] = x[n:]*np.cos(weight) + x[:overlap]*np.sin(weight)
            x = x[overlap:]
        else:
            start, end = CUES[name]
            x = x[round(start*RATE):round(end*RATE)]
            x = x[:len(x)//FRAME*FRAME]
            x[:180] *= np.linspace(0, 1, 180)
            x[-2400:] *= np.linspace(1, 0, 2400)
        rms = np.sqrt(np.mean(x*x))
        x = .76*np.tanh(x*.155/(.76*rms))
        if name in BEDS:
            assert abs(x[0]-x[-1]) < np.quantile(abs(np.diff(x)), .999)
        y = (32767*x).round().astype('<i2')
        assert np.max(abs(y)) < 25000 and len(y) % FRAME == 0
        with wave.open(str(ROOT / 'mix' / (name+'.wav')), 'wb') as w:
            w.setparams((1, 2, RATE, 0, 'NONE', 'not compressed'))
            w.writeframes(y.tobytes())
        print(name, len(y)//FRAME, 'frames, peak', np.max(abs(y)), 'seam', abs(int(y[0])-int(y[-1])))


def emit(folder):
    # Log PCM is compact, independently seekable at every rollback frame.
    from counter_assets import numbers
    codes = bytes(127+round(math.copysign(127*math.log1p(abs(x)*255/32768)/math.log(256), x))
                  for x in range(-32768, 32768))
    table = [round(math.copysign((256**(abs(i)/127)-1)*32767/255, i)) for i in range(-127, 128)]
    parts = ['static const int16_t samples[] = {\n', numbers(table), '};\n']
    tracks, beats, index = bytearray(), [], []
    for name in [*BEDS, *CUES]:
        with wave.open(str(ROOT / 'mix' / (name + '.wav')), 'rb') as w:
            n = w.getnframes()
            if w.getparams()[:3] != (1, 2, RATE) or n % FRAME or not n:
                raise ValueError('Invalid sound bed ' + name)
            pcm = array('h', w.readframes(n))
            if sys.byteorder != 'little':
                pcm.byteswap()
            if len(pcm) != n:
                raise ValueError('Missing samples for ' + name)
        index.append((name, len(beats), n//FRAME))
        tracks.extend(codes[x+32768] for x in pcm)
        # Scarves and arms follow the syllables in the actual recording.
        energy = 0
        for k in range(0, n, FRAME):
            power = sum(abs(x) for x in pcm[k:k+FRAME])//(FRAME*25)
            energy = min(255, max(power, energy-17))
            beats.append(energy)
    parts += ['enum { ', ', '.join('SND_' + name.upper() for name, _, _ in index), ' };\n',
              'static const struct { unsigned start, frames; } sound[] = {\n',
              ''.join(f'    {{{start},{length}}},\n' for _, start, length in index), '};\n',
              'static const uint8_t envelope[] = {\n', numbers(beats), '};\n',
              'static const uint8_t audio[] = {\n', numbers(tracks), '};\n']
    out = Path(folder) / 'stands_audio.inc'
    data = ''.join(parts)
    if not out.is_file() or out.read_text('ascii') != data:
        out.write_text(data, encoding='ascii', newline='\n')


if __name__ == '__main__':
    if sys.argv[1] == '--master':
        master()
    else:
        emit(sys.argv[1])
