"""安卓竖屏短片。复用模拟器录屏和原创配乐，按 9:16 单独设计镜头。"""
import sys,subprocess
from math import sin,cos,pi
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from PyQt5.QtCore import Qt
from PyQt5.QtGui import QPainter,QImage,QPen,QLinearGradient,QPainterPath
import render as film
from render import (out,work,ff,R,P,zh,en,mono,red,cream,ink,col,rect,line,dot,
                    ring,clip,glow,shade,txt,enter,logo,iconwave,grooves,ease,
                    smooth,clamp,hardware,spectrum_bars,decode_mobile)

W,H=1080,1920
fps=60
film.spectrum=np.load(work/'spectrum-vertical.npy')
# 原始实录先按 60 帧剪辑。两段迷你播放器以同一个起点同步读取。
shots=[
    (240,'android-glass.mp4',240),
    (180,'android-glass.mp4',30),
    (210,'android-stage.mp4',30),
    (210,'android-stage.mp4',240),
    (180,'android-stage.mp4',510),
    (180,'android-stage.mp4',750),
    (240,'android-stage.mp4',960),
]
starts=np.cumsum([0]+[s[0] for s in shots]).tolist()
assert starts[-1]==len(film.spectrum)==24*fps

def fade(y1,y2,c,a=1):
    g=QLinearGradient(0,y1,0,y2)
    g.setColorAt(0,col(c,0));g.setColorAt(1,col(c,a))
    p.fillRect(R(0,min(y1,y2),W,abs(y1-y2)),g)
def paper():
    p.save();p.translate(W,0);p.rotate(90)
    film.picture('paper',0,0,H,W);p.restore()
def brand(dark=True):
    color=cream if dark else ink
    accent='#ff644b' if dark else red
    logo(78,170,45,accent)
    txt('Nckik’s music',131,209,42,color,en,87,-1)
    iconwave(705,196,accent,.84)
    txt('ANDROID',752,206,28,color,en,75,2)
def window(im,source,x,y,w,r=42,outline=True):
    h=w*source[3]/source[2]
    p.save()
    shade(x,y,w,h,r,44)
    clip(x,y,w,h,r)
    p.drawImage(R(x,y,w,h),im,R(*source))
    p.restore()
    if outline:
        p.save();p.setBrush(Qt.NoBrush);p.setPen(QPen(col('#fff9f3',.36),2))
        p.drawRoundedRect(R(x+1,y+1,w-2,h-2),r,r);p.restore()
def stars(t,seed=2):
    for j in range(103):
        x=12+(j*743+seed*9)%1052
        y=31+(j*293+seed*13)%1873+9*sin(j+t)
        dot(x,y,1.3+.7*(j%3),cream,.22+.19*cos(t*2+j))
def chevron(x,y,angle,t,color):
    p.save();p.translate(x,y);p.rotate(angle)
    for j in range(3):
        a=.52+.44*cos(6*t-j*1.1)
        line(0,-17,17,0,color,6,a);line(17,0,0,17,color,6,a)
        p.translate(25,0)
    p.restore()
def compare(t):
    rect(0,0,W,H,'#101021')
    glow(110+130*sin(t),426,1190,'#4947aa',.83)
    glow(890,1310+125*cos(t),1030,'#cf433a',.72)
    brand()
    txt('安卓听歌，你选哪种？',68,355,85,cream,zh,75,-3)
    for i,(im,title,desc,accent) in enumerate([
        (film.mobile,'毛玻璃','柔和磨砂','#bec7ff'),
        (film.liquid,'液态玻璃','边缘折射','#ffb49c')
    ]):
        y=490+518*i
        p.save()
        txt(title,77,y,62,accent,zh,75,-2)
        txt(desc,899,y-4,37,cream,zh,50,2,1,.88)
        # 放大相同的滚动区域，保留完整的迷你播放条。
        window(im,(0,0,864,388),75,y+29,830,42)
        p.restore()
    txt('实时折射需 Android 13 及以上，并关闭低动效模式',76,1508,30,cream,zh,50,0,0,.79)
    spectrum_bars(42,1738,1000,110,89,'#ffad99',.12)
def theme(t):
    rect(0,0,W,H,'#131328')
    glow(112,1245,1500,'#614bbf',.81)
    glow(980,470,1040,'#ed573a',.73)
    brand()
    enter(t+.09,'两种材质，一键切换',66,378,88,cream,zh,75,-3)
    enter(t-.06,'设置  /  外观  /  主题与配色',77,464,44,'#ffc7aa',zh,63,1)
    y=548+119*(1-ease(t/.59))
    window(film.mobile,(25,360,814,960),73,y,836,49)
    # 真实点按前给出一个收拢的光圈，落点位于液态玻璃选项。
    a=smooth((t-.80)/.22)*(1-smooth((t-1.51)/.25))
    if a:
        r=82-48*smooth((t-.92)/.58)
        ring(682,y+918,r,cream,4,.85*a)
        dot(682,y+918,16,cream,a*.37)
    fade(1560,H,'#0a0b1d',.84)
def player(t):
    paper()
    glow(826,1338,1287,'#ffa67f',.74)
    brand(False)
    enter(t+.1,'约 2.5 MB',62,397,147,red,zh,75,-5)
    enter(t-.08,'安卓安装包  /  arm64-v8a',77,468,42,ink,zh,63)
    k=smooth((t-.78)/.93)
    for j in range(16):
        ring(511,1128,345+j*16+43*k+7*sin(t*2+.22*j),red,1.8,.43-j*.019)
    h=1108+70*k
    x=493-h*.225
    y=531-20*k+195*(1-ease(t/.58))
    hardware(x,y,h)
    if k<1:
        p.save();p.setOpacity(1-k)
        chevron(832,1395,-90,t,red)
        txt('上滑',832,1463,38,ink,zh,75,0,.5)
        p.restore()
    fade(1590,1919,'#a9281a',.41)
def lyrics(t):
    rect(0,0,W,H,'#170d10')
    glow(240,488,1138,'#b6351b',.88)
    glow(898,1708,979,'#f16132',.46)
    brand()
    enter(t+.08,'左滑进入歌词页',70,373,96,cream,zh,75,-3)
    chevron(874,337,180,t,'#ff997b')
    k=ease(t/1.25)
    w=663+163*k
    # 从封面到歌词只改变取景范围，保留应用的手势动画。
    x=490-w/2
    window(film.mobile,(0,72,864,1200),x,466-26*k,w,56)
    fade(1420,1592,'#201013',.95)
    fade(1660,1592,'#201013',.95)
    spectrum_bars(33,1740,1010,82,75,'#ff795b',.26)
def quality(t):
    paper()
    brand(False)
    enter(t+.08,'四档在线音质',67,366,94,ink,zh,75,-3)
    enter(t-.04,'最高支持 Hi-Res',72,484,83,red,zh,75,-2)
    spectrum_bars(23,638,1048,112,91,red,.8)
    y=767+185*(1-ease(t/.51))
    window(film.mobile,(0,732,864,710),74,y,832,47)
    txt('可用音质取决于音源与账号权限',78,1520,35,ink,zh,50,0,0,.82)
def night(t):
    rect(0,0,W,H,'#0c1025')
    glow(830,680,1160,'#4a54ae',.61)
    glow(50,1710,1132,'#984565',.63)
    stars(t)
    brand()
    enter(t+.07,'睡眠定时',69,414,123,cream,zh,75,-4)
    enter(t-.06,'定时暂停，或听完这首再停',76,529,51,'#ffdbb1',zh,63,-1)
    moon=QPainterPath();moon.addEllipse(P(822,362),87,87)
    cut=QPainterPath();cut.addEllipse(P(792-6*cos(t),322),83,83)
    p.fillPath(moon.subtracted(cut),col('#ffdfae'))
    y=585+118*(1-ease(t/.52))
    window(film.mobile,(0,853,864,993),79,y,820,48)
    fade(1550,1920,'#0d1026',.7)
def outro(t):
    paper()
    glow(951,1069,1253,'#f89d7e',.71)
    logo(74,184,76,red)
    txt('ANDROID',164,242,38,ink,en,75,3)
    enter(t+.1,'Nckik’s music',60,434,127,ink,en,87,-4)
    if t<2:
        p.save();p.setOpacity(1-smooth((t-1.73)/.27))
        enter(t-.05,'把喜欢的歌，放在一起。',76,547,60,red,zh,75,-1)
        p.restore()
    else:
        enter(t-2,'毛玻璃，还是液态玻璃？',76,547,62,red,zh,75,-1)
    k=ease(t/.76)
    grooves(846+(1-k)*636,1211,1110+17*t,t*96)
    p.save()
    p.translate(385-615*(1-k),1165)
    p.rotate(-7+1.05*t)
    hardware(-232,-515,1030)
    p.restore()
    fade(1490,H,'#160a10',.88)
scenes=[compare,theme,player,lyrics,quality,night,outro]
def poster():
    rect(0,0,W,H,'#101020')
    glow(42,619,1300,'#5d50cc',.88)
    glow(1001,1177,1267,'#e84e32',.79)
    for i in range(13):
        ring(590,1265,360+i*29,cream,1.6,.19-.009*i)
    logo(89,325,53,'#ff5944')
    txt('Nckik’s music',149,372,51,cream,en,87,-1)
    txt('毛玻璃',74,555,147,cream,zh,75,-5)
    txt('VS',543,549,86,'#ffb999',en,87,-4)
    txt('液态玻璃',72,724,161,'#ffad90',zh,75,-6)
    txt('安卓音乐播放器',86,818,48,cream,zh,63,3)
    grooves(806,1390,1150,-9)
    p.save();p.translate(387,1492);p.rotate(-7)
    hardware(-264,-590,1180)
    p.restore()
    fade(1620,H,'#0b0918',.83)
def paint(scene,i,cover=False):
    global p
    film.frame=starts[scene]+i
    image=QImage(W,H,QImage.Format_RGB32)
    image.fill(col(ink))
    p=film.p=QPainter(image)
    p.setRenderHints(QPainter.Antialiasing|QPainter.SmoothPixmapTransform|QPainter.TextAntialiasing)
    try:
        if cover:poster()
        else:
            scenes[scene](i/fps)
            # 节拍处的短转场，玻璃对照、滚动歌词直接切入。
            n=shots[scene][0]
            cut=scene if i<13 else scene+1
            offset=i if i<13 else i-n
            if -13<offset<13 and cut in (2,4,6):
                if cut==4:
                    radius=1230*smooth(1-abs(offset)/13)
                    if offset<0:dot(480,930,radius,red)
                    else:
                        mask=QPainterPath();mask.addRect(R(0,0,W,H))
                        mask.addEllipse(P(480,930),1230-radius,1230-radius)
                        p.fillPath(mask,col(red))
                else:
                    y=2340*offset/13
                    p.save()
                    if cut==2:p.translate(W,H);p.rotate(180)
                    p.rotate(-7)
                    rect(-330,y-64,1710,2210,ink)
                    rect(-330,y-144,1710,2160,red)
                    p.restore()
    finally:p.end()
    return image

def recorded(scene,offset=0,count=None):
    n,file,start=shots[scene]
    n=count or n
    if scene==0:
        # 让封面已经透过玻璃的画面出现在首帧，再让两段相同的滚动动作同步往返。
        indices=[abs(i-105)+62 for i in range(offset,offset+n)]
        lo,hi=min(indices),max(indices)
        def strip(at):
            return [im.copy(0,1321,864,388) for im in decode_mobile(at+lo,hi-lo+1,file)]
        frosted,liquid=strip(start),strip(start+240)
        for i in indices:
            film.mobile,film.liquid=frosted[i-lo],liquid[i-lo]
            yield None
        return
    primary=decode_mobile(start+offset,n,file)
    for film.mobile in primary:
        yield None

def single(scene,seconds,cover=False):
    i=round(seconds*fps)
    list(recorded(scene,i,1))
    return paint(scene,i,cover)
def preview():
    board=QImage(1440,1920,QImage.Format_RGB32)
    q=QPainter(board);q.setRenderHint(QPainter.SmoothPixmapTransform)
    for j,(s,t) in enumerate([(0,3.1),(1,2.4),(2,2.6),(3,2.2),(4,2.4),(5,2.5),(6,2.9),(6,.95)]):
        q.drawImage(R(j%4*360,j//4*640,360,640),single(s,t,j==7))
    for j,(s,t) in enumerate([(0,0),(1,.78),(2,.61),(6,1.3)]):
        q.drawImage(R(j*360,1280,360,640),single(s,t))
    q.end();board.save(str(work/'portrait-preview.jpg'),quality=95)
def part(scene):
    command=[ff,'-y','-v','error','-f','rawvideo','-pix_fmt','bgra','-s','1080x1920',
        '-framerate','60','-i','-','-vf','scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setsar=1',
        '-c:v','libx264','-preset','fast','-crf','16','-threads','4','-g','120',
        '-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709',
        '-an',str(work/f'vshot{scene}.mp4')]
    with subprocess.Popen(command,stdin=subprocess.PIPE) as proc:
        for i,_ in enumerate(recorded(scene)):
            im=paint(scene,i)
            buf=im.constBits();buf.setsize(im.byteCount());proc.stdin.write(buf)
    if proc.returncode:raise RuntimeError(scene)
def finish():
    playlist=work/'vertical.txt'
    playlist.write_text(''.join(f"file 'vshot{j}.mp4'\n" for j in range(len(shots))),encoding='utf8')
    subprocess.run([ff,'-v','error','-y','-f','concat','-safe','0','-i',playlist,'-i',work/'score-vertical.wav',
        '-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','aac','-af','volume=-3.5dB','-b:a','256k',
        '-movflags','+faststart','-metadata','title=Nckik’s music | 毛玻璃还是液态玻璃？','-t','24',
        out/'NckiksMusic-Douyin.mp4'],check=True)
    single(6,1,True).save(str(out/'NckiksMusic-Douyin-cover.jpg'),quality=97)
if __name__=='__main__':
    mode=sys.argv[1] if len(sys.argv)>1 else 'all'
    if mode=='preview':preview()
    elif mode=='finish':finish()
    elif mode=='all':
        def run(j):subprocess.run([sys.executable,__file__,str(j)],check=True)
        with ThreadPoolExecutor(3) as pool:list(pool.map(run,range(len(shots))))
        finish()
    else:part(int(mode))
