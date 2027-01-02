#!/usr/bin/env python3
"""Build a ShipBay reel from a JSON script. See README.md."""
import base64, json, os, subprocess, sys
from pathlib import Path
C = Path.home() / '.cache/shipbay-reels'
if Path(sys.prefix) != C / 'venv':
    os.execv(C / 'venv/bin/python', [str(C / 'venv/bin/python'), *sys.argv])
import numpy as np, soundfile as sf
from kokoro_onnx import Kokoro

here = Path(__file__).resolve().parent
media = here.parents[1] / 'site/assets/media'
spec_path, out = Path(sys.argv[1]), Path(sys.argv[2])
spec, name = json.loads(spec_path.read_text()), spec_path.stem
work = Path(f'/tmp/reel-{name}'); work.mkdir(exist_ok=True); out.mkdir(parents=True, exist_ok=True)
FPS, W, H, SR, GAP = 30, 1080, 1920, 24000, 0.22
MH, MY = 764, 560                       # media window height and top

# 1. voice, one clip per scene
tts = Kokoro(str(C / 'kokoro-v1.0.onnx'), str(C / 'voices-v1.0.bin'))
audio, t = [], 0.0
for i, s in enumerate(spec['scenes']):
    a, sr = tts.create(s['say'], voice=spec.get('voice', 'am_michael'), speed=spec.get('speed', 1.05), lang='en-us')
    assert sr == SR
    loud = np.flatnonzero(np.abs(a) > 0.01); a = a[max(0, loud[0] - 600):loud[-1] + 1200]
    d = len(a) / SR
    words = s.get('caption', s['say']).split()
    size = [len(w) + 2 + (4 if w[-1] in '.,?!' else 0) for w in words]
    at = np.concatenate([[0], np.cumsum(size)]) / sum(size) * d
    s['words'] = [{'w': w, 't': round(t + float(at[k]), 3)} for k, w in enumerate(words)]
    tail = 1.3 if i == len(spec['scenes']) - 1 else GAP
    s['t0'], s['t1'] = round(t, 3), round(t + d + tail, 3)
    audio += [a, np.zeros(int(tail * SR), a.dtype)]; t += d + tail
sf.write(work / 'voice.wav', np.concatenate(audio), SR)
frames = int(t * FPS)

# 2. see-through overlay frames from the page
if (work / 'ov').exists():
    for f in (work / 'ov').iterdir(): f.unlink()
(work / 'ov').mkdir(exist_ok=True)
font = next((C / 'archivo/files').glob('archivo-latin-wght-normal.woff2'))
for s in spec['scenes']:
    if s['show'] == 'photo':
        s['img'] = 'data:image/jpeg;base64,' + base64.b64encode((media / s['src']).read_bytes()).decode()
page = (here / 'page.html').read_text().replace('__FONT__', base64.b64encode(font.read_bytes()).decode()).replace('__SPEC__', json.dumps(spec))
(work / 'page.html').write_text(page)
subprocess.run(['node', str(here / 'render.cjs'), str(work), str(frames), str(FPS)], check=True)

# 3. footage under the overlay
cmd, fl, last, k = ['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', f'color=0x0F1B2A:s={W}x{H}:r={FPS}:d={t:.3f}'], [], '0:v', 1
for s in spec['scenes']:
    if s['show'] != 'video': continue
    d = s['t1'] - s['t0']
    cmd += ['-ss', str(s.get('start', 0)), '-t', f'{d:.3f}', '-i', str(media / s['src'])]
    fl.append(f"[{k}:v]crop=1080:{MH}:0:0,fps={FPS},setpts=PTS-STARTPTS+{s['t0']}/TB[v{k}];[{last}][v{k}]overlay=0:{MY}:enable='between(t,{s['t0']},{s['t1']})':eof_action=pass[b{k}]")
    last = f'b{k}'; k += 1
cmd += ['-framerate', str(FPS), '-i', str(work / 'ov/%05d.png'), '-i', str(work / 'voice.wav')]
fl.append(f'[{last}][{k}:v]overlay=0:0,format=yuv420p[v];[{k+1}:a]loudnorm=I=-15:TP=-1.5,aresample=48000[a]')
mp4 = out / f'{name}.mp4'
subprocess.run(cmd + ['-filter_complex', ';'.join(fl), '-map', '[v]', '-map', '[a]', '-t', f'{t:.3f}', '-c:v', 'libx264', '-crf', '19',
    '-preset', 'medium', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', str(mp4)], check=True)
subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', str(spec.get('cover_at', 1.2)), '-i', str(mp4), '-frames:v', '1', '-q:v', '2', str(out / f'{name}-cover.jpg')], check=True)
(out / f'{name}-caption.txt').write_text(spec['post'] + '\n')
print(f'{mp4}  {t:.1f}s')
