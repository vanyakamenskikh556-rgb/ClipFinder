const TAU=2*Math.PI;
const STEP=1/240;
const WIDTH=1080, HEIGHT=1920, RADIUS=459;
const MODES=[
  {id:'mosaic',group:'Новые сцены',name:'Световая мозаика',text:'Шар зажигает клетки по пути. Когда мозаика заполнена, по ней проходит световая волна.'},
  {id:'orbit',group:'Новые сцены',name:'Орбитальная розетка',text:'Шар оставляет короткие следы. Итоговый силуэт открывается в конце сцены.'},
  {id:'ring',group:'Кольца',name:'Побег из колец',text:'Счётчик уменьшается с каждым пройденным кольцом. Шар отражается от сплошных участков дуг.'},
  {id:'escape',group:'Кольца',name:'Ловушка колец',text:'Шар проходит через зазор, и все оставшиеся кольца одновременно разворачиваются.'},
  {id:'spring',group:'Кольца',name:'Эффект бабочки',text:'Шар падает с одной точки. Каждый разбитый шар меняет траекторию следующего, пока тот не найдёт выход.'},
  {id:'grow',group:'Траектория',name:'Растущий шар',text:'Шар растёт при ударах и раскалывает окружность.'},
  {id:'speed',group:'Траектория',name:'Разгон',text:'Удары ускоряют шар, пока он не достигнет предела.'},
  {id:'paint',group:'Траектория',name:'Цветная лента',text:'След закрашивает диск, а в финале круг разлетается на маленькие шарики.'},
  {id:'strings',group:'Траектория',name:'Нити',text:'С каждым отскоком новая нить тянется от стенки к шарику.'},
  {id:'wall',group:'Траектория',name:'Кирпичная ловушка',text:'От ударов шар сжимается, а из стенки внутрь растут ребристые конусы.'},
];

const noteScale=[0,2,4,7,9,12,14,16,19,21,24,26];
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
const mix=(from,to,p)=>from+(to-from)*p;
const ease=p=>{const f=clamp(p,0,1);return f*f*(3-2*f);};
const angleDelta=(angle,target)=>Math.atan2(Math.sin(target-angle),Math.cos(target-angle));
const ringMode=mode=>mode==='ring';
const supportsGravity=mode=>ringMode(mode)||mode==='escape'||mode==='spring'||mode==='strings'||mode==='wall';
const hasFinale=mode=>ringMode(mode)||mode==='grow'||mode==='speed'||mode==='paint'||mode==='orbit'||mode==='mosaic'||mode==='wall'||mode==='escape'||mode==='spring';
const supportsTrail=mode=>ringMode(mode)||mode==='escape'||mode==='grow'||mode==='speed';
const finaleTime=duration=>duration-1.6;

function paintRadius(radius,settings) {
  const width=settings.trailWidth;
  const progress=settings.autoFit?ease((radius/RADIUS-.64)/.30):0;
  return radius*mix(width,Math.max(1,width),progress);
}

function randomFrom(value) {
  let seed=value>>>0;
  return ()=>{
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return seed/4294967296;
  };
}

function disk(x,y,r,speed,direction,tag=0) {
  return {x,y,r,vx:Math.cos(direction)*speed,vy:Math.sin(direction)*speed,tag,life:Infinity};
}

function wallIntersection(body,boundary) {
  const x=body.x,y=body.y,vx=body.vx,vy=body.vy;
  const squareSpeed=vx*vx+vy*vy;
  const projection=x*vx+y*vy;
  const remaining=Math.max(0,boundary*boundary-x*x-y*y);
  return (-projection+Math.sqrt(projection*projection+squareSpeed*remaining))/Math.max(.0001,squareSpeed);
}

function reflect(body,nx,ny) {
  const outward=body.vx*nx+body.vy*ny;
  if (outward<=0) return;
  body.vx-=2*outward*nx;
  body.vy-=2*outward*ny;
}

function rotate(body,angle) {
  const {vx,vy}=body,cos=Math.cos(angle),sin=Math.sin(angle);
  body.vx=vx*cos-vy*sin;
  body.vy=vx*sin+vy*cos;
}

function setSpeed(body,speed) {
  const ratio=speed/Math.max(.001,Math.hypot(body.vx,body.vy));
  body.vx*=ratio;
  body.vy*=ratio;
}

function applyGravity(ball,{gravity,speed}) {
  if(gravity<=0) return;
  ball.vy+=gravity*speed*speed/700*STEP;
  if(Math.hypot(ball.vx,ball.vy)>speed*1.65) setSpeed(ball,speed*1.65);
}

// Solve the contact along the current flight, then use the remaining part of the step.
function advanceDisk(body,seconds,arena,onContact) {
  const limit=Math.max(2,arena-body.r);
  const limitSquared=limit*limit;
  const oldSquared=body.x*body.x+body.y*body.y;
  if(oldSquared>limitSquared) {
    const scale=limit/Math.sqrt(oldSquared);
    body.x*=scale;
    body.y*=scale;
  }
  const x=body.x+body.vx*seconds,y=body.y+body.vy*seconds;
  if(x*x+y*y<limitSquared) {
    body.x=x;body.y=y;
    return;
  }
  const impact=wallIntersection(body,limit);
  if (impact>seconds) {
    body.x+=body.vx*seconds;
    body.y+=body.vy*seconds;
    return;
  }
  body.x+=body.vx*impact;
  body.y+=body.vy*impact;
  const length=Math.max(.001,Math.hypot(body.x,body.y));
  const nx=body.x/length,ny=body.y/length;
  const {vx,vy}=body;
  reflect(body,nx,ny);
  if(onContact?.(nx,ny)===false) {
    body.vx=vx;
    body.vy=vy;
  }
  const rest=seconds-impact;
  body.x+=body.vx*rest;
  body.y+=body.vy*rest;
}

const RING_BASE_RADIUS=137;
const RING_DISPLAY_SPACING=2.35;
const ringSpacing=count=>Math.min(RING_DISPLAY_SPACING,360/count);
const ringRadius=(index,spacing)=>RING_BASE_RADIUS+index*spacing;

function ringArc(ring,settings,index) {
  const section=Math.floor(index/settings.batch);
  const half=settings.gap*Math.PI/360;
  const align=ease((index/Math.max(1,settings.rings-1)-.74)/.26);
  const offset=(section%2)*(half*1.75+.29)*(1-.88*align);
  const stagger=(.068*Math.sin(index*1.73)+.038*Math.sin(index*.27))*(1-.65*align);
  return {angle:ring.gap+offset+stagger,half};
}

function defaultsFor(id) {
  const speeds={ring:475,escape:480,spring:720,grow:425,speed:370,paint:460,strings:430,wall:460,mosaic:590,orbit:580};
  const palettes={ring:'eclipse',escape:'frost',spring:'springfire',grow:'oxide',speed:'laser',paint:'glasswork',strings:'tide',
    wall:'limestone',mosaic:'prism',orbit:'oxide'};
  return {
    mode:id,speed:speeds[id],duration:30,fps:60,seed:4381,palette:palettes[id],
    colors:['#75b9ab','#94a7db','#d59bbf','#e3ad86','#c9cf97'],colorMode:'bounce',
    background:id==='ring'||id==='spring'?'black':'ink',hud:true,trail:true,saturation:1,sound:false,exportSound:false,autoFinale:true,autoFit:false,
    rings:1991,batch:128,gap:54,gravity:id==='spring'?.4:0,growth:1.13,cap:2.55,thread:.85,springGap:24,
    bricks:57,wallGrowth:.4,wallShrink:3,escapeRings:6,escapeGap:46,threadWidth:4,trailWidth:1,tileSize:45,mosaicBall:1,orbitShape:"surprise",ribbon:2.4,
  };
}

class Scene {
  constructor(settings) {
    this.settings={...settings,colors:[...settings.colors]};
    this.mode=settings.mode;
    this.time=0;
    this.random=randomFrom(settings.seed);
    this.visualRandom=randomFrom(settings.seed^0x9e3779b9);
    this.ball=disk(-124,72,settings.mode==='paint'?15:17,settings.speed,
      -1.05+this.random()*1.7);
    this.initialRadius=this.ball.r;
    this.previous={...this.ball};
    this.radiusGoal=this.ball.r;
    this.hits=0;
    this.lastContact=-1;
    this.impact=null;
    this.events=[];
    this.finishedAt=null;
    this.ballColor=0;
    this.colorFrom=0;
    this.colorTime=0;
    this.trail=[];
    this.ink=[];
    this.lastStamp=null;
    this.strings=[];
    this.dust=[];
    this.ringDeadline=settings.ringDeadline??settings.duration-1.9;
    this.ring={count:0,gap:-Math.PI*.53,last:-10,ricochets:0,camera:RING_BASE_RADIUS,passes:[]};
    this.motion=makeMotion(this);
    if(this.motion) Object.assign(this.previous,{x:this.ball.x,y:this.ball.y,r:this.ball.r});
    if (ringMode(this.mode)) {
      Object.assign(this.ball,{x:-82,y:42,r:10});
      if(settings.rings>settings.batch) {
        const {vx,vy}=this.ball,bearing=Math.atan2(vy,vx);
        const start=RING_BASE_RADIUS*.58;
        this.ball.x=start*Math.cos(bearing-.22);
        this.ball.y=start*Math.sin(bearing-.22);
        const flight=wallIntersection(this.ball,RING_BASE_RADIUS);
        this.ring.gap=Math.atan2(this.ball.y+vy*flight,this.ball.x+vx*flight);
      }
      this.previous={...this.ball};
    }
    if(this.mode==='paint') {
      this.coverage=new PaintCoverage();
      this.paintStamp(true);
    }
  }

  colorAt(time=this.time) {
    if(this.settings.colorMode==='still') return 0;
    if(this.settings.colorMode==='flow') return time*.58;
    return mix(this.colorFrom,this.ballColor,ease((time-this.colorTime)/.23));
  }

  bounceColor() {
    if (this.settings.colorMode!=='bounce') return;
    if (this.hits>1&&this.time-this.colorTime<.14) return;
    this.colorFrom=this.colorAt();
    this.ballColor+=1;
    this.colorTime=this.time;
  }

  note(pitch=noteScale[this.hits%noteScale.length],time=this.time) {
    if (this.mode==='wall'||time-(this.events.at(-1)?.time??-1)>.095) {
      this.events.push({time,pitch});
    }
  }

  finish() {
    if (this.finishedAt!==null) return;
    this.finishedAt=this.time;
    if(['orbit','mosaic','wall','escape','strings','spring','ring'].includes(this.mode)) return;
    const ring=RADIUS;
    const burst=this.mode==='grow'||this.mode==='paint',count=burst?154:48;
    for(let i=0;i<count;i++) {
      const angle=i*TAU/count+(burst?this.visualRandom()*.14:0);
      const origin=burst?(i%4===0?90+this.visualRandom()*230:ring-28):ring;
      const speed=burst?85+this.visualRandom()*365:62+this.visualRandom()*115;
      this.dust.push({x:Math.cos(angle)*origin,y:Math.sin(angle)*origin,
        vx:Math.cos(angle)*speed,vy:Math.sin(angle)*speed,r:burst?2.8+this.visualRandom()*8:1+this.visualRandom()*3,
        tint:this.colorAt()+i*.09,life:.65+this.visualRandom()*(burst?.8:.5)});
    }
  }

  contact(nx,ny) {
    const s=this.settings;
    const point={x:nx*RADIUS,y:ny*RADIUS};
    if(this.mode!=='strings'&&this.time-this.lastContact<.065) return;
    this.lastContact=this.time;
    this.impact={...point,time:this.time};
    this.hits++;
    this.bounceColor();
    if (this.mode==='paint') this.paintStamp(true);
    this.note();
    if (this.mode==='paint'||this.mode==='grow'||this.mode==='strings') {
      const goal=this.mode==='strings'?RADIUS*.30:this.mode==='paint'?RADIUS*(s.autoFit?.975:.8):RADIUS-24;
      const progress=clamp((this.ball.r-this.initialRadius)/(goal-this.initialRadius),0,1);
      const reboundSpeed=s.speed*mix(1,1.6,progress);
      if(Math.hypot(this.ball.vx,this.ball.vy)<reboundSpeed) setSpeed(this.ball,reboundSpeed);
      if(s.autoFit) {
        this.radiusGoal=Math.min(goal,this.radiusGoal*s.growth);
      } else {
        const progress=ease((this.time-.6)/Math.max(.5,s.duration-2.8));
        const schedule=17+(goal-17)*progress**(this.mode==='paint'?1.72:2.65);
        if(this.mode!=='grow'||!s.autoFinale) {
          this.radiusGoal=Math.min(goal,Math.max(schedule,this.radiusGoal*s.growth));
        }
      }
    }
    if (this.mode==='strings') {
      const color=s.colorMode==='bounce'?this.ballColor:this.colorAt();
      this.strings.push({...point,color});
    }
    if (this.mode==='speed') {
      const current=Math.hypot(this.ball.vx,this.ball.vy),limit=s.speed*s.cap;
      const gain=s.speedGain??(s.autoFit?1.12:Math.max(1.035,s.cap**(1.50*RADIUS/(s.speed*Math.max(.5,s.duration-2.4)))));
      const next=current*gain;
      const reachesLimit=next>=limit*.999;
      setSpeed(this.ball,reachesLimit?limit:next);
      if(reachesLimit) this.finish();
    }
    rotate(this.ball,(this.random()-.5)*(this.mode==='paint'?.59:.105));
  }

  paintStamp(force=false) {
    const b=this.ball,last=this.lastStamp;
    const spacing=clamp(b.r*.105,2.8,24);
    if (!force&&last&&Math.hypot(b.x-last.x,b.y-last.y)<spacing&&Math.abs(b.r-last.r)<spacing*.4) return;
    const steps=last?Math.max(1,Math.ceil(Math.hypot(b.x-last.x,b.y-last.y)/spacing)):1;
    for(let i=1;i<=steps;i++) {
      const f=i/steps;
      this.ink.push({x:last?mix(last.x,b.x,f):b.x,y:last?mix(last.y,b.y,f):b.y,
        r:last?mix(last.r,b.r,f):b.r,tint:last?mix(last.tint,this.colorAt(),f):this.colorAt()});
    }
    for(let i=this.ink.length-steps;i<this.ink.length;i++) {
      const d=this.ink[i];
      this.coverage.mark(d.x,d.y,paintRadius(d.r,this.settings));
    }
    this.lastStamp={x:b.x,y:b.y,r:b.r,tint:this.colorAt()};
  }

  runRings() {
    const {settings:s,ball:b,ring:wave}=this;
    const spacing=ringSpacing(s.rings);
    const pace=spacing/RING_DISPLAY_SPACING;
    const opening=Math.min(.44,s.duration*.07);
    const section=Math.floor(wave.count/s.batch);
    const sections=Math.ceil(s.rings/s.batch);
    const due=sections===1&&s.autoFinale?this.ringDeadline:
      mix(opening,this.ringDeadline,section/Math.max(1,sections-1));
    const radius=ringRadius(wave.count,spacing);
    const crossing=this.time-wave.last<=.06;
    const changedSection=wave.count>0&&wave.count%s.batch===0;
    if(wave.count<s.rings&&(!crossing||!changedSection)) {
      const impact=wallIntersection(b,radius);
      const heading=Math.atan2(b.y+b.vy*impact,b.x+b.vx*impact);
      const onFirstFlight=sections>1&&section===0&&wave.ricochets===0;
      const ready=onFirstFlight||crossing||
        (s.autoFit?wave.ricochets>=(wave.count===0?2:1):this.time+Math.min(.5,impact)>=due);
      const arc=ringArc(wave,s,wave.count);
      const aim=heading-(arc.angle-wave.gap)+(ready?0:arc.half+.5);
      const delta=angleDelta(wave.gap,aim);
      const limit=(ready?8.2:1.1)*STEP;
      wave.gap+=clamp(delta,-limit,limit);
    }
    let remaining=STEP;
    while(remaining>1e-8&&wave.count<s.rings) {
      const radius=ringRadius(wave.count,spacing);
      const front=radius-b.r*pace;
      let distance=Math.hypot(b.x,b.y);
      const radialMotion=b.x*b.vx+b.y*b.vy;
      if(distance>=front&&radialMotion<0) {
        // A grazing pass can turn outward within the step while still inside the gap.
        const turn=Math.min(remaining,-radialMotion/(b.vx*b.vx+b.vy*b.vy));
        b.x+=b.vx*turn;b.y+=b.vy*turn;
        remaining-=turn;
        if(remaining<=1e-8) break;
        distance=Math.hypot(b.x,b.y);
      }
      const impact=distance>=front?0:wallIntersection(b,front);
      if(impact>remaining) break;
      b.x+=b.vx*impact;b.y+=b.vy*impact;
      remaining-=impact;
      const heading=Math.atan2(b.y,b.x);
      const arc=ringArc(wave,s,wave.count);
      const clearance=arc.half-Math.asin(b.r/RING_BASE_RADIUS);
      const crossing=wallIntersection(b,radius);
      const exit=Math.atan2(b.y+b.vy*crossing,b.x+b.vx*crossing);
      if(Math.abs(angleDelta(arc.angle,heading))>=clearance||
          Math.abs(angleDelta(arc.angle,exit))>=arc.half) {
        const nx=Math.cos(heading),ny=Math.sin(heading);
        if(distance>front) {
          b.x=front*nx;b.y=front*ny;
        }
        reflect(b,nx,ny);
        this.hits++;
        this.bounceColor();
        this.note();
        wave.ricochets++;
        wave.rebound={x:b.x,y:b.y,angle:heading,time:this.time};
        break;
      }
      const crossingTime=crossing/pace;
      const flight=Math.min(remaining,crossingTime);
      b.x+=b.vx*flight*pace;b.y+=b.vy*flight*pace;
      remaining-=flight;
      if(crossingTime>flight) break;
      wave.count++;
      wave.last=this.time;
      wave.ricochets=0;
      const final=wave.count===s.rings;
      if(final||this.time-(wave.passes.at(-1)?.time??-1)>.085) {
        const pass={angle:exit,radius,time:this.time};
        wave.passes.push(pass);
        if(wave.passes.length>5) wave.passes.shift();
        if(final) wave.exit={...pass,gap:arc.angle,half:arc.half};
      }
      if(final||wave.count%s.batch===0) {
        this.hits++;
        this.bounceColor();
        this.note();
      }
    }
    b.x+=b.vx*remaining;b.y+=b.vy*remaining;
    const focus=ringRadius(Math.min(wave.count,s.rings-1),spacing);
    wave.camera=mix(wave.camera,focus,1-Math.exp(-STEP*12));
    if(wave.count===s.rings&&Math.hypot(b.x,b.y)>focus+115) this.finish();
  }

  step() {
    this.time+=STEP;
    this.previous.x=this.ball.x;
    this.previous.y=this.ball.y;
    this.previous.r=this.ball.r;
    if(this.finishedAt===null) {
      if(supportsGravity(this.mode)&&this.mode!=='spring') applyGravity(this.ball,this.settings);
      if(this.motion) this.motion.step(this);
      else if(ringMode(this.mode)) this.runRings();
      else {
        const b=this.ball;
        const s=this.settings;
        const finale=finaleTime(s.duration);
        if(s.autoFinale&&!s.autoFit&&this.mode==='grow') {
          const progress=clamp(this.time/finale,0,1);
          const curve=mix(2.4,1.3,clamp((s.growth-1.04)/.28,0,1));
          this.radiusGoal=17+(RADIUS-24-17)*progress**curve;
        }
        b.r+=Math.min(this.radiusGoal-b.r,Math.max(14,(this.radiusGoal-b.r)*3.1)*STEP,156*STEP);
        advanceDisk(b,STEP,RADIUS,(nx,ny)=>this.contact(nx,ny));
        if(this.mode==='paint') {
          this.paintStamp();
          if(!s.autoFit) this.coverage.mark(0,0,paintSettle(this.time,s.duration)*RADIUS);
          if(this.coverage.covered===this.coverage.total) this.finish();
        }
        if(this.mode==='grow'&&(s.autoFinale&&!s.autoFit?this.time>=finale:b.r>=RADIUS-24-.05)) {
          b.r=RADIUS-24;
          this.finish();
        }
        if(this.mode==='strings'&&s.autoFit&&b.r>=RADIUS*.30-.05) this.finish();
      }
    }
    let remainingDust=0;
    for(const p of this.dust) {
      p.x+=p.vx*STEP; p.y+=p.vy*STEP; p.life-=STEP;
      if(p.life>0) this.dust[remainingDust++]=p;
    }
    this.dust.length=remainingDust;
    if(this.settings.trail&&supportsTrail(this.mode)&&this.finishedAt===null&&this.trail.length<40&&
        (!this.trail.length||this.time-this.trail.at(-1).time>=1/120)) {
      this.trail.push({x:this.ball.x,y:this.ball.y,r:this.ball.r,tint:this.colorAt(),time:this.time});
    }
    while(this.trail.length&&this.time-this.trail[0].time>.24) this.trail.shift();
  }

  advance(time) {
    while(this.time+STEP<=time+1e-8) this.step();
    return clamp((time-this.time)/STEP,0,1);
  }
}

function paintSettle(time,duration) {
  const reveal=Math.min(1.7,duration*.38);
  return ease((time-(duration-.65-reveal))/reveal);
}

class PaintCoverage {
  constructor() {
    this.rows=new Uint32Array(128);
    this.edges=Array.from({length:64},(_,i)=>Math.sqrt(RADIUS*RADIUS-((i-31.5)*RADIUS/32)**2));
    this.total=0;
    this.covered=0;
    this.mark(0,0,RADIUS);
    this.total=this.covered;
    this.covered=0;
    this.rows.fill(0);
  }

  forEachUncovered(visit) {
    const step=RADIUS/32;
    for(let row=0;row<64;row++) for(let col=0;col<64;col++) {
      const x=(col-31.5)*step,y=(row-31.5)*step;
      if(Math.abs(x)<this.edges[row]&&!(this.rows[row*2+(col>>5)]&(1<<(col%32)))) visit(x,y);
    }
  }

  mark(x,y,r) {
    if(r<=0||(this.total&&this.covered>=this.total)) return;
    const step=RADIUS/32;
    const minY=Math.max(0,Math.ceil((y-r)/step+31.5)),maxY=Math.min(63,Math.floor((y+r)/step+31.5));
    for(let row=minY;row<=maxY;row++) {
      const py=(row-31.5)*step;
      const span=Math.sqrt(Math.max(0,r*r-(py-y)**2)),edge=this.edges[row];
      const from=Math.max(0,Math.floor(Math.max(x-span,-edge)/step+31.5)+1);
      const to=Math.min(63,Math.ceil(Math.min(x+span,edge)/step+31.5)-1);
      for(let block=0;block<2;block++) {
        const start=Math.max(0,from-block*32),end=Math.min(31,to-block*32);
        if(start>end) continue;
        const mask=(0xffffffff<<start)&(0xffffffff>>>(31-end));
        const index=row*2+block,unseen=mask&~this.rows[index];
        this.rows[index]|=mask;
        this.covered+=countBits(unseen);
      }
    }
  }
}

function countBits(bits) {
  bits-=(bits>>>1)&0x55555555;
  bits=(bits&0x33333333)+((bits>>>2)&0x33333333);
  return Math.imul((bits+(bits>>>4))&0x0f0f0f0f,0x01010101)>>>24;
}

function planRingEscape(settings, target) {
  const sceneSettings={...settings,escapePhases:[]};
  if(target!=null) {
    // Choose the starting angle by rehearsing the actual bounces against each ring.
    // A candidate angle must first open at the chosen collision, not at an earlier one.
    const phases=Array.from({length:72},(_,i)=>i*TAU/72);
    for(let index=0;index<settings.escapeRings;index++) {
      const desired=mix(target/settings.escapeRings,target,index/(settings.escapeRings-1));
      const trial=new Scene(sceneSettings);
      const trap=trial.motion;
      const gapOpen=trap.gapOpen.bind(trap);
      const available=new Set(phases);
      let closest=Infinity,chosen;
      trap.gapOpen=(ring,heading,ballRadius)=>{
        if(trap.passed!==index) return gapOpen(ring,heading,ballRadius);
        const clearance=trap.width*.5-Math.asin(ballRadius/ring.radius);
        for(const phase of available) {
          if(Math.abs(angleDelta(ring.angle+phase,heading))>=clearance) continue;
          available.delete(phase);
          const error=Math.abs(trial.time-desired);
          if(error<closest) {closest=error;chosen=phase;}
        }
        return false;
      };
      while(available.size&&trial.time<settings.duration&&trial.time<=desired+closest) trial.step();
      if(chosen==null) break;
      sceneSettings.escapePhases.push(chosen);
    }
  }
  const trial=new Scene(sceneSettings);
  trial.advance(settings.duration);
  return {sceneSettings,finish:trial.finishedAt,escaped:trial.motion.passed};
}

function planScene(settings) {
  if(settings.autoFit) return planAutoScene(settings);
  const sceneSettings={...settings,colors:[...settings.colors]};
  if(!hasFinale(settings.mode)) return {sceneSettings};
  if(settings.mode==='escape') {
    if(!settings.autoFinale) return planRingEscape(sceneSettings);
    const target=settings.duration-1.42;
    const scheduled=planRingEscape(sceneSettings,target);
    if(scheduled.finish!==null) return scheduled;
    const earlier=planRingEscape(sceneSettings,target*.72);
    return earlier.finish!==null||earlier.escaped>scheduled.escaped?earlier:scheduled;
  }
  if(settings.mode==='speed'&&settings.autoFinale) return planSpeedRamp(sceneSettings);
  if(!ringMode(settings.mode)) {
    const trial=new Scene(sceneSettings);
    trial.advance(settings.duration);
    return {sceneSettings,finish:trial.finishedAt};
  }
  const {rings,duration}=settings;
  const limit=Math.min(400,rings);
  sceneSettings.batch=Math.min(settings.batch,limit);
  // Try the same collision simulation that will render the video.
  sceneSettings.ringDeadline=duration-Math.max(1.75,300/settings.speed);
  let trial;
  for(let attempt=0;attempt<5;attempt++) {
    trial=new Scene(sceneSettings);
    trial.advance(duration);
    if(!settings.autoFinale||trial.finishedAt!==null) break;
    if(trial.ring.count===rings&&attempt===0) {
      sceneSettings.ringDeadline-=.85;
    } else if(sceneSettings.batch<limit) {
      sceneSettings.batch=Math.min(limit,Math.ceil(sceneSettings.batch*Math.max(1.3,rings/Math.max(1,trial.ring.count)*1.12)));
    } else if(attempt<4) {
      sceneSettings.ringDeadline=Math.max(duration*.66,sceneSettings.ringDeadline-.8);
    } else break;
  }
  return {sceneSettings,finish:trial.finishedAt,opened:trial.ring.count};
}

function planSpeedRamp(settings) {
  const desired=finaleTime(settings.duration);
  let low=1,high=settings.cap,best;
  for(let attempt=0;attempt<14;attempt++) {
    const speedGain=mix(low,high,.5);
    const sceneSettings={...settings,speedGain};
    const trial=new Scene(sceneSettings);
    trial.advance(settings.duration);
    const finish=trial.finishedAt;
    if(finish!==null&&(!best||Math.abs(finish-desired)<Math.abs(best.finish-desired))) {
      best={sceneSettings,finish};
    }
    if(finish===null||finish>desired) low=speedGain;
    else high=speedGain;
  }
  return best??{sceneSettings:settings,finish:null};
}
