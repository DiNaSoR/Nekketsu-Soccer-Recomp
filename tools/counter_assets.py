"""Pack the indexed arcade cels and mono counter cues into both engines."""
import sys
import wave
import math
from array import array
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / 'media/counter'


def numbers(data):
    return ''.join(','.join(map(str, data[i:i+32])) + ',\n' for i in range(0, len(data), 32))


def emit(folder):
    data = (ROOT/'sprites.bin').read_bytes()
    stride = 96*3 + 224*224
    if len(data) != stride*5*(6+2+3+4):
        raise ValueError('Recompile the team counter sprites with tools/pack-counter.mjs')
    result = ['static const struct { uint32_t palette[96]; uint8_t pixels[224*224]; } cels[] = {\n']
    for off in range(0, len(data), stride):
        palette = [int.from_bytes(data[i:i+3], 'big') for i in range(off, off+288, 3)]
        pixels = data[off+288:off+stride]
        if max(pixels) >= 96:
            raise ValueError('Invalid palette index')
        result += ['{{', numbers(palette), '},{', numbers(pixels), '}},\n']
    result += ['};\nstatic const int16_t effects[2][33600] = {\n']
    for name in ('tiger', 'falcon'):
        with wave.open(str(ROOT/(name+'.wav')), 'rb') as f:
            if f.getparams()[:4] != (1, 2, 24000, 33600):
                raise ValueError(f'{name}: expected 1.4 seconds of mono 24 kHz PCM')
            result += ['{', numbers(memoryview(f.readframes(33600)).cast('h')), '},\n']
    result.append('};\n')
    # Logarithmic 8-bit PCM keeps random access for frame-exact rollback.
    def encode(x):
        return round(math.copysign(127 * math.log1p(255*abs(x)/32768)/math.log(256), x))+127
    codes = bytes(encode(i) for i in range(-32768,32768))
    table = [round(math.copysign((256**(abs(i)/127)-1)*32767/255,i)) for i in range(-127,128)]
    result += ['static const int16_t expand_pcm[] = {\n',numbers(table),'};\n']
    cuts = [(f'{team}-{take}',108) for team in range(5) for take in range(6)]
    cuts += [(f'run-{team}',144) for team in range(5)] + [('save',72)]
    result.append('static const uint8_t keeper_audio[] = {\n')
    for name, frames in cuts:
        with wave.open(str(ROOT.parent/'keepers/mix'/(name+'.wav')), 'rb') as f:
            if f.getparams()[:4] != (1,2,24000,frames*400):
                raise ValueError('Invalid keeper audio '+name)
            samples = array('h', f.readframes(frames*400))
            if sys.byteorder != 'little':
                samples.byteswap()
            result.append(numbers(bytes(codes[x+32768] for x in samples)))
    result.append('};\n')
    target = Path(folder)/'counter_assets.inc'
    text = ''.join(result)
    if not target.exists() or target.read_text() != text:
        target.write_text(text, encoding='ascii', newline='\n')


if __name__ == '__main__':
    emit(sys.argv[1])
