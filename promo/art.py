"""为镜头绘制原创唱片、唱片封套及背景纹理。"""
from pathlib import Path
import numpy as np
from PyQt5.QtGui import QFontDatabase
from PyQt5.QtGui import QImage, QGuiApplication, QPainter, QColor, QFont, QPen, QPainterPath
from PyQt5.QtCore import Qt, QPointF

work = Path(__file__).resolve().parents[1]/'.tmp'/'film'
work.mkdir(parents=True,exist_ok=True)
rng=np.random.default_rng(307)
app=QGuiApplication(['art','-platform','offscreen'])
for face in ['arial.ttf','arialbd.ttf']:
    QFontDatabase.addApplicationFont('C:/Windows/Fonts/'+face)

def bitmap(rgb,alpha=None):
    if alpha is None: alpha=np.full(rgb.shape[:2],255)
    data=np.ascontiguousarray(np.dstack([rgb,alpha]).clip(0,255).astype('uint8'))
    return QImage(data.data,data.shape[1],data.shape[0],QImage.Format_RGBA8888).copy()

def noise(n,sx,sy):
    from scipy.ndimage import zoom
    return zoom(rng.normal(size=(sy,sx)),(n/sy,n/sx),order=3)

def gradient(d,stops):
    return np.stack([np.interp(d,[s[0] for s in stops],[int(s[1][i:i+2],16) for s in stops]) for i in [0,2,4]],-1)

def disc():
    n=2400
    y,x=np.ogrid[-1:1:n*1j,-1:1:n*1j]
    a=np.arctan2(y,x)
    r=np.hypot(x,y)
    uv=r+.00045*np.sin(a*2+r*30)+.0007*np.cos(a*3)
    groove=0.5+0.5*np.cos(uv*1870+np.cos(uv*48)+.45*np.sin(a*2))
    light=(.63*np.abs(np.cos(a+1.01))**14+.23*np.abs(np.cos(a-.28))**32+
           .18*np.abs(np.cos(a+.86))**84+.16*np.abs(np.cos(a-1.12))**10)
    b=10+(15+104*light)*(groove*.55+.49)+3*np.sin(uv*150)+1.35*rng.normal(size=r.shape)
    for k in [.355,.394,.413,.425,.517,.634,.725,.842,.925,.967,.981,.994]:
        b+=np.exp(-((r-k)/.0014)**2)*(20+110*light)-np.exp(-((r-k+.004)/.0035)**2)*13
    b=np.where((r<.41)|(r>.972),b*.63+34*light,b)
    rgb=np.stack([b*.96,b*.98,b*1.03+2],-1)
    rgb[r<.35]=[233,31,32]+rng.normal(0,3,(np.count_nonzero(r<.35),1))
    bitmap(rgb,(1-r)*150000).save(str(work/'vinyl.png'))

def cover(i):
    n=1280
    y,x=np.mgrid[0:1:n*1j,0:1:n*1j]
    clouds=sum(noise(n,4*2**j,10*2**j)*.54**j for j in range(6))
    if i==0:
        # 海面在远处收窄，高光沿落日的倒影聚集
        h=.59
        sky=gradient(y+.016*clouds,[(0,'950817'),(.27,'fc2821'),(.5,'ff6c34'),(h,'ffb85b')])
        dist=np.hypot(x-.56,y-.45)
        sky+=np.exp(-dist[:,:,None]**2/.034)*[4,55,40]
        sky[dist<.145]=[255,248,198]
        z=np.maximum(0,y-h)
        elev=sum(noise(n,9*2**j,132*2**j)*.69**j for j in range(4))
        light=np.exp(-((x-.56+.035*elev)/(.052+z*.15))**2)
        sea=gradient(elev-4*z+light*.98, [(-1.5,'100f19'),(-.75,'3d111b'),(0,'ad1b1c'),(.68,'fb3e20'),(1.55,'ffab42'),(2.6,'fff8bf')])
        sea+=light[:,:,None]*[105,43,24]
        sea[(light>.48)&(elev>.15+z*1.8)]=[255,247,180]
        rgb=np.where((y<h)[:,:,None],sky,sea)
        for j in range(3):
            bank=.592-(.104-j*.026)*(np.abs(x-.53)*2)**2+sum(np.interp(x[0],np.linspace(0,1,9*2**k),rng.normal(size=9*2**k))*.022*.56**k for k in range(7))
            bank+=.12*np.clip(1-abs(x-.53)*4,0,1)
            rgb[(y>bank)&(y<.592+j*.004)]=[141-j*49,31-j*6,27]
    elif i==1:
        rgb=gradient(y+clouds*.03,[(0,'090f33'),(.4,'5254be'),(.73,'ffaeae'),(1,'e5ca95')])
        rgb[np.hypot(x-.36,y-.36)<.118]=[255,224,201]
        for j in range(8):
            h=.44+j*.072+.11*np.sin(x[0]*6+j*1.7)
            for k in range(9):
                h+=np.interp(x[0],np.linspace(0,1,6*2**k),rng.normal(size=6*2**k))*.041*.57**k
            rgb=np.where((y>h)[:,:,None],gradient(y-h,[(0,('ad83c8','925db5','603ba4','40267d','26205e','171646','101031','080819')[j]),(.38,'332570')]),rgb)
    elif i==2:
        d=np.hypot(x-.5,y-.52)
        rgb=gradient(d+.007*clouds,[(0,'061238'),(.255,'0c2754'),(.28,'4abdfa'),(.29,'f2faff'),(.30,'66d9fd'),(.34,'219df1'),(.45,'0640a5'),(.69,'081b44')])
        rgb+=np.clip(1-np.abs(y-.72+.36*(x-.5)+clouds*.01)*7,0,1)[:,:,None]*[5,64,100]
        rgb[rng.random(d.shape)>.998]=[209,255,255]
    else:
        d=np.hypot(x-.45,y-.52)
        w=np.cos((x*12+y*4+np.cos(3*y+i)*1.2+d*11)*3)
        rgb=gradient(w*.17+d+.1*clouds,[(0,'0d2725'),(.3,'076653'),(.47,'7dc685'),(.62,'fff8b4'),(.93,'fc733b')])
    im=bitmap(rgb+rng.normal(0,6,(n,n,1)))
    p=QPainter(im)
    p.setRenderHint(QPainter.Antialiasing)
    if i<2:
        p.setPen(Qt.NoPen)
        p.setBrush(QColor('#1c1420'))
        for bx,by,s,a in [(251,508,.9,-12),(330,469,.48,11),(384,520,.62,15),(890,319,.59,-19),(940,284,.34,7)]:
            p.save()
            p.translate(bx,by);p.rotate(a);p.scale(s,s)
            path=QPainterPath(QPointF(-44,-15))
            path.quadTo(-14,-14,0,0);path.quadTo(15,-13,45,-14)
            path.quadTo(14,-9,0,8);path.quadTo(-10,-7,-44,-15)
            p.drawPath(path);p.restore()
    p.setPen(QColor('#fff9e9'))
    def label(x,y,text,size,weight,spacing):
        f=QFont('Arial');f.setPixelSize(size);f.setWeight(weight);f.setLetterSpacing(QFont.AbsoluteSpacing,spacing)
        p.setFont(f);p.drawText(x,y,text)
    label(65,106,['AFTERGLOW','VIOLET HOUR','ORBIT','VERDANT'][i],51,75,4)
    label(68,153,'N C K I K   /   S T E R E O',20,63,1)
    label(1130,105,'0'+str(i+1),51,50,-2)
    imname=f'art{i}.png'
    p.end();im.save(str(work/imname))

def paper():
    y,x=np.mgrid[0:1:1080j,0:1:1920j]
    c=(rng.normal(0,2,x.shape)+8*x-6*y-4*(x-.5)**2)[:,:,None]
    bitmap(c+[244,242,235]).save(str(work/'paper.png'))

for i in range(4): cover(i)
paper()
disc()
