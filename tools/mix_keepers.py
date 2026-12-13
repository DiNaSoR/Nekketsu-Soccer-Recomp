"""Offline keeper sound design. The runtime needs only the finished mono WAVs."""
from pathlib import Path
import wave
import numpy as np
import mix_goals as studio

root = Path(__file__).resolve().parents[1] / 'media/keepers'
studio.ROOT = root
rate = studio.RATE


def duration(frames):
    studio.N = frames * 400
    studio.TIME = np.arange(studio.N) / rate


def layer(name, level, at=0, tempo=1):
    x = studio.source(name, 1)
    assert np.isfinite(x).all() and np.max(np.abs(x)) > 0
    voiced = np.flatnonzero(np.abs(x) > .035 * np.max(np.abs(x)))
    start = max(0, voiced[0] / rate - .035)
    if name.startswith('voice'):
        seconds = voiced[-1] / rate - start
        tempo = max(1, seconds / 1.48)
        print(name, 'seconds', round(seconds,2), 'tempo', round(tempo,2))
    return studio.clip(name, level, at, start, tempo=tempo)


def score(school):
    # One continuous cue across the throw and the run. Align the last
    # downbeat of each performance with the approach to the far goal.
    start = (3.35, 3.44, 2.68, .66, .47)[school]
    duration(108 + 144)
    return studio.clip(f'music/{school}', -16, start=start, length=4.2, fade=.22)


def write(name, audio, target=.163):
    audio *= np.clip((studio.N/rate-.005-studio.TIME)/.11, 0, 1)
    audio *= target / np.sqrt(np.mean(audio**2))
    result = (.78 * np.tanh(audio / .78) * 32767).round().astype('<i2')
    assert len(result) == studio.N and 9000 < np.max(np.abs(result)) < 26000
    with wave.open(str(root/'mix'/(name+'.wav')), 'wb') as w:
        w.setparams((1, 2, rate, 0, 'NONE', ''))
        w.writeframes(result.tobytes())


if __name__ == '__main__':
    (root/'mix').mkdir(exist_ok=True)
    for school in range(5):
        band = score(school)
        duration(108)
        gloves = layer('fx/5', -22, .30)
        power = layer(f'fx/{school}', -17, .94)
        for take in range(6):
            name = f'{school}-{take}'
            voice = layer('voice/'+name, -12, .055)
            duck = np.clip((studio.TIME-1.2)*4, 0, 1)
            mix = voice + studio.room(voice, [(68,.15), (127,.08)])
            # Duck the theme on syllables and bring it up into the release.
            rms = np.sqrt(np.mean(voice.reshape(-1, 480)**2, axis=1))
            activity = np.convolve(np.clip(rms/.10, 0, 1), [1,2,3,4,3,2,1], 'same') / 16
            gate = np.interp(studio.TIME, .01+.02*np.arange(len(activity)), activity)
            write(name, mix + gloves + power*(.52+.48*duck) + band[:studio.N]*(1-.58*gate))
        duration(144)
        write('run-'+str(school), band[108*400:] + layer('fx/7', -20) + layer(f'fx/{school}', -17, .16), .145)
    duration(72)
    write('save', layer('fx/6', -15) + layer('fx/5', -22, .47) + layer('music/save', -14, .1))
