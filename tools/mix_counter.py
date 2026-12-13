"""Optional offline mix. Time the hit and its echo to the contact and release cels."""
import numpy as np
import mix_goals as studio
import wave

studio.ROOT = studio.ROOT.parent/'counter'
studio.N = 33600
studio.TIME = np.arange(studio.N)/studio.RATE
clip = studio.clip
for name in ('tiger', 'falcon'):
    if name == 'tiger':
        voice = clip('kurae', -13, .035, .07, tempo=1.19)
        strike = clip('blaze', -14, .56) + clip('bolt', -24, .82)
    else:
        voice = clip('ike', -13, .03, .02, tempo=1.24)
        strike = clip('bolt', -18, .56) + clip('blaze', -19, .59)
    mix = voice + studio.room(voice, [(66, .16), (130, .065)])
    mix += clip('charge', -24) + strike + studio.room(strike, [(115, .16)])
    mix *= np.clip((1.395-studio.TIME)/.15, 0, 1)
    mix = .78*np.tanh(1.35*mix)
    with wave.open(str(studio.ROOT/(name+'.wav')), 'wb') as w:
        w.setparams((1, 2, studio.RATE, 0, 'NONE', 'NONE'))
        w.writeframes(np.rint(mix*32767).astype('<i2').tobytes())
