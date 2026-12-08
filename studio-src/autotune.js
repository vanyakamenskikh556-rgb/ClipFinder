const AUTO_FIELDS={
  ring:['speed','batch'],escape:['speed'],spring:['speed'],grow:['speed','growth'],
  speed:['speed','cap'],paint:['speed','growth'],strings:['speed','growth'],
  wall:['speed','wallGrowth'],mosaic:['speed'],orbit:['speed'],
};

function autoTrials(settings) {
  const {mode,duration}=settings;
  const trial={...settings,speed:460};
  switch(mode) {
    case 'escape':
      return [460,650,850].map(speed=>({...trial,speed}));
    case 'spring': {
      const base=springLaunchAngle(settings.seed);
      const nearby=Array.from({length:28},(_,index)=>
        base+Math.ceil((index+1)/2)*.048*(index%2===0?1:-1));
      return [{...trial,speed:720},...nearby
        .filter(angle=>angle>.64&&angle<2.1)
        .map(springAngle=>({...trial,speed:720,springAngle}))];
    }
    case 'ring': {
      const passes=clamp(Math.round(duration/2.5),4,30);
      return [...new Set([passes,Math.max(2,Math.round(passes*.6)),1]
        .map(count=>Math.ceil(settings.rings/count)))].map(batch=>({...trial,batch}));
    }
    case 'wall': {
      const growth=clamp(Math.round((.8*Math.sqrt(39/duration))/.05)*.05,.5,1.35);
      return [growth,Math.min(1.6,growth+.25),1.6]
        .map(wallGrowth=>({...trial,speed:700,wallGrowth}));
    }
    case 'grow':
    case 'paint':
      return [1.26,1.32].map(growth=>({...trial,growth}));
    case 'strings':
      return [{...trial,growth:1.24}];
    case 'speed':
      return [{...trial,cap:2.55}];
    default:
      return [trial];
  }
}

function planAutoScene(settings) {
  const {duration}=settings;
  const target=duration-clamp(duration*.026,settings.mode==='mosaic'?.85:.38,1.15);
  let best;
  // Replay the predicted trajectory at a constant calibrated speed. Every
  // collision and its animation retain their order at any export frame rate.
  for(const candidate of autoTrials(settings)) {
    const limit=settings.mode==='ring'?210:settings.mode==='wall'?120:
      settings.mode==='mosaic'||settings.mode==='spring'?180:Math.min(100,Math.max(28,target*2.35));
    const simulation=settings.mode==='escape'
      ? planRingEscape({...candidate,duration:limit},target-1)
      : simulateAutoCandidate(candidate,limit);
    if(simulation.finish===null) continue;
    const pace=simulation.finish/target;
    const speed=candidate.speed*pace;
    const result={...simulation,sceneSettings:{...simulation.sceneSettings,duration,speed,simulationSpeed:candidate.speed},
      pace,finish:target};
    if(speed>=95&&speed<=980) return result;
    if(!best||Math.abs(Math.log(speed/450))<Math.abs(Math.log(best.sceneSettings.speed/450))) best=result;
  }
  return best??{sceneSettings:settings,finish:null};
}

function simulateAutoCandidate(settings,limit) {
  const trial=new Scene(settings);
  while(trial.finishedAt===null&&trial.time<limit) trial.step();
  return {sceneSettings:settings,finish:trial.finishedAt,opened:trial.ring.count,escaped:trial.motion?.passed};
}
