const PALETTES=[
  ['jade','Нефрит','#7fbdaa','#afd2a4','#d2c890','#8eb7cc','#9a9fc5'],
  ['opal','Опал','#8cc8bb','#8baae8','#bc96cf','#e09f99','#e3c190'],
  ['tide','Прилив','#68b9cb','#9badde','#cba4d4','#dfb5aa','#e0ca9e'],
  ['ion','Ион','#72bacd','#9d8bd8','#d391b9','#dbae7e','#a6c494'],
  ['desert','Медные дюны','#df9c78','#e6bb8d','#bb8988','#a88fa9','#82abaf'],
  ['ember','Янтарь','#e0ad6b','#d68c72','#c88590','#a4a4b9','#d6c392'],
  ['limestone','Известняк','#ccd2d0','#9cb0ae','#b9ac9f','#e3baa4','#c8847c'],
  ['orchard','Фруктовый сад','#94bb82','#d9bb78','#d39490','#a4abd8','#74b3ad'],
  ['northern','Северное сияние','#70b8b2','#8ac4ae','#86a7d8','#a998d5','#d6aacb'],
  ['glass','Морское стекло','#81c9bf','#99cbdc','#aac0de','#d4c0db','#dfbeaa'],
  ['dusk','Сумерки','#8e9de1','#ab92c9','#db9cae','#dcad8f','#98abc0'],
  ['reef','Риф','#83b4c6','#84bcaa','#cdd091','#debc8b','#d38f95'],
  ['ceramic','Керамика','#adc0d6','#d1d6dc','#c7b5cf','#e2afa8','#b9c9b4'],
  ['violet','Дикая сирень','#b4a0d4','#d5a5c5','#e6b79c','#b2badc','#93b8b9'],
  ['citrus','Цитрус','#d7c475','#c0cc92','#a0ccb0','#82b7bf','#e3ab91'],
  ['marble','Мрамор','#a9b5c5','#c6c7d7','#ded6cf','#caafa6','#b9bb9e'],
  ['denim','Выцветший деним','#749fca','#9abcd5','#b2c9cb','#a1bba8','#b4acd2'],
  ['acacia','Акация','#b9bc82','#d4c484','#e1b095','#bf9fb6','#98b4be'],
  ['rose','Роза и дым','#cd909f','#e0a6a7','#e2baa4','#bba8ca','#a3acbc'],
  ['midnight','Лунный свет','#859bbd','#afadc9','#d4b8ce','#b2c7d8','#c5c6e4'],
  ['sage','Шалфей','#8caa86','#b0c6a4','#c6cdb1','#d1c1a8','#a4bac4'],
  ['lagoon','Лагуна','#6cacae','#81bacb','#b0bcde','#cab4d3','#aebcb1'],
  ['prism','Призма','#35e5b3','#38bfff','#b381ff','#ff6f94','#ffb54d','#dce87c'],
  ['oxide','Медь и кобальт','#7ac9f5','#7f92ff','#b98ae0','#f19b75','#ffd5a0','#89dbca'],
  ['laser','Лазурь и фуксия','#3decff','#5479ff','#a384ff','#f77acb','#ff9e75','#b4f7bd'],
  ['glasswork','Цветное стекло','#4af3c2','#45a7ff','#9373f6','#ef7ac7','#ff8357','#ffdb62'],
  ['eclipse','Затмение','#59efff','#ed77bb','#eea96b','#b86bb8','#fbce8a'],
  ['frost','Иней','#b2f3ff','#a2d9ff','#a6f1dd','#d0f7a9','#e7e2ff'],
  ['springfire','Тёплый неон','#ffbe58','#ff8297','#ffdb79','#f99fd9','#ffab79'],
  ['custom','Своя палитра'],
];
const PALETTE_LOOKUP=new Map(PALETTES.map(([id,,...colors])=>[id,colors]));
const BACKGROUNDS={
  ink:['#101519','#1b262c'], smoke:['#19181e','#2d2732'], navy:['#101b25','#223240'],
  paper:['#e8e4d9','#f3eee1'], black:['#090c0e','#13191c'],
};

function rgb(hex) {
  return [1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
}

function circle(ctx,x,y,r,fill,stroke,width=1) {
  ctx.beginPath();
  ctx.arc(x,y,Math.max(.001,r),0,TAU);
  if(fill) {ctx.fillStyle=fill;ctx.fill();}
  if(stroke) {ctx.lineWidth=width;ctx.strokeStyle=stroke;ctx.stroke();}
}

function line(ctx,x,y,toX,toY,tint,width) {
  ctx.beginPath();
  ctx.moveTo(x,y);
  ctx.lineTo(toX,toY);
  ctx.strokeStyle=tint;
  ctx.lineWidth=width;
  ctx.stroke();
}

function arc(ctx,r,from,to,tint,width,x=0,y=0) {
  ctx.beginPath();
  ctx.arc(x,y,r,from,to);
  ctx.strokeStyle=tint;
  ctx.lineWidth=width;
  ctx.stroke();
}

function layerCanvas(scale=1) {
  const surface=document.createElement('canvas');
  surface.width=surface.height=Math.ceil(960*scale);
  return surface;
}

class Renderer {
  constructor(canvas,settings) {
    this.canvas=canvas;
    this.ctx=canvas.getContext('2d',{alpha:false});
    this.ctx.imageSmoothingQuality='high';
    this.settings=settings;
    this.scale=canvas.width/WIDTH;
    const colors=(settings.palette==='custom'?settings.colors:PALETTE_LOOKUP.get(settings.palette)).map(rgb);
    const darker=settings.background==='paper'?.80:1;
    this.palette=Array.from({length:colors.length*64},(_,i)=>{
      const index=Math.floor(i/64),f=i%64/64;
      const a=colors[index],b=colors[(index+1)%colors.length];
      const raw=a.map((value,channel)=>mix(value,b[channel],f));
      const neutral=raw[0]*.30+raw[1]*.59+raw[2]*.11;
      return raw.map(value=>Math.round(clamp(mix(neutral,value,settings.saturation)*darker,0,255))).join(',');
    });
    this.colors=new Array(this.palette.length*65);
    if(settings.mode==='paint') {
      this.ink=layerCanvas(this.scale);
      this.inkCtx=this.ink.getContext('2d');
      this.inkCtx.scale(this.scale,this.scale);
    }
    this.lastInk=0;
    const ringDark=settings.background==='black'&&settings.mode==='ring';
    const [base,center]=ringDark?['#08060d','#110c17']:BACKGROUNDS[settings.background];
    this.ctx.setTransform(canvas.width/WIDTH,0,0,canvas.height/HEIGHT,0,0);
    this.background=this.ctx.createRadialGradient(WIDTH/2,HEIGHT*.5,40,WIDTH/2,HEIGHT*.5,850);
    this.background.addColorStop(0,center);
    this.background.addColorStop(1,base);
    this.primary=settings.background==='paper'?'#3f4a51':'#e9e3d6';
  }

  color(phase,alpha=1) {
    const n=this.palette.length;
    const hue=((Math.round(phase*64)%n)+n)%n;
    const opacity=clamp(Math.round(alpha*64),0,64);
    const index=hue*65+opacity;
    return this.colors[index]??(this.colors[index]=`rgba(${this.palette[hue]},${opacity/64})`);
  }

  paint(scene,time) {
    const ctx=this.inkCtx;
    if(this.lastInk<scene.ink.length) {
      ctx.save();
      ctx.translate(480,480);
      ctx.beginPath();ctx.arc(0,0,RADIUS,0,TAU);ctx.clip();
      while(this.lastInk<scene.ink.length) {
        const d=scene.ink[this.lastInk++];
        const radius=paintRadius(d.r,this.settings);
        const tintSpan=this.settings.colorMode==='still'?0:.6;
        circle(ctx,d.x,d.y,radius,this.color(d.tint,.985),
          this.color(d.tint+tintSpan,.75),clamp(radius*.041,1.8,5));
        if(radius>42) {
          arc(ctx,radius*.84,-2.62,-.52,this.color(d.tint+tintSpan*.54,.53),2,d.x,d.y);
        }
      }
      ctx.restore();
    }
    const settle=this.settings.autoFit?0:paintSettle(time,this.settings.duration);
    if(settle>0) {
      const under=this.ctx.createRadialGradient(0,0,0,0,0,RADIUS);
      const tint=this.settings.colorMode==='still'?0:scene.colorAt(time);
      under.addColorStop(0,this.color(tint,.96));
      under.addColorStop(.60,this.color(this.settings.colorMode==='still'?tint:tint+.5,.94));
      under.addColorStop(1,this.color(tint,.90));
      circle(this.ctx,0,0,settle*RADIUS,under);
    }
    this.ctx.drawImage(this.ink,-480,-480,960,960);
    return Math.floor(100*scene.coverage.covered/scene.coverage.total);
  }

  drawThreads(scene,time,x,y) {
    const {thread,threadWidth}=this.settings;
    for(const anchor of scene.strings) {
      line(this.ctx,anchor.x,anchor.y,x,y,this.color(anchor.color,thread),threadWidth);
    }
    const newest=scene.strings.at(-1),impact=scene.impact;
    if(!newest||!impact) return;
    const fade=1-ease((time-impact.time)/.35);
    if(fade<=0) return;
    line(this.ctx,newest.x,newest.y,x,y,this.color(newest.color,fade*thread*.4),threadWidth+4*fade);
    circle(this.ctx,newest.x,newest.y,3+6*fade,this.color(newest.color,fade*thread));
  }

  drawTrail(scene,time,r) {
    if(!this.settings.trail||!supportsTrail(scene.mode)||scene.finishedAt!==null) return;
    const length=scene.mode==='speed'
      ? mix(.13,.24,clamp((Math.hypot(scene.ball.vx,scene.ball.vy)/scene.settings.speed-1)/(scene.settings.cap-1),0,1))
      : .19;
    for(let i=1;i<scene.trail.length;i++) {
      const a=scene.trail[i-1],b=scene.trail[i],alpha=clamp(1-(time-b.time)/length,0,1);
      if(alpha<=0) continue;
      line(this.ctx,a.x,a.y,b.x,b.y,this.color(b.tint,alpha**2*.68),Math.max(1,r*.84*alpha));
    }
  }

  drawImpact(scene,time,tint) {
    if(!scene.impact) return;
    const age=time-scene.impact.time;
    const fade=1-ease(age/.32);
    if(fade<=0) return;
    const angle=Math.atan2(scene.impact.y,scene.impact.x),span=.13+age*.95;
    arc(this.ctx,RADIUS+age*90,angle-span,angle+span,this.color(tint,fade*.9),2.2+fade*3);
  }

  drawRingPasses(ring,time,radiusAt,shade) {
    const ctx=this.ctx;
    for(const pass of ring.passes) {
      const age=Math.max(0,time-pass.time);
      if(age>.42) continue;
      const fade=1-ease(age/.42),radius=radiusAt(pass.radius);
      for(let i=0;i<7;i++) {
        const angle=pass.angle+(i-3)*(.028+age*.11);
        const distance=radius+age*(56+i%3*65);
        circle(ctx,distance*Math.cos(angle),distance*Math.sin(angle),1.2+fade*(1+i%3*.65),
          this.color(shade+.1*i,fade*.83));
      }
    }
    if(ring.rebound) {
      const age=Math.max(0,time-ring.rebound.time);
      if(age<.25) {
        const {x,y,angle}=ring.rebound,fade=1-ease(age/.25),radius=radiusAt(Math.hypot(x,y));
        const width=.05+age*.69;
        arc(ctx,radius+age*48,angle-width,angle+width,this.color(shade+.37,fade*.76),1+fade*2.7);
      }
    }
    if(ring.exit) {
      const age=Math.max(0,time-ring.exit.time);
      if(age>1) return;
      const fade=1-ease(age),{gap,half}=ring.exit;
      const span=(TAU-2*half)/12,radius=radiusAt(ring.exit.radius);
      for(let i=0;i<12;i++) {
        const drift=((i%3)-1)*age*.19,start=gap+half+i*span+drift;
        const distance=radius+age*(64+i%4*26);
        arc(ctx,distance,start,start+span*(.88-age*.39),this.color(shade+i*.085,fade*.87),1.1+fade*2.4);
      }
    }
  }

  renderRings(scene,time,x,y,ballRadius) {
    const {ctx,settings:s}=this,{ring}=scene;
    const remaining=s.rings-ring.count;
    const release=ease((1-remaining/s.rings-.74)/.26);
    const pulse=1-ease((time-ring.last)/.27);
    const spacing=ringSpacing(s.rings);
    const edge=ring.camera-24*spacing/RING_DISPLAY_SPACING;
    const radiusAt=(world)=>world<edge
      ? world*(RING_BASE_RADIUS-24)/edge
      : RING_BASE_RADIUS+(world-ring.camera)*RING_DISPLAY_SPACING/spacing;
    const project=(x,y)=>{
      const distance=Math.hypot(x,y);
      const scale=distance>0?radiusAt(distance)/distance:1;
      return {x:x*scale,y:y*scale};
    };
    const radius=radiusAt(ringRadius(ring.count,spacing));
    const shade=s.colorMode==='still'?0:mix(1.55+.52*Math.sin(ring.count/s.batch*.44),3.7,release);
    const zoom=1.86-.12*pulse-.12*release;
    ctx.save();
    ctx.scale(zoom,zoom);
    if(remaining>0) {
      const field=ctx.createRadialGradient(0,0,radius,0,0,radius+510);
      field.addColorStop(0,this.color(shade,.87));
      field.addColorStop(.18,this.color(shade+.28,.5));
      field.addColorStop(.49,this.color(shade+.48,.24));
      field.addColorStop(1,this.color(shade+.7,.03));
      const size=Math.min(222,remaining);
      const space=RING_DISPLAY_SPACING;
      const corridor=Array.from({length:size+1},(_,i)=>ringArc(ring,s,ring.count+i));
      const {angle:heading,half:opening}=corridor[0];
      // Cut the corridor out of the same annulus that lights the individual rings.
      ctx.save();
      const outerRadius=radius+Math.max(3,size*space);
      ctx.beginPath();
      ctx.arc(0,0,radius,heading+opening,heading+TAU-opening);
      for(let i=1;i<=size;i++) {
        const {angle,half:width}=corridor[i],distance=radius+i*space;
        ctx.lineTo(distance*Math.cos(angle-width),distance*Math.sin(angle-width));
      }
      const {angle:outerAngle,half:outerGap}=corridor[size];
      ctx.arc(0,0,outerRadius,outerAngle-outerGap,outerAngle+outerGap-TAU,true);
      for(let i=size-1;i>=0;i--) {
        const {angle,half:width}=corridor[i],distance=radius+i*space;
        ctx.lineTo(distance*Math.cos(angle+width),distance*Math.sin(angle+width));
      }
      ctx.closePath();
      ctx.clip();
      circle(ctx,0,0,outerRadius,field);
      ctx.restore();
      ctx.beginPath();
      for(let i=1;i<size;i++) {
        const {angle,half:width}=corridor[i],distance=radius+i*space,start=angle+width;
        ctx.moveTo(distance*Math.cos(start),distance*Math.sin(start));
        ctx.arc(0,0,distance,start,angle+TAU-width);
      }
      ctx.lineWidth=.68;
      ctx.strokeStyle=this.color(shade+.35,.62);
      ctx.stroke();
      ctx.shadowColor=this.color(shade,.95);ctx.shadowBlur=21;
      arc(ctx,radius,heading+opening,heading+TAU-opening,'#ffefe9',1.9+release*.6);
      ctx.shadowBlur=0;
      for(let i=0;i<Math.min(18,size);i+=3) {
        const {angle,half}=corridor[i],distance=radius+i*space;
        const fade=1-i/21;
        for(const tip of [angle-half,angle+half]) {
          circle(ctx,distance*Math.cos(tip),distance*Math.sin(tip),1+fade*(2+release),
            this.color(shade+.35,fade*.94));
        }
      }
    }
    this.drawRingPasses(ring,time,radiusAt,shade);
    const trail=scene.trail;
    for(let i=1;i<trail.length;i++) {
      const a=trail[i-1],b=trail[i],fade=clamp(1-(time-b.time)/.18,0,1);
      if(fade>0) {
        const start=project(a.x,a.y),end=project(b.x,b.y);
        line(ctx,start.x,start.y,end.x,end.y,this.color(0,fade*.33),10*fade+1);
        line(ctx,start.x,start.y,end.x,end.y,'rgba(151,251,255,'+fade*.76+')',4*fade+1);
      }
    }
    const center=project(x,y);
    ctx.shadowColor=this.color(0,.95);ctx.shadowBlur=17;
    circle(ctx,center.x,center.y,ballRadius,'#a2f9ff',this.color(0,.93),1.4);
    ctx.shadowBlur=0;
    ctx.restore();
    return String(remaining);
  }

  ball(x,y,r,tint,glowing=true) {
    const ctx=this.ctx,fill=ctx.createRadialGradient(x-.31*r,y-.38*r,0,x,y,1.05*r);
    fill.addColorStop(0,'#fff1d7');
    fill.addColorStop(.42,this.color(tint));
    fill.addColorStop(1,this.color(tint+.27));
    if(glowing) {
      ctx.shadowColor=this.color(tint,.45);
      ctx.shadowBlur=Math.min(12,r*.32);
    }
    circle(ctx,x,y,r,fill,this.color(tint+.38,.71),Math.min(3,r*.075));
    ctx.shadowBlur=0;
  }

  draw(scene,time,between=0) {
    const ctx=this.ctx,s=this.settings,ball=scene.ball,previous=scene.previous;
    const x=mix(previous.x,ball.x,between),y=mix(previous.y,ball.y,between),r=mix(previous.r,ball.r,between);
    const tint=scene.colorAt(time),age=time-(scene.finishedAt??Infinity);
    ctx.setTransform(this.canvas.width/WIDTH,0,0,this.canvas.height/HEIGHT,0,0);
    ctx.fillStyle=this.background;ctx.fillRect(0,0,WIDTH,HEIGHT);
    const scale=s.compactFootage?.68:.91;
    ctx.save();ctx.translate(WIDTH/2,HEIGHT/2-(s.compactFootage?22:43));ctx.scale(scale,scale);ctx.lineCap='round';
    if(scene.motion) {
      const measure=MOTION_DRAW[s.mode](this,scene,time,x,y,r,tint);
      for(const p of scene.dust) circle(ctx,p.x,p.y,p.r,this.color(p.tint,clamp(p.life*.6,0,.65)));
      ctx.restore();
      this.drawHud(measure,time,scene.motion.escaped);
      return measure;
    }
    if(ringMode(s.mode)) {
      const measure=this.renderRings(scene,time,ball.x,ball.y,ball.r);
      ctx.restore();
      this.drawHud(measure,time,Boolean(scene.ring.exit));
      return measure;
    }
    const last=scene.hits%10,teens=scene.hits%100>=11&&scene.hits%100<=14;
    let measure=scene.hits+' '+(!teens&&last===1?'удар':!teens&&last>=2&&last<=4?'удара':'ударов');
    if(s.mode==='paint') {
      ctx.save();
      if(age>=0) {
        ctx.globalAlpha=1-ease(age/.4);
        const scale=1+ease(age/.4)*.04;
        ctx.scale(scale,scale);
      }
      measure=this.paint(scene,time)+'%';
      ctx.restore();
    }
    if(s.mode==='strings') this.drawThreads(scene,time,x,y);
    if(age<0||s.mode==='strings') circle(ctx,0,0,RADIUS,null,this.color(s.mode==='strings'?1:tint,.76),3);
    if(age<0&&s.mode==='grow') {
      const pressure=clamp((r/RADIUS-.42)/.55,0,1);
      if(pressure>0) circle(ctx,0,0,RADIUS+6,null,this.color(tint,pressure*.5),2+pressure*5);
    }
    if(s.mode==='grow'||s.mode==='paint'||s.mode==='speed') this.drawImpact(scene,time,tint);
    if(age>=0&&age<1.6&&s.mode!=='strings') {
      const growth=ease(age/1.6),life=1-growth;
      for(let fragment=0;fragment<16;fragment++) {
        const start=fragment*TAU/16+.035*(fragment%3+1)*growth;
        arc(ctx,RADIUS+age*(15+fragment%3*11),start,start+.32-life*.012,
          this.color(tint+fragment*.14,life*.73),Math.max(1,4*life));
      }
    }
    if(s.mode==='speed') measure=(Math.hypot(ball.vx,ball.vy)*s.speed/scene.settings.speed).toFixed(0)+' px/s';
    if(age<0||s.mode==='strings') {
      this.drawTrail(scene,time,r);
      this.ball(x,y,r,tint);
    }
    for(const p of scene.dust) {
      const alpha=clamp(p.life*1.35,0,1);
      if(s.mode==='grow'||s.mode==='paint') {
        line(ctx,p.x-p.vx*.028,p.y-p.vy*.028,p.x,p.y,this.color(p.tint,alpha*.36),p.r*.7);
        circle(ctx,p.x,p.y,p.r,this.color(p.tint,alpha),this.color(p.tint+.18,alpha*.82),.9);
      } else circle(ctx,p.x,p.y,p.r,this.color(p.tint,alpha*.55));
    }
    ctx.restore();
    this.drawHud(measure);
    return measure;
  }

  drawHud(measure,time=0,escaped=false) {
    if(!this.settings.hud||!measure) return;
    const {ctx}=this;
    ctx.textAlign='center';ctx.textBaseline='middle';
    const rings=ringMode(this.settings.mode),compact=this.settings.compactFootage;
    const center=rings||this.settings.mode==='spring';
    const centerY=HEIGHT/2-(compact?22:43);
    ctx.font=center?(compact?'780 106px Arial':'780 142px Arial'):(compact?'650 38px Arial':'650 42px Arial');
    ctx.textBaseline=center?'middle':'alphabetic';
    const y=center?centerY:compact?1288:1395;
    ctx.fillStyle=this.primary;
    if(center) {
      if(this.settings.mode==='spring') ctx.fillStyle=escaped?'#ffcd79':'#d6e0e5a0';
      if(rings&&escaped) ctx.fillStyle='#ffdf9f';
      ctx.shadowColor='#080611';
      ctx.shadowBlur=12;
    }
    ctx.fillText(measure,WIDTH/2,y);
    ctx.shadowBlur=0;
    if(rings&&!escaped&&time<2.1) {
      ctx.globalAlpha=1-ease((time-1.45)/.65);
      ctx.font=compact?'750 39px Arial':'750 50px Arial';
      ctx.fillStyle=this.primary;
      ctx.fillText('Выберется ли шар?',WIDTH/2,compact?651:275);
      ctx.globalAlpha=1;
    }
    if(rings&&escaped) {
      ctx.font=compact?'700 38px Arial':'700 49px Arial';
      ctx.fillText('Свободен',WIDTH/2,centerY+(compact?92:118));
    }
    if(this.settings.mode==='spring'&&!compact) {
      ctx.font='750 54px Arial';
      ctx.fillStyle=this.primary;
      ctx.fillText('Эффект бабочки',WIDTH/2,305);
    }
  }
}
