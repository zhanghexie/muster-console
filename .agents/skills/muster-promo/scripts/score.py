#!/usr/bin/env python3
"""Score a Muster edit from its per-language scene timeline, leaving the replaceable CTA silent."""
import argparse
import json
import math
from pathlib import Path
import subprocess
import wave

import numpy as np

EDIT = Path(__file__).resolve().parent
SOURCE = EDIT.parent/'assets/audio/recorded-sfx'
RATE = 48000
TAU = 2 * math.pi
CHORDS = [(45,52,57,60,64),(41,48,53,57,60),(48,55,60,64,67),(43,50,55,59,62)]

# Cues are fractions of each edited shot. Both languages have the same action order.
# If the editor supplies cues for a scene, those exact seconds override the defaults.
CUES = {
    'open': [('click',66/210),('slide',145/210)],
    'catalog': [('click',.30)],
    'codex': [('click',.33)],
    'claude': [('click',.33)],
    'overview': [('click',.18),('slide',.22)],
    'parallel': [('slide',.28),('double',.53)],
    'mail': [('mail-out',.31),('mail-in',.76)],
    'board': [('click',.18),('click',.75)],
    'terminal': [('click',.25),('click',.75)],
    'review': [('slide',.37),('slide',.78)],
    'todo': [('click',.30),('click',.79)],
    'handoff': [('click',.14),('slide',.30),('click',.73)],
    'extensions': [('click',.73)],
    'little': [('slide',.08)],
}

def axis(d):
    return np.arange(max(1,round(d*RATE)),dtype=float)/RATE

def pitched(midi, length, decay=7.0):
    t=axis(length)
    a=TAU*(440*2**((midi-69)/12))*t
    amplitude=(.77*np.sin(a)+.18*np.sin(2.004*a)+.05*np.sin(3.01*a))
    env=np.minimum(t/.009,1)*np.exp(-t*decay)*np.clip((length-t)/.08,0,1)
    return amplitude*env

def wash(midi, length):
    t=axis(length)
    a=TAU*(440*2**((midi-69)/12))*t
    env=np.minimum(t/.33,1)*np.minimum((length-t)/.63,1)
    return (.47*np.sin(a)+.33*np.sin(a*1.003)+.2*np.sin(2*a+.3))*np.maximum(env,0)

def kick():
    t=axis(.27)
    return np.sin(TAU*(43*t+1.41*(1-np.exp(-32*t))))*np.minimum(t/.008,1)*np.exp(-15*t)

def tap(rng,duration=.071):
    t=axis(duration)
    freqs=np.fft.rfftfreq(len(t),1/RATE)
    spec=np.fft.rfft(rng.normal(size=len(t)))
    spec*=np.minimum(1,(freqs/730)**2)/(1+(freqs/4100)**6)
    noise=np.fft.irfft(spec,len(t))
    sig=.69*noise/(np.max(np.abs(noise))+.001)+.31*np.sin(TAU*1150*t)
    return sig*np.minimum(t/.004,1)*np.exp(-82*t)*np.minimum((duration-t)/.014,1)

def put(bus, second, samples, gain, pan=0, until=None):
    start=round(second*RATE)
    first=max(0,-start)
    start=max(0,start)
    stop=len(bus) if until is None else min(round(until*RATE),len(bus))
    length=min(len(samples)-first,stop-start)
    if length<=0:
        return
    fragment=samples[first:first+length]*gain
    bus[start:start+length,0]+=fragment*math.sqrt((1-pan)/2)
    bus[start:start+length,1]+=fragment*math.sqrt((1+pan)/2)

def sample(path, duration):
    raw=subprocess.check_output(['ffmpeg','-v','error','-i',str(path),'-ar',str(RATE),'-ac','1','-f','f32le','-'])
    sound=np.frombuffer(raw,dtype='<f4').copy()
    sound-=sound.mean()
    peak=float(np.max(np.abs(sound)))
    active=np.flatnonzero(abs(sound)>peak*.075)
    if not active.size:
        raise ValueError(f'Silent recording: {path}')
    first=max(0,int(active[0])-650)
    last=min(len(sound),int(active[-1])+900,first+round(duration*RATE))
    sound=sound[first:last].copy()
    sound/=np.max(np.abs(sound))
    tail=min(len(sound),round(.022*RATE))
    edge=min(50,len(sound))
    sound[:edge]*=np.linspace(0,1,edge)
    sound[-tail:]*=np.linspace(1,0,tail)
    return sound

def music_track(bus, scenes, end):
    rng=np.random.default_rng(367)
    bass_drum=kick()
    brush=tap(rng)
    light_brush=tap(rng,.052)
    # Ease into the product's opening view, then bring in the repeatable V3 motif.
    little=next((s['start'] for s in scenes if s['id']=='little'),end-4)
    release=max(0,end-1.40)
    for bar, origin in enumerate(np.arange(0,release,4)):
        ch=CHORDS[bar%len(CHORDS)]
        for i,pitch in enumerate(ch[1:]):
            put(bus,origin,wash(pitch,min(4.22,end-origin)),.040,(-1)**i*.34,until=end)
        for beat in range(8):
            when=origin+beat*.5
            if when>=release:
                break
            if beat%2==0 and when>=1:
                put(bus,when,bass_drum,.21 if when>5.9 else .115)
            if beat in (0,3,4,7):
                put(bus,when,pitched(ch[0] if beat!=7 else ch[1],.46,6),.145 if when>2 else .080)
            if when>=2:
                pat=(2,4,3,4,2,1,3,4)
                pitch=ch[pat[beat]]+(12 if beat in (1,5,7) else 0)
                level=.089 if beat in (0,3,4,7) else .052
                put(bus,when+.248,pitched(pitch,.43,8),level,(-1)**beat*.34)
                put(bus,when+.423,pitched(pitch,.36,9),.018,-(-1)**beat*.50)
                if beat%2:
                    put(bus,when,brush,.078,-.12)
                if when>5 and (when<little or beat%2==0):
                    put(bus,when+.247,light_brush,.030,.32)
    # Complete the final chord inside the body so a future link card can be replaced cleanly.
    for j, pitch in enumerate((57,64,69)):
        coda_at=max(0,end-1.25+j*.105)
        put(bus,coda_at,pitched(pitch,min(1.1,end-coda_at),3.7),.097,j*.14-.15,until=end)
    smooth=min(round(.37*RATE),round(end*RATE))
    if smooth:
        bus[:smooth]*=np.sin(np.linspace(0,math.pi/2,smooth))[:,None]**2
    tail=min(round(1.10*RATE),round(end*RATE))
    if tail:
        finish=round(end*RATE)
        bus[finish-tail:finish]*=np.cos(np.linspace(0,math.pi/2,tail))[:,None]**2
    bus[round(end*RATE):]=0

def sound_effects(bus, scenes, end, folder):
    original = {
        'click':sample(folder/'fs-746167.mp3',.31),
        'double':sample(folder/'fs-534104.mp3',.40),
        'slide':sample(folder/'fs-648387.mp3',.45),
    }
    # The paper rustle follows the envelope, panned modestly between sender and receiver.
    sounds = {**original,'mail-out':original['slide'], 'mail-in':original['slide'][::-1].copy()}
    gain = {'click':.14,'double':.135,'slide':.079,'mail-out':.115,'mail-in':.10}
    for scene in scenes:
        if scene['id']=='end':
            continue
        start, length = scene['start'],scene['duration']
        candidates=[(kind,length*f) for kind,f in CUES.get(scene['id'],[])]
        if 'cues' in scene:
            candidates=[(x['kind'],float(x['at'])) for x in scene['cues']]
        for j,(kind,offset) in enumerate(candidates):
            if kind not in sounds or offset<0 or offset>=length:
                raise ValueError(f'Invalid cue for {scene["id"]}: {kind} {offset}')
            pan=-.37 if kind=='mail-out' else .37 if kind=='mail-in' else .12*(-1)**j
            put(bus,start+offset,sounds[kind],gain[kind],pan,until=end)
    cut=round(end*RATE);tail=min(round(.08*RATE),cut)
    if tail:
        bus[cut-tail:cut]*=np.linspace(1,0,tail)[:,None]
    bus[cut:]=0

def write_wav(path, bus, gain):
    temporary=path.with_suffix('.part.wav')
    with wave.open(str(temporary),'wb') as writer:
        writer.setparams((2,2,RATE,0,'NONE','not compressed'))
        for i in range(0,len(bus),RATE):
            frames=np.rint(np.clip(bus[i:i+RATE]*gain,-1,1)*32767).astype('<i2')
            writer.writeframesraw(frames.tobytes())
    temporary.replace(path)

def render(path, source):
    timeline = json.loads(path.read_text())
    scenes = timeline['scenes'] if isinstance(timeline,dict) else timeline
    if not scenes or scenes[-1]['id']!='end':
        raise ValueError('The last timeline scene must be the replaceable end card.')
    for scene in scenes:
        if not all(math.isfinite(float(scene[k])) for k in ('start','duration')) or scene['duration']<=0 or scene['start']<0:
            raise ValueError(f'Invalid scene timing: {scene}')
    total=float(timeline['seconds']) if isinstance(timeline,dict) else float(scenes[-1]['start']+scenes[-1]['duration'])
    body=float(scenes[-1]['start'])
    if total<=0 or body<=0 or body>=total or abs(scenes[-1]['start']+scenes[-1]['duration']-total)>.05:
        raise ValueError('The end-card boundaries do not match the timeline duration.')
    count=round(total*RATE)
    score=np.zeros((count,2),dtype=np.float32)
    fx=np.zeros_like(score)
    music_track(score,scenes,body)
    sound_effects(fx,scenes,body,source)
    score+=fx
    gain=min(2.65,.83/max(float(np.max(abs(score))),float(np.max(abs(fx))),.001))
    write_wav(path.parent/'mix.wav',score,gain)
    write_wav(path.parent/'fx.wav',fx,gain)
    print(f'{path.parent.name}: {count} stereo frames, {total:.3f}s. Silent end card starts at {body:.3f}s.',flush=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('timelines',type=Path,nargs='+')
    parser.add_argument('--sample-dir',type=Path,default=SOURCE)
    args=parser.parse_args()
    for timeline in args.timelines:
        render(timeline.resolve(),args.sample_dir.resolve())
