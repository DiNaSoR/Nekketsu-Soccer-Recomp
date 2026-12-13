"""Offline mastering only. Both game builds use the committed WAV files."""
from functools import cache
from pathlib import Path
import subprocess
import wave

import numpy as np
from imageio_ffmpeg import get_ffmpeg_exe

ROOT = Path(__file__).resolve().parents[1] / 'media/goal'
RATE = 24000
N = 61920
TIME = np.arange(N) / RATE


@cache
def source(name, tempo):
    file = ROOT / 'calls' / (name + '.mp3')
    if not file.exists():
        file = ROOT / (name + '.mp3')
    filters = ['highpass=f=56']
    if tempo != 1:
        filters.append(f'atempo={tempo}')
    pcm = subprocess.check_output([
        get_ffmpeg_exe(), '-v', 'error', '-i', str(file), '-af', ','.join(filters),
        '-ac', '1', '-ar', str(RATE), '-f', 'f32le', '-'])
    return np.frombuffer(pcm, '<f4').astype(float)


def clip(name, level, at=0, start=0, length=2.58, tempo=1, fade=.04):
    """Trim in source seconds. Set the active level independently of pauses."""
    x = source(name, tempo)
    offset = round(at * RATE)
    i = round(start * RATE / tempo)
    x = x[i:i+min(round(length * RATE), N-offset)]
    t = np.arange(len(x)) / RATE
    x = x * np.minimum(1, t/.003) * np.minimum(1, t[::-1]/fade)
    loud = np.abs(x) > np.max(np.abs(x)) * .06
    gain = 10**(level/20) / np.sqrt(np.mean(x[loud]**2))
    out = np.zeros(N)
    out[offset:offset+len(x)] = gain*x
    return out


def room(voice, delays):
    wet = np.zeros(N)
    for ms, amount in delays:
        n = ms * 24
        wet[n:] += amount * voice[:-n]
    return wet


def master(voice, music, fans, impact, reflections):
    # Duck the band and crowd on syllables, let them answer during the gaps.
    rms = np.sqrt(np.mean(voice.reshape(-1, 480)**2, axis=1))
    duck = np.convolve(np.minimum(1, rms/.105), [1, 2, 3, 3, 2, 1, 1], 'same') / 13
    duck = np.interp(TIME, .01 + np.arange(len(duck))*.02, duck)
    mix = voice + room(voice, reflections) + impact
    mix += music*(1-.47*duck) + fans*(1-.56*duck)
    mix *= np.clip((2.57-TIME)/.19, 0, 1)
    mix *= 10**(-13.4/20) / np.sqrt(np.mean(mix**2))
    # Reduce only the peaks with a 5 ms lookahead and a 70 ms release.
    peaks = np.max(np.abs(mix.reshape(-1, 120)), axis=1)
    gain = np.minimum(1, .76/np.maximum(peaks, .001))
    gain = np.minimum(gain, np.roll(gain, -1))
    gain[-1] = 1
    for i in range(1, len(gain)):
        gain[i] = min(gain[i], gain[i-1] + .025)
    return mix * np.interp(TIME, np.arange(len(gain))*.005, gain)


def mixes():
    play = clip
    net = play('net-v3', -15, start=.395, length=.56, fade=.15)
    thump = play('stadium', -14, length=.24, fade=.13)
    crowd = play('cheer-v3', -19)
    stands = play('stadium', -19, start=.24)
    # 1. A sustained solo over the original arcade hook.
    yield master(play('roar', -13, start=.06),
                 play('victory', -17, length=2.12, fade=.13) + play('fanfare', -16, 2.0),
                 crowd, net, [(68, .13), (121, .08), (185, .045)])
    # 2. A clipped finish, a short breath and a bigger rock chorus.
    yield master(play('finish', -13, start=.06, length=.90, tempo=1.10) +
                 play('finish', -13, .89, 1.21, tempo=1.16),
                 play('rally', -17, start=.02, length=2.32, fade=.23) + play('power', -19, 2.16),
                 stands, thump, [(87, .11), (156, .055)])
    # 3. A horn answers the first call before the second one goes up.
    yield master(play('twice', -13),
                 play('stadium-band', -18) + play('funk', -18, .58) + play('funk', -19, 2.13),
                 .75*crowd, net, [(106, .15), (207, .075), (310, .035)])
    # 4. Deep, drawn-out shout with an arena impact and a drum roll.
    yield master(play('thunder', -13, start=.055),
                 play('taiko', -16) + play('stadium-band', -17, .34, 3.96),
                 stands, net, [(41, .085), (95, .13), (170, .09), (238, .05)])
    # 5. An early reaction over a sprinting chiptune.
    yield master(play('here', -13, .045),
                 play('turbo', -17, start=.02, length=2.3, fade=.2) + play('spark', -17, 2.14),
                 crowd, thump, [(54, .12), (127, .055)])
    # 6. Two distinct exclamations, with the band accent on the reply.
    yield master(play('wild', -13, start=.065, length=1.31, tempo=1.21) +
                 play('wild', -13, 1.28, 1.88, tempo=1.31),
                 play('power', -17) + play('rally', -16, 1.23, 4.56),
                 .68*crowd + .56*stands, net, [(75, .115), (142, .075)])
    # 7. Three punches with the breaths trimmed between them.
    yield master(play('rush', -13, length=.51, tempo=1.07) +
                 play('rush', -13, .54, .82, .56, tempo=1.08) +
                 play('rush', -13, 1.14, 1.79, tempo=1.13),
                 play('stadium-band', -18, start=1.44) + play('spark', -17, .52) +
                 play('funk', -17, 1.11), stands, thump, [(48, .13), (116, .08)])
    # 8. The second commentator joins in on the sustained vowel.
    yield master(play('in', -13, start=.04, length=.85, tempo=1.12) +
                 play('in', -13, .89, 1.21, tempo=1.2) +
                 play('rise', -24, .92, .16, tempo=1.33),
                 play('victory', -17, start=3.02) + play('taiko', -18, .9),
                 .65*stands + .7*crowd, net, [(73, .12), (146, .06), (225, .045)])


if __name__ == '__main__':
    out = ROOT / 'mixes'
    out.mkdir(exist_ok=True)
    for i, mix in enumerate(mixes(), 1):
        peak = np.max(np.abs(mix))
        if not 0 < peak < .8:
            raise ValueError(f'Check mix {i}, peak {peak}')
        print(f'{i}  peak {20*np.log10(peak):.2f} dBFS  RMS {10*np.log10(np.mean(mix**2)):.2f} dBFS')
        with wave.open(str(out / f'{i:02d}.wav'), 'wb') as w:
            w.setparams((1, 2, RATE, 0, 'NONE', 'NONE'))
            w.writeframes(np.rint(mix*32767).astype('<i2').tobytes())
