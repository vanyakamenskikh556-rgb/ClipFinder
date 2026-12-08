function planReel(primary,following,continueAfterFinale,firstLimit) {
  const {duration,fps}=primary;
  const queue=[{settings:primary,limit:firstLimit},...following];
  const parts=[];
  let start=0;
  while(start<duration&&parts.length<40) {
    const remaining=duration-start;
    const queued=queue.shift();
    const previous=parts.at(-1)?.settings;
    const source=queued?.settings??previous;
    const reserve=queue.length*3;
    const defaultLimit=queue.length?Math.max(3,Math.floor(remaining/(queue.length+1))):remaining;
    const requested=queued?.limit||(queued?defaultLimit:remaining);
    let budget=Math.min(Math.max(3,requested),remaining-reserve);
    const canContinue=continueAfterFinale||queue.length>0;
    if(source.mode==='paint'&&!source.autoFit&&continueAfterFinale&&!queue.length&&remaining>=7) {
      const natural=clamp(15*(460/source.speed)**.44*(1.13/source.growth)**1.5,6.2,21);
      budget=Math.min(budget,natural,remaining-3);
    }
    const varied=queued?source:{...source,
      palette:nextScenePalette(source.palette),seed:(source.seed+104728)%9999999+1};
    const plan=planScene({...varied,fps,duration:Math.min(remaining,Math.max(1,budget))});
    const pause=source.mode==='grow'?1.1:source.mode==='mosaic'?1:source.mode==='paint'||source.mode==='orbit'?.84:.52;
    const afterFinale=plan.finish==null?budget:Math.min(budget,plan.finish+pause);
    const wanted=canContinue?Math.max(2,afterFinale):remaining;
    let end=Math.min(duration-reserve,Math.ceil((start+wanted)*fps-1e-8)/fps);
    if(!queue.length&&source.autoFit&&!queued?.limit) end=duration;
    if(!queue.length&&duration-end<2) end=duration;
    parts.push({start,end,settings:plan.sceneSettings,pace:plan.pace??1,finish:plan.finish,opened:plan.opened,escaped:plan.escaped});
    start=end;
  }
  if(parts.at(-1).end<duration) parts.at(-1).end=duration;
  return {parts,duration,fps};
}

function nextScenePalette(current) {
  const cycle=['glasswork','reef','violet','tide','oxide','northern','ceramic','prism','laser','lagoon','opal','desert'];
  return cycle[(cycle.indexOf(current)+1)%cycle.length];
}

class ReelPlayer {
  constructor(canvas,plan) {
    this.canvas=canvas;
    this.plan=plan;
    this.resetAt(0);
  }

  indexAt(time) {
    const index=this.plan.parts.findIndex(part=>time<part.end-1e-8);
    return index<0?this.plan.parts.length-1:index;
  }

  activate(index) {
    this.index=index;
    this.part=this.plan.parts[index];
    const settings=this.part.settings;
    this.scene=new Scene({...settings,speed:settings.simulationSpeed??settings.speed});
    this.renderer=new Renderer(this.canvas,this.part.settings);
    this.noteOffset=0;
    this.time=this.part.start;
  }

  resetAt(time) {
    this.events=[];
    this.activate(this.indexAt(time));
  }

  collectNotes() {
    while(this.noteOffset<this.scene.events.length) {
      const next=this.scene.events[this.noteOffset++];
      this.events.push({time:this.part.start+next.time/this.part.pace,pitch:next.pitch});
    }
  }

  advance(time) {
    while(this.index<this.indexAt(time)) {
      this.scene.advance((this.part.end-this.part.start)*this.part.pace);
      this.collectNotes();
      this.activate(this.index+1);
    }
    this.time=time;
    const tween=this.scene.advance((time-this.part.start)*this.part.pace);
    this.collectNotes();
    return tween;
  }

  draw(time) {
    const tween=this.advance(time);
    this.renderer.draw(this.scene,(time-this.part.start)*this.part.pace,tween);
  }

  resize() {
    this.renderer=new Renderer(this.canvas,this.part.settings);
  }
}
