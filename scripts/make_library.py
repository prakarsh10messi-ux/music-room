"""Synthesises the bundled royalty-free tracks from scratch, so there is nothing to license.
Run: python3 scripts/make_library.py   (needs numpy and ffmpeg)"""
import json, os, subprocess, numpy as np
SR = 44100
OUT = os.path.join(os.path.dirname(__file__), '..', 'library')
rng = np.random.default_rng(7)
hz = lambda m: 440 * 2 ** ((m - 69) / 12)

def env(n, a, d):
    t = np.arange(n) / SR
    return np.minimum(1, t / a) * np.exp(-t / d)
def add(buf, at, s, pan=0.0, g=1.0):
    i = int(at * SR); s = s[:max(0, buf.shape[0] - i)]
    buf[i:i+len(s), 0] += s * g * np.sqrt((1 - pan) / 2); buf[i:i+len(s), 1] += s * g * np.sqrt((1 + pan) / 2)
def kick():
    t = np.arange(int(.32*SR))/SR; return np.sin(2*np.pi*(46*t + 14*(1-np.exp(-t*28))/2.8))*np.exp(-t/.11)
def clap():
    n = int(.2*SR); x = rng.normal(size=n); x = np.diff(x, prepend=0); return x*env(n, .001, .045)*.5
def hat(d=.025):
    n = int(.08*SR); x = np.diff(np.diff(rng.normal(size=n), prepend=0), prepend=0); return x*env(n, .001, d)*.2
def tone(m, dur, kind='saw', a=.005, d=.3, bright=6):
    n = int(dur*SR); t = np.arange(n)/SR; f = hz(m); s = np.zeros(n)
    for k in range(1, bright+1):
        if kind == 'square' and k % 2 == 0: continue
        if f*k < 16000: s += np.sin(2*np.pi*f*k*t + k)/k * np.exp(-t*k*.6)
    return s*env(n, a, d)
def pad(ms, dur):
    n = int(dur*SR); t = np.arange(n)/SR; L = np.zeros(n)
    for m in ms:
        for c in (-.06, .05):
            for k in (1,2,3): L += np.sin(2*np.pi*hz(m+c)*k*t + c*9)/k**1.7
    e = np.minimum(1, np.minimum(t/.5, (dur-t)/.5)); return L*e/len(ms)
def echo(b, delay, fb=.35, n=4):
    out = b.copy(); d = int(delay*SR)
    for i in range(1, n+1):
        w = b[:-d*i] * fb**i
        out[d*i:] += w[:, ::-1] if i % 2 else w
    return out

def song(bpm, bars, chords, scale, style):
    beat = 60/bpm; N = int((bars*4*beat + 1.5)*SR)
    drums, synth, bass, pads = (np.zeros((N, 2)) for _ in range(4))
    K = kick(); duck = np.ones(N)
    for b in range(bars):
        t0 = b*4*beat; ch = chords[b % len(chords)]; sec = b/bars
        full = .12 < sec < .92; drop = .5 < sec < .58
        add(pads, t0, pad(ch, 4*beat+.3), 0, .30)
        if full and not drop:
            for q in range(4):
                if style != 'slow' or q in (0, 2):
                    add(drums, t0+q*beat, K, 0, 1.0)
                    i = int((t0+q*beat)*SR); m = int(.26*SR); duck[i:i+m] = np.minimum(duck[i:i+m], (.35+.65*np.linspace(0,1,m)**.8)[:len(duck[i:i+m])])
                if q % 2: add(drums, t0+q*beat, clap(), 0, .55)
                add(drums, t0+(q+.5)*beat, hat(.04), .3, .8)
                add(drums, t0+(q+.25)*beat, hat(), -.3, .4); add(drums, t0+(q+.75)*beat, hat(), -.2, .4)
        if full:
            for s in range(8):
                if style == 'slow' and s % 3: continue
                add(bass, t0+s*beat/2, tone(ch[0]-24+(12 if s % 4 == 3 else 0), beat*.5, 'square', d=.22, bright=7), 0, .42)
        r = np.random.default_rng(100 + b % 4 + (8 if sec > .5 else 0))
        if sec > .06:
            for s in range(16):
                if r.random() < (.36 if style == 'slow' else .5):
                    m = scale[r.integers(len(scale))]
                    add(synth, t0+s*beat/4, tone(m, .6, 'saw', d=.16, bright=5), r.uniform(-.6,.6), .22)
    mix = drums + (bass + pads)*duck[:, None] + echo(synth, beat*.75)*(.5+.5*duck[:, None])
    fade = np.ones(N); f = int(3*SR); fade[-f:] = np.linspace(1, 0, f)**1.5
    mix = np.tanh(mix*fade[:, None]*1.15); return mix/np.abs(mix).max()*.89

def click(dur=60):
    """Two ticks a second with a higher tick every two seconds: makes any misalignment between phones obvious."""
    b = np.zeros((dur*SR, 2))
    for i in range(dur*2):
        n = int(.03*SR); t = np.arange(n)/SR
        add(b, .25+i*.5, np.sin(2*np.pi*(2400 if i % 4 == 0 else 1400)*t)*np.exp(-t/.006), 0, 1.2)
    return b*.8

cat = []
def save(id, title, artist, audio, codec):
    ext = 'flac' if codec == 'flac' else 'mp3'; f = f'{id}.{ext}'
    p = subprocess.run(['ffmpeg','-y','-loglevel','error','-f','f32le','-ar',str(SR),'-ac','2','-i','-',
        *(['-c:a','flac'] if ext == 'flac' else ['-c:a','libmp3lame','-b:a','192k']),
        '-metadata',f'title={title}','-metadata',f'artist={artist}', os.path.join(OUT,f)], input=audio.astype('<f4').tobytes(), check=True)
    cat.append(dict(id=id, title=title, artist=artist, file=f, durationSec=round(len(audio)/SR, 3), license='Generated for this app, free to use'))
save('night-bus', 'Night Bus', 'Library Originals', song(118, 56, [[57,60,64,67],[53,57,60,64],[48,55,60,64],[55,59,62,67]], [69,72,74,76,79,81], 'house'), 'mp3')
save('rooftop', 'Rooftop, 2 AM', 'Library Originals', song(86, 36, [[50,57,60,65],[55,58,62,65],[48,55,58,64],[53,57,60,64]], [65,67,69,72,74,77], 'slow'), 'mp3')
save('all-of-us', 'All of Us at Once', 'Library Originals', song(126, 60, [[52,59,64,67],[48,55,60,64],[55,59,62,67],[50,57,62,66]], [71,74,76,78,79,83], 'house'), 'mp3')
save('sync-check', 'Sync check', 'Ticks for lining up phones by ear', click(), 'flac')
json.dump(cat, open(os.path.join(OUT,'library.json'),'w'), indent=2)
