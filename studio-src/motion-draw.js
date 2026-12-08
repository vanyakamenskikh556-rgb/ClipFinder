function hexagon(ctx,x,y,r) {
  for(let side=0;side<6;side++) {
    const angle=Math.PI*(side/3+1/6);
    const px=x+r*Math.cos(angle),py=y+r*Math.sin(angle);
    if(side===0) ctx.moveTo(px,py);
    else ctx.lineTo(px,py);
  }
  ctx.closePath();
}

function drawMosaic(renderer,scene,time,x,y,r,tint) {
  const {ctx}=renderer,{motion:m}=scene;
  const radius=m.cell*.51;
  if(!renderer.motionLayer) {
    renderer.motionLayer=layerCanvas(renderer.scale);
    const layer=renderer.motionLayer.getContext('2d');
    layer.setTransform(renderer.scale,0,0,renderer.scale,480*renderer.scale,480*renderer.scale);
    layer.beginPath();
    for(const tile of m.tiles) hexagon(layer,tile.x,tile.y,radius);
    layer.fillStyle=renderer.color(tint,.07);layer.fill();
    layer.strokeStyle=renderer.color(tint,.3);layer.lineWidth=1.6;layer.stroke();
    renderer.motionCount=0;
  }
  const layer=renderer.motionLayer.getContext('2d');
  while(renderer.motionCount<m.lit.length) {
    const tile=m.lit[renderer.motionCount++];
    layer.beginPath();hexagon(layer,tile.x,tile.y,radius);
    layer.fillStyle=renderer.color(tile.tint,.88);layer.fill();
    layer.strokeStyle=renderer.color(tile.tint+.13,.9);layer.lineWidth=1.7;layer.stroke();
    layer.beginPath();hexagon(layer,tile.x,tile.y,radius*.74);
    layer.strokeStyle=renderer.color(tile.tint+.35,.62);layer.lineWidth=1.15;layer.stroke();
  }
  const reveal=(time-(scene.finishedAt??Infinity))*scene.settings.speed/renderer.settings.speed/.8;
  if(reveal>=0&&reveal<1) {
    const front=mix(-500,500,reveal);
    for(const tile of m.lit) {
      const shine=1-Math.abs(tile.x+.25*tile.y-front)/75;
      if(shine<=0) continue;
      ctx.beginPath();hexagon(ctx,tile.x,tile.y,radius*.76);
      ctx.fillStyle=renderer.color(tile.tint+.42,shine*.77);ctx.fill();
    }
  }
  ctx.drawImage(renderer.motionLayer,-480,-480,960,960);
  for(let i=m.lit.length-1;i>=0;i--) {
    const tile=m.lit[i],fade=1-ease((time-tile.time)/.75);
    if(fade<=0) break;
    ctx.beginPath();hexagon(ctx,tile.x,tile.y,radius*fade);
    ctx.fillStyle=renderer.color(tile.tint,fade*.9);ctx.fill();
    ctx.strokeStyle=renderer.color(tile.tint+.35,fade);ctx.lineWidth=3.5;ctx.stroke();
  }
  renderer.ball(x,y,r,tint);
  return Math.round(100*m.lit.length/m.tiles.length)+'%';
}

function drawOrbit(renderer,scene,time,x,y,r,tint) {
  const {ctx}=renderer,{motion:m}=scene;
  const length=scene.settings.ribbon;
  const reveal=ease((time-m.revealStart)/.8);
  for(let i=m.traces.length-1;i>0;i--) {
    const a=m.traces[i-1],b=m.traces[i],fade=(1-ease((time-b.time)/length))*(1-reveal);
    if(fade<=0) break;
    line(ctx,a.x,a.y,b.x,b.y,renderer.color(b.tint,fade*.56),1.2+fade*5);
  }
  if(m.progress>0) {
    const limit=Math.floor((m.path.length-1)*m.progress);
    const end=scene.finishedAt===null?0:ease((time-scene.finishedAt)/.68);
    ctx.save();
    ctx.shadowBlur=14+end*22;
    ctx.shadowColor=renderer.color(tint,.48);
    ctx.beginPath();
    ctx.moveTo(m.path[0].x,m.path[0].y);
    for(let i=1;i<=limit;i++) {
      ctx.lineTo(m.path[i].x,m.path[i].y);
    }
    const colorSpan=scene.settings.colorMode==='still'?0:2.5;
    const gradient=ctx.createLinearGradient(-340,-285,340,285);
    gradient.addColorStop(0,renderer.color(tint,.88));
    gradient.addColorStop(.52,renderer.color(tint+colorSpan*.52,.96));
    gradient.addColorStop(1,renderer.color(tint+colorSpan,1));
    ctx.strokeStyle=gradient;
    ctx.lineWidth=10+end*11;
    ctx.globalAlpha=.30;
    ctx.stroke();
    ctx.globalAlpha=1;
    ctx.lineWidth=3.8+3*end;
    ctx.stroke();
    ctx.restore();
    if(end>0&&end<1) {
      circle(ctx,0,0,95+end*315,null,renderer.color(tint,(1-end)*.35),2.2);
      const highlight=Math.floor(end*(m.path.length-1));
      const point=m.path[highlight];
      circle(ctx,point.x,point.y,3+6*(1-end),renderer.color(tint+.5,1-end*.8));
    }
  }
  if(scene.finishedAt===null) renderer.ball(x,y,r,tint);
  return scene.finishedAt===null?'':ORBIT_SHAPES.find(([id])=>id===m.shape)[1];
}

function drawBrickTrap(renderer,scene,time,x,y,r,tint) {
  const {ctx}=renderer,{motion:m}=scene;
  ctx.save();
  ctx.beginPath();ctx.arc(0,0,RADIUS,0,TAU);ctx.clip();
  if(m.coverage>0) {
    const wallTint=scene.settings.colorMode==='still'?0:tint+.18;
    ctx.beginPath();
    ctx.arc(0,0,RADIUS,0,TAU);
    ctx.moveTo(m.wall[0].x,m.wall[0].y);
    for(const slice of m.wall) ctx.lineTo(slice.x,slice.y);
    ctx.closePath();
    ctx.fillStyle=renderer.color(wallTint,.24);
    ctx.fill('evenodd');

    ctx.beginPath();
    for(let i=0;i<BRICK_SLICES;i++) {
      const slice=m.wall[i],ray=BRICK_RAYS[i];
      if(slice.depth<1) continue;
      ctx.moveTo(ray.x*RADIUS,ray.y*RADIUS);
      ctx.lineTo(slice.x,slice.y);
    }
    ctx.strokeStyle=renderer.color(wallTint,.88);
    ctx.lineWidth=1.65;
    ctx.stroke();
  }
  if(m.hit) {
    const hit=m.hit,age=Math.max(0,time-hit.time),flash=1-ease(age/.25);
    if(flash>0) {
      const direction=Math.atan2(-hit.ny,-hit.nx);
      arc(ctx,9+age*102,direction-1.05,direction+1.05,renderer.color(hit.tint+.25,flash*.9),
        1.5+3*flash,hit.x,hit.y);
      circle(ctx,hit.x,hit.y,3.8*flash,'#ffeeda');
    }
  }
  if(m.sealedAt===undefined||time<m.sealedAt+.19) {
    const squash=m.sealedAt===undefined?1:1-ease((time-m.sealedAt)/.19);
    ctx.globalAlpha=squash;
    circle(ctx,x,y,r*squash+2,null,'#14202a',3.2);
    renderer.ball(x,y,Math.max(.1,r*squash),tint);
    ctx.globalAlpha=1;
  }
  ctx.restore();
  const seal=scene.finishedAt===null?0:1-ease((time-scene.finishedAt)/.48);
  circle(ctx,0,0,RADIUS,null,renderer.color(tint,.86+.13*seal),3.4+3.6*seal);
  return Math.floor(100*m.coverage+1e-8)+'%';
}

function drawRingEscape(renderer,scene,time,x,y,r,tint) {
  const {ctx}=renderer,{motion:m}=scene;
  const rings=m.rings;
  for(let i=m.passed;i<rings.length;i++) {
    const {radius,angle}=rings[i],ahead=i-m.passed;
    const hue=scene.settings.colorMode==='still'?0:tint+i*.38;
    arc(ctx,radius,angle+m.width*.5,angle+TAU-m.width*.5,
      renderer.color(hue,ahead===0?1:Math.max(.48,.86-ahead*.055)),ahead===0?6.7:4);
    for(const boundary of [-1,1]) {
      const end=angle+boundary*m.width*.5;
      circle(ctx,radius*Math.cos(end),radius*Math.sin(end),ahead===0?5.1:2.7,renderer.color(hue,.92));
      if(ahead===0) {
        const from=end+boundary*.16,to=end+boundary*.025;
        arc(ctx,radius,Math.min(from,to),Math.max(from,to),renderer.color(hue,.48),9);
      }
    }
  }
  for(let i=m.breaks.length-1;i>=0;i--) {
    const piece=m.breaks[i],age=(time-piece.time)*scene.settings.speed/renderer.settings.speed;
    if(age>=1.15) break;
    drawFallingRing(renderer,piece,m.width,age);
  }
  renderer.drawTrail(scene,time,r);
  renderer.ball(x,y,r,tint);
  if(scene.finishedAt!==null) return 'Свободен';
  const remaining=rings.length-m.passed;
  return remaining===0?'Выход':remaining+' / '+rings.length;
}

function drawFallingRing(renderer,piece,gap,age) {
  const {ctx}=renderer,{radius,angle,direction,tint}=piece;
  const start=angle+gap*.5,end=angle+TAU-gap*.5;
  const count=Math.ceil(radius*(end-start)/12);
  const fade=1-ease((age-.28)/.84);
  const phase=renderer.settings.colorMode==='still'?0:tint;
  const flash=1-ease(age/.16);
  if(flash>0) {
    arc(ctx,radius+age*95,start,end,renderer.color(phase+.24,flash*.72),1.7+flash*6);
    circle(ctx,radius*Math.cos(piece.heading),radius*Math.sin(piece.heading),12+age*120,
      null,renderer.color(phase+.37,flash*.86),1.8);
  }
  ctx.beginPath();
  for(let i=0;i<count;i++) {
    const f=i/Math.max(1,count-1);
    const lag=.13*(direction>0?f:1-f);
    const t=Math.max(0,age-lag);
    const a=mix(start,end,f)+direction*t*.56;
    const spread=radius+t*(32+9*Math.sin(i*1.7));
    const x=Math.cos(a)*spread+t*14*Math.sin(i*.68);
    const y=Math.sin(a)*spread+410*t*t;
    const dot=(3.6+radius*.004)*(1-.32*ease(t));
    ctx.moveTo(x+dot,y);
    ctx.arc(x,y,dot,0,TAU);
  }
  ctx.shadowColor=renderer.color(phase+.25,fade);
  ctx.shadowBlur=9*fade;
  ctx.fillStyle=renderer.color(phase+.18,fade);
  ctx.fill();
  ctx.shadowBlur=0;
}

function springPath(ctx,radius,start,end,time,hit) {
  ctx.beginPath();
  for(let i=0;i<=720;i++) {
    const angle=mix(start,end,i/720);
    const pulse=hit ? (1-ease((time-hit.time)/.52))*Math.exp(-5*Math.abs(angleDelta(angle,hit.heading))) : 0;
    const depth=radius+(12+15*pulse)*Math.sin(angle*116+pulse*5);
    const x=Math.cos(angle)*depth,y=Math.sin(angle)*depth;
    if(i===0) ctx.moveTo(x,y);
    else ctx.lineTo(x,y);
  }
}

function drawSpring(renderer,scene,time,x,y,r,tint) {
  const {ctx}=renderer,{motion:m}=scene;
  const start=SPRING_GATE+m.gap/2,end=SPRING_GATE+TAU-m.gap/2;
  const newest=m.contacts.at(-1);
  arc(ctx,SPRING_RADIUS,start,end,'#486ca0',3.3);
  ctx.shadowColor='#2f5196';ctx.shadowBlur=11;
  springPath(ctx,SPRING_RADIUS-8,start,end,time,newest);
  ctx.strokeStyle='#6c90ca';ctx.lineWidth=2.6;ctx.stroke();
  ctx.shadowBlur=0;
  for(const stamp of m.contacts) {
    const pulse=1-ease((time-stamp.time)/.51);
    circle(ctx,stamp.x,stamp.y,SHARD_RADIUS,null,renderer.color(stamp.tint,.5+pulse*.4),2);
    for(let i=0;i<7;i++) {
      const direction=stamp.heading+i*2.39996;
      const radius=SHARD_RADIUS*(.3+(i%3)*.25);
      circle(ctx,stamp.x+radius*Math.cos(direction),stamp.y+radius*Math.sin(direction),
        1.8+i%3,renderer.color(stamp.tint,.8));
      if(pulse>0) {
        const distance=19+35*(1-pulse);
        circle(ctx,stamp.x+distance*Math.cos(direction),stamp.y+distance*Math.sin(direction),
          2.4,renderer.color(stamp.tint,pulse*.8));
      }
    }
  }
  if(m.lastDeflection) {
    const hit=m.lastDeflection,pulse=1-ease((time-hit.time)/.3);
    if(pulse>0) circle(ctx,hit.x,hit.y,12+29*(1-pulse),null,renderer.color(hit.tint,pulse),2.7);
  }
  circle(ctx,m.launch.x,m.launch.y,5,null,'#98afcc70',1.3);
  if(m.respawnAt===null) renderer.ball(x,y,r,tint);
  return String(scene.hits);
}

const MOTION_DRAW={mosaic:drawMosaic,orbit:drawOrbit,wall:drawBrickTrap,escape:drawRingEscape,spring:drawSpring};
