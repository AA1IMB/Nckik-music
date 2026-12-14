"""《落日回声》原创配乐。120 BPM，合成器、打击乐与转场同一时钟。"""
from pathlib import Path
import sys
import numpy as np
from scipy.signal import butter, sosfilt, fftconvolve
from scipy.io import wavfile
root=Path(__file__).resolve().parents[1]/'.tmp'/'film'
root.mkdir(parents=True,exist_ok=True)
sr=48000
extended='--android' in sys.argv
vertical='--vertical' in sys.argv
if extended and vertical:raise SystemExit('请选择一种成片尺寸')
suffix='-vertical' if vertical else '-android' if extended else ''
seconds=24 if vertical else 56 if extended else 32
frames=seconds*sr
rng=np.random.default_rng(97)
tau=2*np.pi
def track(): return np.zeros((frames,2))
beat,low,pads,keys,fx=track(),track(),track(),track(),track()
def time(sec): return np.arange(round(sec*sr))/sr
def osc(p): return np.sin(tau*p)
def hz(m):return 440*2**((m-69)/12)
def env(t,a,r):
    return np.minimum(t/a,1)*np.minimum((t[-1]-t)/r,1)
def add(bus,when,s,amp=1,pan=0):
    i=round(when*sr)
    if i>=frames:return
    L=min(len(s),frames-i)
    bus[i:i+L]+=s[:L,None]*amp*np.sqrt([1-pan,1+pan])
def fil(x,f,kind='lowpass'):
    return sosfilt(butter(2,f,btype=kind,fs=sr,output='sos'),x)
def kick(w,v=1):
    t=time(.44)
    s=osc(49*t-2.45*np.exp(-45*t)-.64*np.exp(-340*t))
    s=np.tanh(1.6*s)*np.exp(-8*t)+.29*fil(rng.normal(size=len(t)),6800)*np.exp(-440*t)
    add(beat,w,s*env(t,.0006,.075),.77*v)
def hat(w,v,d=.05):
    t=time(d*2.7)
    s=fil(fil(rng.normal(size=len(t)),13500),7200,'highpass')
    add(beat,w,s*np.exp(-t/d)*env(t,.001,.03),v,rng.uniform(-.44,.44))
def clap(w,v):
    t=time(.32)
    s=fil(rng.normal(size=len(t)),[1100,8400],'bandpass')
    for i in range(3):
        add(beat,w-.018+i*.009,np.roll(s,i*60)*np.exp(-t/[.004,.005,.048][i])*env(t,.001,.02),v*.22,(i-1)*.32)
    add(beat,w,osc(t*181-.4*np.exp(-100*t))*np.exp(-30*t)*env(t,.001,.03),v*.25)
def bass(w,m,d,v=1):
    t=time(d)
    phase=hz(m)*t-.07*np.exp(-87*t)
    s=osc(phase)+.34*osc(phase*2+.02)+.15*osc(phase*3)+.06*osc(phase*5)
    add(low,w,np.tanh(1.4*s)*env(t,.009,.056)*np.exp(-.95*t),v*.43)
def bell(w,m,v,pan=0,d=1.45):
    t=time(d);p=hz(m)*t
    bright=.24*np.exp(-10*t)+.026
    s=osc(p+bright*osc(2.002*p))+.42*osc(2.001*p)*np.exp(-4*t)+.14*osc(3*p)*np.exp(-4*t)
    s=s*np.exp(-3.45*t)*env(t,.004,.18)
    add(keys,w,s,.27*v,pan)
    add(keys,w+.011,s,.074*v,-pan)
def cloud(w,notes,v,d=2.6):
    t=time(d)
    for j,m in enumerate(notes):
        for k in [-1,1]:
            p=hz(m+.055*k)*t+rng.random()+.009*osc(3.3*t+k*.2)
            s=sum(osc(p*i)*i**-1.38 for i in range(1,9))
            add(pads,w,s*env(t,.14,.77)*(.81+.19*osc(.5*t)),v*.058,k*.79)
def sweep(w,d,reverse,v):
    t=time(d)
    for k in [-1,1]:
        s=fil(rng.normal(size=len(t)),[650,7900],'bandpass')*(t/d)**3*env(t,.08,.042)
        add(fx,w,s[::-1] if reverse else s,v,k*.89)
def shimmer(w,m,v):
    t=time(.54)
    for k in [-1,1]:
        p=t*hz(m+k*.075)
        s=osc(p)+.29*osc(2*p)+.16*osc(3*p)+.14*osc(4*p)
        add(keys,w,s*env(t,.029,.23)*np.exp(-3.3*t),.076*v,k*.69)
chords=[
 (38,[50,57,61,64,66],[73,76,78,81]),
 (40,[52,56,59,64,66],[71,76,78,80]),
 (37,[49,56,59,64,68],[73,76,80,83]),
 (30,[54,57,61,64,68],[73,76,78,81]),
]
tune=[
 [(0,81),(.375,80),(.75,76),(1.5,73)],
 [(0,71),(.375,73),(.75,76),(1.5,68),(1.75,71)],
 [(0,73),(.75,76),(1,80),(1.375,83)],
 [(0,81),(.375,80),(.75,76),(1.25,73),(1.75,68)]
]
for bar in range(seconds//2-1):
    # 安卓段先保留轻打击乐和高音，再回到原来的主旋律。
    bridge=extended and 12<=bar<24
    b=bar-12 if extended and bar>=20 else bar-8 if bridge else bar
    if vertical:b=bar+4
    start=bar*2
    rootnote,harmony,top=chords[b%4]
    if b==14:rootnote,harmony,top=33,[45,52,56,59,61,64],[73,76,80,81]
    cloud(start,harmony,.95 if b<2 else 1.18,3.65 if b==14 else 2.63)
    if b in (0,1,8,14) or (bridge and bar in [12,13]):
        kick(start,.84)
        bass(start,rootnote,1.69,.82)
        if b!=14:hat(start+1.25,.095,.09)
    else:
        for k in range(4):
            if (b in [7,13] and k==3):continue
            w=start+k*.5
            kick(w)
            hat(w+.25,.124,.072 if k%2==0 else .102)
            hat(w+.125,.044,.024)
            hat(w+.375,.062,.026)
            if k%2:clap(w,1.08)
        for k,m,d,v in [(0,0,.39,1),(.402,12,.14,.48),(.64,0,.3,1),(1,0,.22,.92),(1.244,7,.212,.78),(1.61,0,.34,1)]:
            bass(start+k,rootnote+m,d,v)
    if b in [3,5,7,9,11,13]:
        for j in range(4):hat(start+1.75+j*.0625,.042+j*.025,.027)
    if b in [2,3,4,5,6,7,9,10,11,12,13]:
        for j in range(8):
            m=top[[0,1,2,1,3,2,0,1][j]]
            bell(start+j*.25,m-12,.31 if j%2 else .19,.54*osc(j*.17))
    phrase=tune[b%4]
    if bridge:
        phrase=[
            [(0,73),(.5,76),(.875,81),(1.5,78)],
            [(0,76),(.5,71),(1,68),(1.5,71)],
            [(0,73),(.375,80),(.75,76),(1.25,71),(1.625,73)],
            [(0,76),(.5,73),(.875,69),(1.5,68)],
            # 玻璃主题用高八度的钟音回应主旋律。
            [(0,81),(.25,85),(.75,88),(1.25,85),(1.625,81)],
            [(0,83),(.375,80),(.75,76),(1.5,71)],
            [(0,76),(.25,80),(.75,83),(1.25,88),(1.625,83)],
            [(0,81),(.375,80),(.75,76),(1.25,73),(1.75,68)],
            [(0,69),(.75,73),(1,76),(1.5,81)],
            [(0,80),(.375,78),(.75,76),(1.5,71)],
            [(0,73),(.5,71),(.875,68),(1.5,76)],
            [(0,78),(.375,80),(.75,81),(1.25,85),(1.75,83)],
        ][bar-12]
    if b==13:phrase=[(0,80),(.375,76),(.75,71),(1.25,76),(1.5,80)]
    if b==14:phrase=[(0,81),(.25,76),(.5,73),(1,69)]
    for k,m in phrase:
        v=.92 if k==0 else .67
        bell(start+k,m,v,(-.2 if k<1 else .23))
        if 4<=b<8 or 10<=b<14:shimmer(start+k,m-12,1.23*v)
    if b in [1,7,9,13]:
        for k in range(3):clap(start+1.5+k*.125,.33+.16*k)
cuts=[2,4,8,12,16,20,21.5,22.5,24,28]+([32,36,40,44,48,52] if extended else [])
for w in ([4,5.5,7,10.5,14,17,20,22] if vertical else cuts):
    sweep(w-(.48 if w in [21.5,22.5] else .96),.48 if w in [21.5,22.5] else .96,False,.088)
    sweep(w,1.51,True,.065)
impacts=[0,4,12,20,28]+([32,40,48,52] if extended else [])
for w in ([0,4,7,14,20] if vertical else impacts):
    t=time(1.65)
    add(fx,w,osc(38*t-4.6*np.exp(-8*t))*env(t,.005,.42)*np.exp(-3*t),.36)
# 交叉延迟、左右独立的混响尾音和底鼓避让
delay=track()
for j in range(1,6):
    off=round(sr*.375*j)
    delay[off:]+=keys[:-off,::(-1 if j%2 else 1)]*.34**j
room=track()
for k in range(2):
    t=time(2.62)
    ir=fil(rng.normal(size=len(t)),[280,7200],'bandpass')*np.exp(-t*2.6)*env(t,.042,.1)
    ir/=np.linalg.norm(ir)
    room[:,k]=fftconvolve(keys[:,k]+.44*pads[:,k]+.12*beat[:,k],ir)[:frames]*.32
t=time(seconds)
pump=(1-.52*np.exp(-(t%.5)*12))[:,None]
mix=beat+fx+low*pump+pads*pump+(keys+delay+room)*(.52+.48*pump)
mix=np.tanh(mix*1.09)*.91*env(t,.004,1.77)[:,None]
wavfile.write(root/f'score{suffix}.wav',sr,np.int16(mix*32767))
# 每帧分析实际配乐的对数频带，供频谱动画使用。
spec=[]
bins=np.geomspace(47,15000,49)
freq=np.fft.rfftfreq(4096,1/sr)
mono=np.pad(mix.mean(axis=1),2048)
for k in range(0,frames,800):
    fft=np.abs(np.fft.rfft(mono[k:k+4096]*np.hanning(4096)))
    spec.append([np.max(fft[(freq>=a)&(freq<b)],initial=np.interp(a,freq,fft)) for a,b in zip(bins,bins[1:])])
spec=np.array(spec)
spec=np.clip((spec/np.maximum(8,np.percentile(spec,98,axis=0)))**.57,0,1)
for i in range(1,len(spec)):spec[i]=np.maximum(spec[i],spec[i-1]*.9)
np.save(root/f'spectrum{suffix}.npy',spec)
