function makeMotion(scene) {
  switch(scene.mode) {
    case 'mosaic': return new Mosaic(scene);
    case 'orbit': return new Orbit(scene);
    case 'wall': return new BrickTrap(scene);
    case 'escape': return new RingEscape(scene);
    case 'spring': return new SpringEscape(scene);
    default: return null;
  }
}

function motionHit(scene) {
  scene.hits++;
  scene.bounceColor();
  scene.note();
}

class Mosaic {
  constructor(scene) {
    const {tileSize,mosaicBall}=scene.settings;
    this.cell=tileSize;
    this.rowHeight=tileSize*Math.sqrt(.75);
    this.limit=399;
    this.tiles=[];
    this.grid=new Map();
    this.lit=[];
    for(let row=-16;row<=16;row++) for(let col=-20;col<=20;col++) {
      const x=tileSize*(col+row*.5),y=this.rowHeight*row;
      if(x*x+y*y>this.limit*this.limit) continue;
      const tile={x,y,lit:false};
      this.tiles.push(tile);
      this.grid.set(row*64+col,tile);
    }
    scene.ball.r=tileSize*mosaicBall/2;
    this.paint(scene);
  }

  paint(scene) {
    const b=scene.ball,single=b.r<=this.cell/2;
    const reach=single?1:Math.ceil(b.r/this.rowHeight)+1;
    const row=Math.round(b.y/this.rowHeight),tint=scene.colorAt();
    let nearest=null,nearestDistance=(this.cell/Math.sqrt(3))**2;
    for(let y=row-reach;y<=row+reach;y++) {
      const col=Math.round(b.x/this.cell-y*.5);
      for(let x=col-reach;x<=col+reach;x++) {
        const tile=this.grid.get(y*64+x);
        if(!tile) continue;
        const distance=(tile.x-b.x)**2+(tile.y-b.y)**2;
        if(single) {
          if(distance<=nearestDistance) {
            nearest=tile;
            nearestDistance=distance;
          }
        } else if(!tile.lit&&distance<=b.r*b.r) this.light(tile,scene.time,tint);
      }
    }
    if(nearest&&!nearest.lit) this.light(nearest,scene.time,tint);
  }

  light(tile,time,tint) {
    tile.lit=true;tile.time=time;tile.tint=tint;
    this.lit.push(tile);
  }

  aimForUnlit(ball) {
    let best=null, nearest=Infinity;
    for(const tile of this.tiles) {
      if(tile.lit) continue;
      const distance=(tile.x-ball.x)**2+(tile.y-ball.y)**2;
      if(distance<nearest) {
        nearest=distance;
        best=tile;
      }
    }
    return best;
  }

  step(scene) {
    const b=scene.ball;
    advanceDisk(b,STEP,434,()=>{
      motionHit(scene);
      if(scene.settings.autoFit) {
        const tile=this.aimForUnlit(b);
        if(tile) {
          const angle=Math.atan2(tile.y-b.y,tile.x-b.x);
          b.vx=scene.settings.speed*Math.cos(angle);
          b.vy=scene.settings.speed*Math.sin(angle);
          return;
        }
      }
      rotate(b,(scene.random()-.5)*.72);
    });
    if(scene.time-(this.lastPaint??-1)>=1/60) {
      this.lastPaint=scene.time;
      this.paint(scene);
      if(this.lit.length===this.tiles.length) scene.finish();
    }
  }
}

const ORBIT_SHAPES=[
  ['heart','Сердце'],['butterfly','Бабочка'],['clover','Клевер'],
  ['hourglass','Песочные часы'],['moon','Полумесяц'],['trefoil','Трилистник'],
];

function orbitOutline(shape,angle) {
  const x=Math.cos(angle),y=Math.sin(angle);
  if(shape==='heart') return {x:23*y**3,y:-(13*x-5*Math.cos(2*angle)-2*Math.cos(3*angle)-Math.cos(4*angle))*20-46};
  if(shape==='butterfly') {
    const radius=77*(Math.exp(Math.cos(angle))-2*Math.cos(4*angle)+Math.sin(angle)**5*.28);
    return {x:radius*y*1.13,y:-radius*x};
  }
  if(shape==='hourglass') return {x:305*x,y:278*Math.sin(2*angle)};
  if(shape==='moon') {
    const phase=angle/TAU;
    if(phase<=.5) {
      const curve=mix(-Math.PI/2,Math.PI/2,phase*2);
      return {x:-330*Math.cos(curve)+76,y:328*Math.sin(curve)};
    }
    const curve=mix(Math.PI/2,-Math.PI/2,(phase-.5)*2);
    return {x:-117*Math.cos(curve)+76,y:328*Math.sin(curve)};
  }
  const radius=214+144*Math.cos(angle*(shape==='clover'?4:3));
  return {x:Math.cos(angle-Math.PI/2)*radius,y:Math.sin(angle-Math.PI/2)*radius};
}

class Orbit {
  constructor(scene) {
    const {settings:s,ball}=scene;
    this.shape=s.orbitShape==='surprise'?ORBIT_SHAPES[Math.floor(scene.random()*ORBIT_SHAPES.length)][0]:s.orbitShape;
    this.path=Array.from({length:289},(_,i)=>orbitOutline(this.shape,i*TAU/288));
    if(s.autoFit) {
      this.distances=[0];
      for(let index=1;index<this.path.length;index++) {
        const a=this.path[index-1],b=this.path[index];
        this.distances.push(this.distances.at(-1)+Math.hypot(b.x-a.x,b.y-a.y));
      }
      this.traceLength=this.distances.at(-1);
      this.flight=0;
      this.pathIndex=0;
      this.approach=this.traceLength*3.4;
      this.blendDistance=260;
    }
    this.revealStart=s.autoFit?this.approach/s.speed:s.duration-Math.min(4.5,Math.max(1.75,s.duration*.29));
    this.finalAt=s.duration-.62;
    this.progress=0;
    this.angle=scene.random()*TAU;
    this.traces=[];
    this.lastTrace=-1;
    this.lastBeat=-1;
    ball.r=18;
    this.place(scene);
  }

  place(scene) {
    const {time,ball}=scene;
    const wave=114*Math.sin(this.angle*.71+2.4);
    const x=(230+wave)*Math.cos(this.angle);
    const y=(260-wave*.42)*Math.sin(this.angle*1.38);
    if(this.distances) {
      const along=Math.max(0,this.flight-this.approach-this.blendDistance);
      const blend=ease((this.flight-this.approach)/this.blendDistance);
      while(this.pathIndex<this.path.length-2&&along>this.distances[this.pathIndex+1]) this.pathIndex++;
      const index=this.pathIndex,from=this.path[index],to=this.path[index+1];
      const fraction=clamp((along-this.distances[index])/(this.distances[index+1]-this.distances[index]),0,1);
      ball.x=mix(x,mix(from.x,to.x,fraction),blend);
      ball.y=mix(y,mix(from.y,to.y,fraction),blend);
      this.progress=(index+fraction)/(this.path.length-1);
      return;
    }
    if(time<this.revealStart) {
      ball.x=x;ball.y=y;
      return;
    }
    const lead=Math.min(.48,(this.finalAt-this.revealStart)*.29);
    const blend=ease((time-this.revealStart)/lead);
    this.progress=clamp((time-this.revealStart-lead)/(this.finalAt-this.revealStart-lead),0,1);
    const index=this.progress*(this.path.length-1);
    const from=this.path[Math.floor(index)],to=this.path[Math.min(this.path.length-1,Math.floor(index)+1)];
    ball.x=mix(x,mix(from.x,to.x,index%1),blend);
    ball.y=mix(y,mix(from.y,to.y,index%1),blend);
  }

  step(scene) {
    const travel=scene.settings.speed*STEP;
    if(this.distances) this.flight+=travel;
    this.angle+=travel/320;
    this.place(scene);
    const beat=Math.floor(this.angle*2/Math.PI);
    if(beat!==this.lastBeat) {
      this.lastBeat=beat;
      motionHit(scene);
    }
    if(scene.time<this.revealStart+.3&&scene.time-this.lastTrace>=.026) {
      this.lastTrace=scene.time;
      this.traces.push({x:scene.ball.x,y:scene.ball.y,tint:scene.colorAt(),time:scene.time});
    }
    if(this.progress>=1) {
      motionHit(scene);
      scene.finish();
    }
  }
}

// "Ode to Joy" in C, with pitches measured in semitones above G3.
const BRICK_MELODY=[
  9,9,10,12,12,10,9,7,5,5,7,9,9,7,7,
  9,9,10,12,12,10,9,7,5,5,7,9,7,5,5,
];

// The wall has one inner edge. Each sample has an independent radial depth.
const BRICK_SLICES=192;
const BRICK_ANGLES=Array.from({length:BRICK_SLICES},(_,i)=>i*(2*Math.PI/BRICK_SLICES));
const BRICK_RAYS=BRICK_ANGLES.map(angle=>({x:Math.cos(angle),y:Math.sin(angle)}));
const BRICK_GROWTH_TIME=.26;

class BrickTrap {
  constructor(scene) {
    this.wall=BRICK_RAYS.map(()=>({from:0,target:0,hit:-1,x:0,y:0}));
    this.changedAt=-1;
    this.sampledAt=-2;
    this.coverage=0;
    this.sampleContour(0);
    const {ball:b}=scene,angle=scene.random()*TAU;
    b.r=28;
    b.x=Math.cos(angle)*(RADIUS-b.r-68);
    b.y=Math.sin(angle)*(RADIUS-b.r-68);
    const heading=angle+.52;
    b.vx=Math.cos(heading)*scene.settings.speed;
    b.vy=Math.sin(heading)*scene.settings.speed;
  }

  depth(slice,time) {
    return mix(slice.from,slice.target,ease((time-slice.hit)/BRICK_GROWTH_TIME));
  }

  sampleContour(time) {
    if(this.sampledAt>=this.changedAt+BRICK_GROWTH_TIME) return;
    this.sampledAt=time;
    let freeArea=0;
    for(let i=0;i<BRICK_SLICES;i++) {
      const slice=this.wall[i],ray=BRICK_RAYS[i];
      const radius=RADIUS-this.depth(slice,time);
      slice.x=ray.x*radius;
      slice.y=ray.y*radius;
      slice.depth=RADIUS-radius;
      freeArea+=radius**2;
    }
    this.coverage=1-freeArea/(BRICK_SLICES*RADIUS**2);
  }

  contact(scene,hit) {
    const {bricks:size,wallGrowth,wallShrink=3}=scene.settings;
    const b=scene.ball;
    scene.hits++;
    scene.bounceColor();
    scene.note(BRICK_MELODY[(scene.hits-1)%BRICK_MELODY.length],hit.time);
    b.r=Math.max(7,b.r*(1-wallShrink/100));
    this.hit={...hit,tint:scene.colorAt()};
    const angle=Math.atan2(hit.y,hit.x);
    const base=RADIUS-Math.hypot(hit.x,hit.y);
    const gain=base>size*.15?size*wallGrowth:size;
    const peak=base+gain;
    const width=.17+Math.min(.86,peak/RADIUS)*1.22;
    const cap=RADIUS-Math.max(9,b.r*1.15);
    let freeArea=0;
    for(let i=0;i<BRICK_SLICES;i++) {
      const slice=this.wall[i];
      const position=Math.max(0,1-Math.abs(angleDelta(angle,BRICK_ANGLES[i]))/width);
      const taper=position*position*(2-position);
      const depth=Math.min(cap,Math.max(peak*taper,slice.target+gain*taper*.81));
      if(depth>slice.target+.015) this.raise(slice,depth,hit.time);
      freeArea+=(RADIUS-slice.target)**2;
    }
    this.changedAt=hit.time;
    if(freeArea/(BRICK_SLICES*RADIUS**2)<.018) {
      this.sealedAt=hit.time;
      for(const slice of this.wall) this.raise(slice,RADIUS,hit.time);
    }
  }

  raise(slice,target,time) {
    slice.from=this.depth(slice,time);
    slice.target=target;
    slice.hit=time;
  }

  firstImpact(b,seconds) {
    const rim=wallIntersection(b,RADIUS-b.r);
    let flight=Math.min(seconds,rim),hit=null;
    const range=b.r+Math.hypot(b.vx,b.vy)*flight+1;
    const speedSquared=b.vx*b.vx+b.vy*b.vy;
    for(let i=0;i<BRICK_SLICES;i++) {
      const start=this.wall[i],end=this.wall[(i+1)%BRICK_SLICES];
      if(start.depth<.1&&end.depth<.1) continue;
      if(b.x+range<Math.min(start.x,end.x)||b.x-range>Math.max(start.x,end.x)||
         b.y+range<Math.min(start.y,end.y)||b.y-range>Math.max(start.y,end.y)) continue;
      const dx=end.x-start.x,dy=end.y-start.y,length=Math.hypot(dx,dy);
      const nx=dy/length,ny=-dx/length;
      const x=b.x-start.x,y=b.y-start.y;
      const approach=b.vx*nx+b.vy*ny,normal=x*nx+y*ny;
      const edgeTime=approach>0?Math.max(0,-b.r-normal)/approach:Infinity;
      if(edgeTime<flight&&normal<b.r) {
        const offset=((x+b.vx*edgeTime)*dx+(y+b.vy*edgeTime)*dy)/length**2;
        if(offset>=0&&offset<=1) {
          flight=edgeTime;
          hit={flight,nx,ny,x:start.x+offset*dx,y:start.y+offset*dy};
        }
      }
      // A sharp tip can touch the ball between the normals of two edges.
      const projection=-(x*b.vx+y*b.vy),distance=x*x+y*y-b.r*b.r;
      const discriminant=projection*projection-speedSquared*distance;
      if(projection<=0||discriminant<=0) continue;
      const tipTime=Math.max(0,distance)/(projection+Math.sqrt(discriminant));
      if(tipTime>=flight) continue;
      const awayX=x+b.vx*tipTime,awayY=y+b.vy*tipTime;
      const separation=Math.hypot(awayX,awayY);
      if(separation<1e-8||(distance<0&&awayX*start.x+awayY*start.y>=0)) continue;
      flight=tipTime;
      hit={flight,nx:-awayX/separation,ny:-awayY/separation,x:start.x,y:start.y};
    }
    if(hit||rim>seconds) return hit;
    const scale=1/(RADIUS-b.r);
    const nx=(b.x+b.vx*rim)*scale,ny=(b.y+b.vy*rim)*scale;
    return {flight:rim,nx,ny,x:nx*RADIUS,y:ny*RADIUS};
  }

  containBall(b) {
    // A growing face can move across the ball between two simulation steps.
    const distance=Math.hypot(b.x,b.y);
    if(distance<1e-8) return;
    const angle=(Math.atan2(b.y,b.x)+TAU)%TAU;
    const index=Math.floor(angle*BRICK_SLICES/TAU)%BRICK_SLICES;
    const start=this.wall[index],end=this.wall[(index+1)%BRICK_SLICES];
    const cross=b.x*(end.y-start.y)-b.y*(end.x-start.x);
    const edge=start.depth<.1&&end.depth<.1?RADIUS:(start.x*end.y-start.y*end.x)*distance/cross;
    if(distance>edge) {
      const scale=Math.max(0,edge-b.r)/distance;
      b.x*=scale;
      b.y*=scale;
    }
  }

  step(scene) {
    const {ball:b,time}=scene;
    if(this.sealedAt!==undefined) {
      this.sampleContour(time);
      if(time>=this.sealedAt+BRICK_GROWTH_TIME) scene.finish();
      return;
    }
    this.sampleContour(time-STEP);
    this.containBall(b);
    let remaining=STEP;
    for(let i=0;i<4&&remaining>1e-8&&this.sealedAt===undefined;i++) {
      const hit=this.firstImpact(b,remaining);
      if(!hit) {
        b.x+=b.vx*remaining;
        b.y+=b.vy*remaining;
        this.containBall(b);
        break;
      }
      remaining-=hit.flight;
      reflect(b,hit.nx,hit.ny);
      this.contact(scene,{...hit,time:time-remaining});
      b.x=hit.x-hit.nx*(b.r+.3);
      b.y=hit.y-hit.ny*(b.r+.3);
      this.containBall(b);
    }
    this.sampleContour(time);
    if(this.sealedAt===undefined) this.containBall(b);
  }
}

class RingEscape {
  constructor(scene) {
    const {settings:s,ball:b}=scene;
    this.width=s.escapeGap*Math.PI/180;
    this.passed=0;
    this.direction=1;
    this.breaks=[];
    this.rings=Array.from({length:s.escapeRings},(_,i)=>({
      radius:mix(116,395,i/(s.escapeRings-1)), angle:scene.random()*TAU+(s.escapePhases?.[i]??0),
    }));
    b.x=-47;b.y=26;b.r=18;
  }

  step(scene) {
    const {ball:b,time}=scene;
    const ring=this.rings[this.passed];
    if(!ring) {
      b.x+=b.vx*STEP;b.y+=b.vy*STEP;
      if(b.x*b.x+b.y*b.y>431*431) scene.finish();
      return;
    }
    const rotation=this.direction*.51*STEP;
    for(let i=this.passed;i<this.rings.length;i++) this.rings[i].angle+=rotation;
    advanceDisk(b,STEP,ring.radius,(nx,ny)=>{
      motionHit(scene);
      const heading=Math.atan2(ny,nx);
      if(this.gapOpen(ring,heading,b.r)) {
        this.breaks.push({radius:ring.radius,angle:ring.angle,heading,time,tint:scene.colorAt(),direction:this.direction});
        this.passed++;
        this.direction*=-1;
        return false;
      }
      rotate(b,(scene.random()-.5)*.11);
    });
  }

  gapOpen(ring,heading,ballRadius) {
    return Math.abs(angleDelta(ring.angle,heading))<this.width*.5-Math.asin(ballRadius/ring.radius);
  }
}

const SPRING_RADIUS=437;
const SPRING_GATE=3.38;
const SHARD_RADIUS=11;

function springLaunchAngle(seed) {
  const random=randomFrom(seed);
  random();
  return 1.06+random()*.61;
}

class SpringEscape {
  constructor(scene) {
    const {settings}=scene;
    this.gap=settings.springGap*Math.PI/180;
    this.contacts=[];
    this.escaped=false;
    // The scene has already used its first random sample for the generic ball.
    const heading=settings.springAngle??springLaunchAngle(settings.seed);
    this.launch=disk(-42,-114,23,settings.speed,heading);
    this.respawnAt=null;
    this.lastDeflection=null;
    Object.assign(scene.ball,this.launch);
  }

  step(scene) {
    const {ball:b,settings:s,time}=scene;
    if(this.respawnAt!==null) {
      if(time<this.respawnAt) return;
      Object.assign(b,this.launch);
      Object.assign(scene.previous,b);
      this.respawnAt=null;
    }
    applyGravity(b,s);
    if(this.escaped) {
      b.x+=b.vx*STEP;b.y+=b.vy*STEP;
      if(Math.hypot(b.x,b.y)>SPRING_RADIUS+94) scene.finish();
      return;
    }
    let remaining=STEP;
    for(let contact=0;contact<4&&remaining>0;contact++) {
      const impact=this.shardContact(b,remaining);
      if(!impact||impact.time>=wallIntersection(b,SPRING_RADIUS-b.r)) break;
      remaining-=impact.time;
      b.x+=b.vx*impact.time;b.y+=b.vy*impact.time;
      const {x,y}=impact.shard;
      const distance=Math.hypot(x-b.x,y-b.y);
      const nx=(x-b.x)/distance,ny=(y-b.y)/distance;
      reflect(b,nx,ny);
      b.x-=nx*.001;b.y-=ny*.001;
      this.lastDeflection={x:b.x,y:b.y,time,tint:impact.shard.tint,shard:impact.shard};
      scene.note();
    }
    advanceDisk(b,remaining,SPRING_RADIUS,(nx,ny)=>{
      const heading=Math.atan2(ny,nx);
      const clearance=this.gap/2-Math.asin(b.r/SPRING_RADIUS);
      if(Math.abs(angleDelta(heading,SPRING_GATE))<clearance) {
        this.escaped=true;
        scene.note();
        return false;
      }
      motionHit(scene);
      // The remnant settles to one side of the impact. Its position and normal
      // stay fixed so every subsequent launch repeats the same rebounds.
      const offset=12;
      this.contacts.push({x:b.x-ny*offset,y:b.y+nx*offset,heading,time,tint:scene.colorAt()});
      this.respawnAt=time+.17;
      b.vx=0;b.vy=0;
    });
  }

  shardContact(ball,seconds) {
    const {x,y,vx,vy,r}=ball;
    const separation=(r+SHARD_RADIUS)**2,speedSquared=vx*vx+vy*vy;
    let first=null;
    for(const shard of this.contacts) {
      const dx=x-shard.x,dy=y-shard.y;
      const projection=dx*vx+dy*vy;
      if(projection>=0) continue;
      const discriminant=projection**2-speedSquared*(dx*dx+dy*dy-separation);
      if(discriminant<0) continue;
      const time=(-projection-Math.sqrt(discriminant))/speedSquared;
      if(time>=0&&time<=seconds&&(!first||time<first.time)) first={shard,time};
    }
    return first;
  }
}
