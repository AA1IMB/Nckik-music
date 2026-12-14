"""离线合成宣传片。时间轴以秒为单位，输出 1080p60。"""
from pathlib import Path
from functools import lru_cache
from math import sin, cos, exp, pi
import sys, json, subprocess
import numpy as np
from PyQt5.QtCore import Qt, QRectF as R, QPointF as P
from PyQt5.QtGui import (QPainter, QPainterPath, QImage, QColor, QFontDatabase,
    QLinearGradient, QRadialGradient, QPolygonF, QFont, QFontMetricsF, QGuiApplication, QPen)
from imageio_ffmpeg import get_ffmpeg_exe

out=Path(__file__).resolve().parent
work=out.parent/'.tmp'/'film'
app=QGuiApplication(['film','-platform','offscreen'])
for name in ['arial.ttf','arialbd.ttf','msyh.ttc','msyhbd.ttc','consola.ttf','seguisb.ttf','seguibl.ttf','segoeui.ttf','segoeuib.ttf']:
    if QFontDatabase.addApplicationFont('C:/Windows/Fonts/'+name)<0: raise ValueError(name)
ff=get_ffmpeg_exe()
W,H=1920,1080
red,ink,cream='#e62024','#111115','#f6f4ec'
zh,en,mono='Microsoft YaHei','Segoe UI','Consolas'
extended='--android' in sys.argv
suffix='-android' if extended else ''
mobile=None
if __name__=='__main__':
    spectrum=np.load(work/f'spectrum{suffix}.npy')
    qr=json.loads((work/'qr.json').read_text())
    lyr,bar,cover,uw,uh=json.loads((work/'geometry.json').read_text())
names=['落日回声','暮色之间','环形轨道']
verses=[
 ('慢一点，等一等风','Slow down and wait for the breeze'),
 ('沿着海岸向西走','Walk west along the shore'),
 ('把黄昏装进口袋','Slip the evening into my pocket'),
 ('让海浪替我们倒数','Let the waves count down for us'),
 ('当落日沉入海面','As the sun slips into the sea'),
 ('每一朵浪都有回声','Every wave echoes back'),
 ('你把耳机分我一半','You share an earbud with me'),
 ('整座城市慢了下来','And the whole city slows down'),
 ('直到月光漫过肩膀','Until moonlight spills over our shoulders'),
 ('我们还在听那首歌','We are still listening to that song'),
 ('再沿着海岸走一遍','One more walk along the shore'),
]
other=[
 verses,
 [('最后一班列车',''),('驶过夏末的站台',''),('紫色的云在窗外',''),('和远山交换色彩',''),('暮色落在你的眼睛',''),('车窗倒映着星星',''),('灯火在远处亮起',''),('像一封没寄出的信',''),('写满了夏天的名字','')],
 [('穿过夜空',''),('穿过无声的海',''),('接收你的信号',''),('沿着环形轨道',''),('在光年之外相遇',''),('星球缓缓转动',''),('你是我的引力',''),('不再漂流',''),('继续向前','')]
]
accents=['#ff795c','#5e45a8','#6aceff']
def clamp(v): return max(0,min(v,1))
def smooth(v):
    v=clamp(v)
    return v*v*v*(10+v*(-15+v*6))
def ease(v):return 1-(1-clamp(v))**4
def col(c,a=1):
    v=QColor(c);v.setAlphaF(clamp(a));return v
def rect(x,y,w,h,c,r=0,a=1):
    p.setPen(Qt.NoPen);p.setBrush(col(c,a));p.drawRoundedRect(R(x,y,w,h),r,r)
def line(x,y,X,Y,c,w=1,a=1):
    p.setPen(QPen(col(c,a),w,Qt.SolidLine,Qt.RoundCap));p.drawLine(P(x,y),P(X,Y))
def dot(x,y,r,c,a=1):
    p.setPen(Qt.NoPen);p.setBrush(col(c,a));p.drawEllipse(P(x,y),r,r)
def ring(x,y,r,c,w=1,a=1):
    p.setPen(QPen(col(c,a),w));p.setBrush(Qt.NoBrush);p.drawEllipse(P(x,y),r,r)
def poly(pts,c):
    p.setPen(Qt.NoPen);p.setBrush(col(c));p.drawPolygon(QPolygonF([P(*i) for i in pts]))
def clip(x,y,w,h,r):
    path=QPainterPath();path.addRoundedRect(R(x,y,w,h),r,r);p.setClipPath(path,Qt.IntersectClip)
@lru_cache(None)
def png(name):
    im=QImage(str(work/(name+'.png')))
    if im.isNull():raise RuntimeError(name)
    return im.convertToFormat(QImage.Format_ARGB32_Premultiplied)
def picture(name,x,y,w,h=None,r=0):
    im=png(name)
    if h is None:h=w*im.height()/im.width()
    if r:p.save();clip(x,y,w,h,r)
    p.drawImage(R(x,y,w,h),im)
    if r:p.restore()
def glow(x,y,r,c,a):
    grad=QRadialGradient(P(x,y),r)
    for z in (0,.25,.5,.75,1):grad.setColorAt(z,col(c,a*(1-z)**2))
    p.fillRect(R(x-r,y-r,2*r,2*r),grad)
def shade(x,y,w,h,r=28,blur=68):
    for j in range(15,0,-1):
        b=blur*j/15
        rect(x-b*.78,y-b*.38+13,w+1.56*b,h+1.55*b,'#090716',r+b*.9,.072*(1-j/16))
@lru_cache(1200)
def font(face,size,weight,space):
    f=QFont(face);f.setPixelSize(size);f.setWeight(weight);f.setHintingPreference(QFont.PreferNoHinting)
    f.setLetterSpacing(QFont.AbsoluteSpacing,space)
    return f
def txt(msg,x,y,size,c=ink,face=zh,weight=75,space=0,anchor=0,a=1):
    f=font(face,int(size),weight,space);p.setFont(f);p.setPen(col(c,a))
    w=QFontMetricsF(f).horizontalAdvance(msg)
    p.drawText(P(x-w*anchor,y),msg)
    return w
def enter(s,msg,x,y,size,c=ink,face=zh,weight=75,space=0,anchor=0):
    v=ease(s/.68)
    if not v:return
    p.save();p.setClipRect(R(-400,y-1.25*size,2900,1.55*size),Qt.IntersectClip)
    txt(msg,x,y+(1-v)*size*1.41,size,c,face,weight,space,anchor)
    p.restore()
def logo(x,y,h,c):
    p.save();p.translate(x,y);p.scale(h/365,h/365)
    poly([(0,0),(72,0),(221,244),(221,0),(290,0),(290,365),(216,365),(68,126),(68,365),(0,365)],c)
    p.restore()
def iconwave(x,y,color,scale=1):
    for i,v in enumerate([.33,.7,1,.57,.28]):
        h=(v*.5+spectrum[frame,3+i*7]*.58)*20*scale
        line(x+i*9*scale,y-h,x+i*9*scale,y+h,color,4.6*scale)
def grooves(x,y,d,angle,play=0):
    p.save();p.translate(x,y);p.scale(d/1600,d/1600)
    p.save();p.rotate(angle*.13)
    picture('vinyl',-800,-800,1600)
    p.restore()
    p.save();p.rotate(angle)
    ring(0,0,260,cream,1,.8);ring(0,0,203,cream,1,.68)
    for a in range(0,360,6):
        line(0,-258,0,-250 if a%30 else -243,cream,1.45,.93)
        p.rotate(6)
    for j in [0,1]:
        txt('N C K I K   /   S T E R E O',0,-219,12,cream,mono,50,.4,.5)
        p.rotate(180)
    dot(-230,0,5,cream);dot(230,0,5,cream)
    p.restore()
    if play:
        p.save();p.scale(play,play)
        poly([(-63,-96),(-63,96),(102,0)],cream)
        p.restore()
    if play<1:
        k=1-play;logo(-86*k,-109*k,218*k,cream)
    p.restore()
def spectrum_bars(x,y,w,h,n,c,opacity,offset=0):
    data=spectrum[frame]
    step=w/n
    for j in range(n):
        u=(j+.5)/n
        a=(u+offset)*47%47
        level=data[int(a)]*(1-a%1)+data[int(a)+1]*(a%1)
        v=2+h*(.07+.93*level)*(.38+.62*sin(pi*u))
        line(x+step*j,y-v,x+step*j,y+v,c,step*.48,opacity)
def lyrics(i,position,bilingual,rhythm=False):
    x,y,w,h=lyr
    center=y+h/2
    ls=other[i]
    fg=ink if i==1 else '#f7f6f5'
    at=int(position)
    frac=position-at
    shift=smooth((frac-.8)/.2)
    stride=92 if bilingual else 59
    p.save();p.setClipRect(R(x,y,w,h),Qt.IntersectClip)
    for j,(title,sub) in enumerate(ls):
        delta=j-at-shift
        if abs(delta)>4.1:continue
        z=max(0,1-abs(delta))
        mid=center+delta*stride+min(1,max(-1,delta))*9
        opacity=clamp((h/2-abs(mid-center))/69)*(.34+.66*z)
        if rhythm:opacity*=clamp((449-mid)/48)
        if opacity<=0:continue
        p.save();p.translate(x,mid-(17 if bilingual else 0))
        k=(23+13*z)/45
        p.scale(k,k)
        width=txt(title,0,16,45,fg,zh,63,-.3,0,opacity)
        if j==at and z>.01:
            p.save()
            p.setClipRect(R(-2,-60,width*clamp(frac/.76)+2,100),Qt.IntersectClip)
            txt(title,0,16,45,accents[i],zh,63,-.3,0,z)
            p.restore()
        p.restore()
        if bilingual:txt(sub,x,mid+26,18,fg,en,50,.1,0,opacity*.68)
    p.restore()
def ui(i,x,y,w,pos,songtime,bi=False,rhythm=False,shadow=True):
    s=w/uw
    p.save();p.translate(x,y);p.scale(s,s)
    if shadow:shade(0,0,uw,uh,22,52)
    clip(0,0,uw,uh,21)
    picture('ui'+str(i),0,0,uw,uh)
    if rhythm:
        spectrum_bars(452,500,588,34,76,accents[i],.8)
    lyrics(i,pos,bi,rhythm)
    X,Y,L,B=bar
    duration=[218,241,196][i]
    c=ink if i==1 else cream
    rect(X,Y,L*songtime/duration,B,c,2,.77)
    fmt=lambda t:f'{int(t)//60}:{int(t)%60:02d}'
    for q in range(2):
        txt(fmt(duration if q else songtime),X+L*q,Y+18,11,c,en,50,0,q,.5)
    p.restore()
    p.save();p.setPen(QPen(col('#ffffff',.24),1.4));p.setBrush(Qt.NoBrush)
    p.drawRoundedRect(R(x,y,w,s*uh),21*s,21*s);p.restore()
def phone(x,y,s,t):
    # 按移动端播放舞台的封面、歌曲信息、进度和控件顺序绘制示意。
    p.save();p.translate(x,y);p.scale(s,s)
    shade(-7,-7,404,839,54,52)
    g=QLinearGradient(0,0,390,824)
    for u,c in [(0,'#eae8e5'),(.12,'#4b4749'),(.26,'#b6aaaa'),(.51,'#353437'),(.83,'#fff9f3'),(1,'#101010')]:g.setColorAt(u,col(c))
    p.setPen(Qt.NoPen);p.setBrush(g);p.drawRoundedRect(R(-10,-10,410,844),60,60)
    rect(-7,-7,404,838,'#060607',58)
    clip(0,0,390,824,51)
    rect(0,0,390,824,'#130c10')
    glow(105,180,566,'#e15328',.89)
    glow(321,746,426,'#912819',.65)
    rect(176,43,38,4,cream,2,.56)
    txt('9:41',29,28,14,cream,en,75)
    dot(195,20,8,'#070609')
    for j in range(4):rect(307+4*j,25-j*2,3,4+j*2,cream,1)
    rect(333,20,20,9,cream,2)
    rect(354,22,2,5,cream,1)
    picture('art0',27,100,336,r=25)
    txt('落日回声',27,491,25,cream)
    txt('Nckik',28,521,17,cream,en,50)
    p.save();p.translate(295,491)
    heart=QPainterPath(P(0,11))
    for a in [1,-1]:
        heart.cubicTo(24*a,-5,8*a,-16,0,-7) if a==1 else heart.cubicTo(-8,-16,-24,-5,0,11)
    p.setBrush(col('#ff654f'));p.setPen(Qt.NoPen);p.drawPath(heart);p.restore()
    for j in range(3):dot(335+7*j,491,2,cream)
    rect(25,592,340,5,cream,3,.24)
    rect(25,592,340*(96+t)/218,5,cream,3)
    txt('1:'+str(int(36+t)),25,618,12,cream,en,50,0,0,.7)
    txt('3:38',365,618,12,cream,en,50,0,1,.7)
    for d in [-1,1]:
        c=195+d*72
        poly([(c+9*d,665),(c-8*d,654),(c-8*d,676)],cream)
        rect(c+9*d-1.5,654,3,22,cream,1)
        rect(191+d*8,649,8,32,cream,2)
        for j in [-1,0,1]:line(195+144*d-9,665+j*6,195+144*d+9-(4 if j==1 else 0),665+j*6,cream,1.7)
    poly([(347,667),(347,675),(353,671)],cream)
    ring(300,747,9,cream,1.6);line(300,742,300,747,cream,1.6);line(300,747,304,749,cream,1.6)
    ring(90,747,9,cream,1.6);rect(78,746,5,9,cream,2);rect(97,746,5,9,cream,2)
    dot(195,747,13,cream,.22);txt('N',195,752,14,cream,en,75,0,.5)
    rect(135,810,120,4,cream,2)
    p.restore()

def opening(t):
    picture('paper',0,0,W,H)
    pull=ease(t/1.06)
    move=smooth((t-.60)/.76)
    j=smooth((t-3.52)/.51)
    x=960+move*609+17*t-650*j
    d=4070-2110*pull-490*move-21*t+5140*j
    glow(x-42,626,d*.62,ink,.74)
    grooves(x,540,d,t*91+40*move,1-smooth((t-.44)/.37))
    if t<1.01:
        ring(x,540,112+220*ease(t/.8),cream,2,1-smooth(t/.85))
    if t>1.04:
        p.save();p.translate(-980*smooth((t-3.34)/.39),0)
        iconwave(119,141,red,1.25)
        txt('STEREO    /    01',189,150,23,ink,mono,50,1,0,ease((t-1.1)/.4))
        enter(t-1.24,'Nckik’s',101,419,205,ink,en,87,-5)
        enter(t-1.38,'music',99,610,223,red,en,87,-5)
        enter(t-1.63,'把喜欢的歌，放在一起。',120,746,50,ink,zh,75,-1)
        line(122,875,122+566*ease((t-1.73)/.85),875,ink,2)
        enter(t-1.92,'WINDOWS     +     ANDROID',121,931,29,ink,mono,50,1.7)
        p.restore()
def hero(t):
    rect(0,0,W,H,'#e7241b')
    glow(1410,990,1690,'#60031b',1)
    glow(337,-20,1200,'#ffc37c',.94)
    spectrum_bars(0,552,1920,396,120,cream,.22)
    v=ease(t/1.24)
    z=smooth((t-3.46)/.59)
    width=1505+1840*(1-v)+32*t+1260*z
    x=(W-width)/2+width*.299*(1-v)+width*.278*z
    y=(H-width*uh/uw)/2+width*.065*(1-v)-width*.18*z
    ui(0,x,y,width,2+t*.5,89+t)
def queue(t):
    picture('paper',0,0,W,H)
    z=smooth((t-3.55)/.52)
    p.save();p.translate(-1020*z,0)
    enter(t,'三大音源',118,340,122,ink,zh,75,-5)
    enter(t-.12,'一张列表',118,482,122,red,zh,75,-5)
    line(126,551,126+562*ease(t/.85),551,ink,2)
    enter(t-.37,'本地曲库和在线歌曲，混排播放。',126,634,37,ink,zh,63,-.8)
    for j,(title,c) in enumerate([('网易云音乐','#e2232c'),('QQ 音乐','#109467'),('哔哩哔哩','#e04e81')]):
        v=ease((t-.57-j*.153)/.65)
        x,y=(129,402,618)[j],791
        if v:
            dot(x+8,y-13,8*v,c)
            enter(t-.57-j*.153,title,x+34,y,38,ink,zh,75,-1)
    p.restore()
    for j in [2,1,0]:
        v=ease((t-.09*j)/.84)
        p.save();p.translate(1342+(j-1)*65+900*(1-v)+950*z,536+14*j+t*3)
        p.rotate((j-1)*13*v-3+1.6*t)
        shade(-334,-334,668,668,27,50)
        picture('art'+str(j),-334,-334,668,r=29)
        p.restore()
    v=ease((t-.57)/.86)
    p.save();p.translate(1314+1135*z,555+1090*(1-v)-3*t);p.rotate(-6*(1-v))
    sc=.965+.011*t
    p.scale(sc,sc)
    h=png('queue').height()
    shade(-336,-h/2,672,h,32,50)
    picture('queue',-336,-h/2,672,h,31)
    p.restore()
def sound(t):
    rect(0,0,W,H,'#111116')
    glow(1520,540,1440,'#b02218',.77)
    v=ease(t/.95)
    z=smooth((t-3.44)/.6)
    x=1770+790*(1-v)-58*t
    r=646+19*t
    for j in range(4):ring(x,552,r+21+j*14,'#f0482a',1.45,.91-.19*j)
    p.save();p.translate(x,552);p.rotate(20*t)
    for a in range(120):
        line(0,-r-81,0,-r-81-(22 if a%5==0 else 7),cream,2,.67)
        p.rotate(3)
    p.restore()
    grooves(x,552,2*r,t*127)
    p.save();p.translate(-960*z,0)
    enter(t-.01,'Hi-Res',106,425,204,cream,en,87,-5)
    enter(t-.19,'24-bit FLAC',118,531,72,'#ff5943',en,75,-2)
    enter(t-.33,'Windows 支持 WASAPI 独占输出',122,635,37,cream,zh,63,-.25)
    spectrum_bars(130,813,570*ease(t/.7),89,48,'#ff513b',.94)
    p.restore()
def words(t):
    rect(0,0,W,H,'#0b090b')
    glow(270,321,1050,'#912715',.8)
    glow(1860,1040,990,'#7c140e',.6)
    v=ease(t/.88)
    zoom=1+.019*t+.08*(1-v)
    p.save();p.translate(960,545);p.scale(zoom,zoom);p.translate(-960,-545)
    p.save();p.translate(380-280*(1-v),546)
    p.rotate(-5+1.25*t)
    shade(-263,-263,526,526,31)
    picture('art0',-263,-263,526,r=31)
    p.restore()
    p.save();p.translate(804,548);p.scale(2.55,2.55);p.translate(-lyr[0],-lyr[1]-lyr[3]/2)
    lyrics(0,4+t/2,True)
    p.restore();p.restore()
    for sign in [1,-1]:
        g=QLinearGradient(0,540+sign*114,0,540+sign*494)
        for j,a in [(0,0),(.59,.76),(.73,1)]:g.setColorAt(j,col('#0b090b',a))
        p.fillRect(R(0,540 if sign>0 else 0,1920,540),g)
    enter(t-.07,'逐字高亮，双语对照',960,147,62,cream,zh,75,-1,.5)
    line(118,956,1802,956,cream,3,.18)
    line(118,956,118+1684*(.45+t/12),956,'#ff644a',4)
    dot(118+1684*(.45+t/12),956,7,'#ff644a')
def themes(t):
    # 以唱片封面为中心做三套主题间的横向擦除。
    for i,start in [(0,0),(1,1.29),(2,2.33)]:
        if i>0 and t<start:continue
        p.save()
        if i:
            edge=2160*(1-smooth((t-start)/.44))-120
            path=QPainterPath();path.moveTo(edge+120,0);path.lineTo(2048,0);path.lineTo(2048,H);path.lineTo(edge-120,H);path.closeSubpath()
            p.setClipPath(path)
        c=['#ad2019','#c5b1ee','#064599'][i]
        rect(0,0,W,H,c)
        glow(280,870,1394,['#ff752d','#fff0e3','#38bdff'][i],.94)
        glow(1777,67,1200,['#f34024','#ffdce5','#232486'][i],.9)
        spectrum_bars(0,600,1920,320,128,cream,.26)
        title=ink if i==1 else cream
        enter(t,'封面取色，频谱随音乐跳动',960,130,63,title,zh,75,-1,.5)
        w=1300+19*t+350*(1-ease(t/.9))
        ui(i,(1920-w)/2,601-w*uh/uw/2,w,3+t*.5,69+t,False,True)
        p.restore()
def panel(source,target,radius):
    # 从同一帧取局部作特写，保证点选和状态变化同时出现。
    p.save()
    clip(*target,radius)
    p.drawImage(R(*target),mobile,R(*source))
    p.restore()
def hardware(x,y,h):
    w=h*.45
    shade(x-9,y-10,w+18,h+20,w*.133,42)
    g=QLinearGradient(x,y,x+w,y+h)
    for u,c in [(0,'#f7f1e6'),(.12,'#53525b'),(.24,'#d5c7bb'),(.46,'#222021'),(.68,'#b4adb0'),(.91,'#535155'),(1,'#ede1df')]:
        g.setColorAt(u,col(c))
    p.setBrush(g);p.setPen(Qt.NoPen)
    p.drawRoundedRect(R(x-10,y-10,w+20,h+20),w*.14,w*.14)
    rect(x-7,y-7,w+14,h+14,'#0b0b0c',w*.137)
    rect(x+w+9,y+h*.215,4,h*.076,'#5c5655',2)
    rect(x+w+9,y+h*.337,4,h*.134,'#5c5655',2)
    panel((0,0,864,1920),(x,y,w,h),w*.121)
    dot(x+w/2,y+h*.027,w*.019,'#060607')
    dot(x+w/2,y+h*.027,w*.009,'#15151a')
def mobile_title(t,x,y,fg,accent):
    iconwave(x,y-10,accent,.94)
    enter(t-.02,'ANDROID',x+58,y,30,fg,en,75,3)
def arrow(x,y,angle,t,c):
    p.save()
    p.translate(x,y);p.rotate(angle)
    for j in range(3):
        a=(1+cos(6*t-j*1.35))*.36+.22
        line(0,-16,17,0,c,6,a);line(17,0,0,16,c,6,a);p.translate(27,0)
    p.restore()
def android_home(t):
    picture('paper',0,0,W,H)
    v=ease(t/.8)
    w=smooth((t-1.28)/.84)
    # 用印刷唱片的环纹衬托封面打开动作。
    x=1378+620*(1-v)
    for j in range(21):
        ring(x,540,324+8*j+62*w+4*sin(3.14*t+.16*j),red,1.5,.75-j*.023)
    p.save();p.translate(0,50*(1-v))
    mobile_title(t,130,178,ink,red)
    enter(t-.04,'轻装上阵',118,391,124,ink,zh,75,-4)
    enter(t-.19,'约 2.5 MB',119,565,138,red,zh,75,-4)
    enter(t-.34,'Android 安装包大小（arm64-v8a）',133,643,33,ink,zh,50)
    line(133,735,133+604*ease(t/.76),735,ink,2)
    enter(t-.52,'上滑迷你播放器，展开播放页',131,834,43,ink,zh,75,-1)
    arrow(777,862,-90,t,red)
    p.restore()
    h=900+36*w
    hardware(x-h*.225,540-h/2,h)
def android_lyrics(t):
    rect(0,0,W,H,'#130e0f')
    glow(405,328,1080,'#b13115',.94)
    glow(1701,1050,970,'#751623',.59)
    spectrum_bars(0,687,1950,231,139,'#ff7851',.13)
    v=ease(t/.72)
    hardware(241-490*(1-v),75-t*3,927+t*6)
    mobile_title(t,846,217,cream,'#ff694d')
    enter(t-.03,'左滑看歌词',839,380,104,cream,zh,75,-3)
    enter(t-.14,'跟着节拍唱',839,512,104,'#ff755e',zh,75,-3)
    arrow(1538,467,180,t,'#ff755e')
    u=ease((t-.84)/.54)
    if u:
        p.save();p.setOpacity(u)
        target=(834,601+(1-u)*93,923,236)
        shade(*target,28,37)
        panel((0,592,864,221),target,28)
        p.setBrush(Qt.NoBrush);p.setPen(QPen(col('#ffd0be',.43),1.5));p.drawRoundedRect(R(*target),28,28)
        p.restore()
def android_glass(t):
    rect(0,0,W,H,'#171321')
    glow(320,960,1380,'#323d9e',.9)
    glow(1510,376,1390,'#bd3c29',.88)
    v=ease(t/.82)
    mobile_title(t,141,167,cream,'#ff8571')
    enter(t-.03,'两种玻璃材质',129,343,110,cream,zh,75,-4)
    enter(t-.13,'轻点切换',129,474,110,'#ff917d',zh,75,-3)
    enter(t-.24,'设置  /  外观  /  主题与配色',140,566,37,cream,zh,50)
    h=924+t*7
    hardware(1267+740*(1-v),540-h/2,h)
    u=ease((t-.35)/.52)
    if u:
        p.save();p.setOpacity(u)
        target=(135,624+81*(1-u),880,325)
        shade(*target,42,47)
        panel((76,661,712,263),target,42)
        p.restore()
def android_compare(t):
    rect(0,0,W,H,'#161320')
    glow(350,550,1250,'#404ca0',.95)
    glow(1570,520,1160,'#ab392c',.91)
    # 在相同的滚动动作下，对齐两段实录的迷你播放器。
    for i,(image,name,desc) in enumerate([(mobile,'毛玻璃','柔和磨砂，虚化背景'),
                                          (liquid,'液态玻璃','边缘折射，镜面高光')]):
        x=504+912*i
        p.save()
        v=ease((t-i*.06)/.65)
        p.translate(x,0)
        enter(t-.06*i,name,0,169,88,cream,zh,75,-2,.5)
        enter(t-.13-.06*i,desc,0,245,39,['#c9d6ff','#ffbdac'][i],zh,63,0,.5)
        p.translate(0,317+370*(1-v))
        p.setOpacity(v)
        shade(-405,0,810,629,54,51)
        rect(-405,0,810,629,'#f4e8e5',54,.62)
        rect(-402,3,804,623,'#0b090e',51)
        clip(-394,11,788,607,44)
        p.drawImage(R(-394,11,788,607),image,R(0,1254,864,666))
        g=QLinearGradient(0,10,0,100)
        g.setColorAt(0,col('#0a0810',.88));g.setColorAt(1,col('#0a0810',0))
        p.fillRect(R(-394,10,788,95),g)
        p.restore()
    txt('Android 13 及以上系统支持实时折射，低动效模式下简化显示',960,1028,25,cream,zh,50,0,.5,.76*ease(t/.7))
def android_quality(t):
    picture('paper',0,0,W,H)
    v=ease(t/.7)
    p.save();p.translate(0,70*(1-v))
    mobile_title(t,141,171,ink,red)
    enter(t,'四档在线音质',131,352,104,ink,zh,75,-4)
    enter(t-.12,'一键切换',131,483,104,red,zh,75,-3)
    enter(t-.26,'从标准到 Hi-Res，按需选择',142,573,40,ink,zh,63,-.5)
    p.restore()
    h=932+t*4
    hardware(1260+700*(1-v),540-h/2,h)
    u=ease((t-.85)/.64)
    if u:
        p.save();p.setOpacity(u)
        target=(135,678+115*(1-u),914,221)
        shade(*target,29,46)
        panel((48,1158,768,186),target,29)
        p.restore()
    txt('可用音质取决于音源与账号权限',143,988,25,ink,zh,50,0,0,.7*v)
def android_sleep(t):
    rect(0,0,W,H,'#111323')
    glow(266,741,1159,'#64436e',.71)
    glow(1830,287,1050,'#323f83',.67)
    for j in range(87):
        x=11+j*547%1898;y=27+(j*739)%1007
        dot(x,y,1.2+j%3*.6,cream,.24+.21*sin(t*2+j))
    dot(1605,218,88,'#ffd7aa')
    dot(1573,187,81,'#222a50')
    hardware(248-611*(1-ease(t/.68)),74-t*3,926+t*6)
    mobile_title(t,851,212,cream,'#ffd1a6')
    enter(t-.03,'睡眠定时',841,408,119,cream,zh,75,-3)
    enter(t-.19,'定时暂停，或让这首歌播完再停',852,511,42,'#ffd1a6',zh,63,-1)
    # 时长选择前后，面板高度有变化，选项位置不变。
    v=ease((t-.9)/.51)
    if v:
        p.save();p.setOpacity(v)
        target=(850,598+94*(1-v),855,339)
        shade(*target,31,42)
        panel((47,1309,770,305),target,31)
        p.restore()
def decode_mobile(start,count,source='android-stage.mp4'):
    cmd=[ff,'-v','error','-threads','2','-ss',str(start/60),'-i',str(out/source),
         '-frames:v',str(count),'-pix_fmt','bgra','-f','rawvideo','-']
    with subprocess.Popen(cmd,stdout=subprocess.PIPE) as dec:
        for _ in range(count):
            buf=dec.stdout.read(864*1920*4)
            if len(buf)!=864*1920*4:raise RuntimeError('模拟器录屏帧数不足')
            yield QImage(buf,864,1920,QImage.Format_RGB32).copy()
    if dec.returncode:raise RuntimeError('录屏解码失败')
def load_recordings(scene,offset=0,count=240):
    global mobile,liquid
    if scene in (8,9):
        first=decode_mobile((scene-8)*240+offset,count,'android-glass.mp4')
        second=decode_mobile(480+offset,count,'android-glass.mp4') if scene==9 else None
    else:
        first=decode_mobile((scene-6 if scene<8 else scene-8)*240+offset,count)
        second=None
    for mobile in first:
        if second:liquid=next(second)
        yield None
    if second:next(second,None)
def devices(t):
    picture('paper',0,0,W,H)
    z=smooth((t-3.49)/.56)
    p.save();p.translate(0,-326*z)
    enter(t,'Windows  +  Android',960,126,91,ink,en,87,-2,.5)
    enter(t-.14,'同一局域网，扫码互传歌单和主题',960,204,38,red,zh,75,.5,.5)
    p.restore()
    w=1146+t*11
    x=154-(1-ease(t/.94))*1112-1680*z
    y=644-w*uh/uw/2
    ui(0,x,y,w,6+t*.5,(98 if extended else 96)+t)
    v=ease((t-.19)/1.04)
    if extended:
        hardware(1385+(1-v)*740+804*z,261-t*3,736+4*t)
    else:
        phone(1366+(1-v)*740+804*z,263-t*3,.89+.007*t,t)
        txt('Android 界面示意',1541+804*z,1051,21,ink,zh,50,0,.5,v*.7)
def ending(t):
    picture('paper',0,0,W,H)
    s=ease(t/.88)
    grooves(1760+810*(1-s)-t*13,531,1420,t*87)
    p.save();p.translate(115,0)
    v=ease((t-.09)/.58)
    if v:logo(7,145+100*(1-v),107*v,red)
    enter(t-.12,'Nckik’s music',-5,435,118,ink,en,87,-3)
    enter(t-.32,'把喜欢的歌，放在一起。',6,546,53,ink,zh,75,-1)
    line(9,624,9+780*ease((t-.32)/.72),624,ink,2)
    n=len(qr)
    q=6
    v=ease((t-.44)/.51)
    if v:
        p.save();p.setOpacity(v)
        rect(6,670,(n+8)*q,(n+8)*q,'#ffffff',12)
        for j,row in enumerate(qr):
            for k,val in enumerate(row):
                if val:p.fillRect(6+(4+k)*q,670+(4+j)*q,q,q,col('#050509'))
        p.restore()
    enter(t-.46,'扫码下载',297,745,44,red,zh,75,-1)
    enter(t-.55,'Windows  /  Android',298,810,34,ink,en,75,-.4)
    enter(t-.63,'github.com/AA1IMB/Nckik-music',298,877,26,ink,mono,50)
    p.restore()
chapters=[android_home,android_lyrics,android_glass,android_compare,android_quality,android_sleep] if extended else []
scenes=[opening,hero,queue,sound,words,themes,*chapters,devices,ending]
last=len(scenes)-1
def paint(k,poster=False):
    global frame,p,mobile
    if extended and poster:mobile=list(decode_mobile(1020,1))[0]
    frame=k
    im=QImage(W,H,QImage.Format_RGB32);im.fill(col(ink))
    p=QPainter(im);p.setRenderHints(QPainter.Antialiasing|QPainter.SmoothPixmapTransform|QPainter.TextAntialiasing)
    if poster:
        picture('paper',0,0,W,H)
        grooves(1650,703,1634,65)
        logo(114,107,93,red)
        txt('Nckik’s',95,435,189,ink,en,87,-5)
        txt('music',94,604,189,red,en,87,-5)
        txt('把喜欢的歌，放在一起。',110,748,53,ink,zh,75,-1)
        line(115,853,670,853,ink,2)
        txt('Windows   +   Android',112,934,43,ink,en,75,-1)
        ui(0,788,206,1020,4.44,90)
        if extended:hardware(1515,381,596)
        else:phone(1518,381,.727,1)
    else:
        scene=k//240
        t=k%240/60
        scenes[scene](t)
        # 片门在强拍处穿过镜头，片尾保留二维码。
        if (scene<last and t>3.74) or (scene and t<.26):
            j=scene if t<.26 else scene+1
            u=t if t<.26 else t-4
            if j in [1,4,last]:
                c={1:red,4:'#0b090b',last:cream}[j]
                radius=1120*smooth(1-abs(u)/.26)
                if u<0:dot(960,540,radius,c)
                else:
                    mask=QPainterPath();mask.addRect(R(0,0,W,H));mask.addEllipse(P(960,540),1120-radius,1120-radius)
                    p.fillPath(mask,col(c))
            elif j in [2,3,6,8,10,12]:
                p.save()
                if j%2==0:p.translate(W,0);p.scale(-1,1)
                x=2450*(u/.26)
                for dx,c in [(168,ink if j in [1,3,4] else cream),(0,red)]:
                    poly([(x+dx-220,0),(x+dx+2170,0),(x+dx+1920,H),(x+dx-470,H)],c)
                p.restore()
    p.end()
    return im

def render(j):
    global mobile
    cmd=[ff,'-v','error','-y','-f','rawvideo','-pixel_format','bgra','-video_size','1920x1080','-framerate','60',
         '-i','-','-vf','scale=out_color_matrix=bt709:out_range=tv,format=yuv420p','-colorspace','bt709',
         '-color_primaries','bt709','-color_trc','bt709','-c:v','libx264','-preset','fast','-crf','16','-threads','4',
         '-g','120','-an',str(work/f'shot{suffix}{j}.mp4')]
    source=load_recordings(j) if extended and 6<=j<=12 else None
    with subprocess.Popen(cmd,stdin=subprocess.PIPE) as proc:
        for k in range(j*240,(j+1)*240):
            if source:next(source)
            im=paint(k);buf=im.constBits();buf.setsize(im.byteCount());proc.stdin.write(buf)
        if source:next(source,None)
    if proc.returncode: raise RuntimeError(j)
    print('完成镜头',j+1,flush=True)
def finish():
    cuts=work/f'cuts{suffix}.txt'
    cuts.write_text(''.join(f"file 'shot{suffix}{i}.mp4'\n" for i in range(len(scenes))),encoding='utf8')
    subprocess.run([ff,'-y','-v','error','-f','concat','-safe','0','-i',str(cuts),'-i',str(work/f'score{suffix}.wav'),
        '-c:v','copy','-c:a','aac','-af','volume=-3.5dB','-b:a','256k','-movflags','+faststart',
        '-metadata','title=Nckik’s music | 把喜欢的歌，放在一起','-t',str(4*len(scenes)),str(out/f'NckiksMusic{suffix}.mp4')],check=True)
    paint(1580,True).save(str(out/f'NckiksMusic{suffix}-cover.jpg'),quality=97)
def preview():
    global mobile
    if extended:
        board=QImage(1600,2250,QImage.Format_RGB32)
        q=QPainter(board);q.setRenderHint(QPainter.SmoothPixmapTransform)
        for j,t in enumerate([25.16,26.94,30.34,33.3,35.1,37.2,39.4,42.94,47.18,50.32]):
            k=round(t*60)
            list(load_recordings(k//240,k%240,1))
            q.drawImage(R(j%2*800,j//2*450,800,450),paint(k))
        q.end();board.save(str(work/'preview-android.jpg'),quality=94)
        return
    board=QImage(1600,2250,QImage.Format_RGB32)
    q=QPainter(board);q.setRenderHint(QPainter.SmoothPixmapTransform)
    for j,t in enumerate([.35,2.85,5.6,10.76,14.5,17.12,18.91,21.95,23.37,26.75]):
        q.drawImage(R(j%2*800,j//2*450,800,450),paint(round(t*60)))
    q.end();board.save(str(work/'preview.jpg'),quality=93)
    paint(1850).save(str(work/'end.jpg'),quality=97)
    paint(1580,True).save(str(out/'NckiksMusic-cover.jpg'),quality=97)
if __name__=='__main__':
    action=sys.argv[1] if len(sys.argv)>1 else 'all'
    if action=='preview':preview()
    elif action=='finish':finish()
    elif action=='all':
        from concurrent.futures import ThreadPoolExecutor
        def shot(j):subprocess.run([sys.executable,__file__,str(j)]+(['--android'] if extended else []),check=True)
        with ThreadPoolExecutor(4) as pool:list(pool.map(shot,range(len(scenes))))
        finish()
    else:render(int(action))
