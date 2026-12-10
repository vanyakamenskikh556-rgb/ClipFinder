const get=id=>document.getElementById(id);
const canvas=get('canvas');
const memberConfigs=new Map(MODES.map(mode=>[mode.id,defaultsFor(mode.id)]));
const btns=new Map();
const swatchButtons=new Map();
const follow=[];
const gravitySetting=['gravity','Гравитация',0,1,.05,'×'];
const modeParameters={
  ring:[['rings','Количество колец',1,5000,1,'','number'],['batch','Кольца в секции',1,400,1,''],['gap','Окно выхода',30,100,1,'°']],
  escape:[['escapeRings','Количество колец',3,9,1,''],['escapeGap','Ширина зазора',28,86,1,'°']],
  spring:[['springGap','Ширина выхода',16,55,1,'°']],
  grow:[['growth','Рост за отскок',1.04,1.32,.01,'×']],
  speed:[['cap','Предел разгона',1.45,3.8,.05,'×']],
  paint:[['growth','Рост за отскок',1.04,1.32,.01,'×'],['trailWidth','Ширина ленты',.65,1.28,.01,'×']],
  strings:[['growth','Рост за отскок',1.03,1.25,.01,'×'],['thread','Яркость нитей',.25,1,.05,''],['threadWidth','Толщина нити',1,22,.5,' px']],
  wall:[['bricks','Размер бугорков',34,92,1,' px'],['wallGrowth','Рост бугорка за удар',.2,.8,.05,'×'],['wallShrink','Уменьшение шара за удар',0,8,.5,'%']],
  mosaic:[['tileSize','Размер плитки',28,72,2,' px'],['mosaicBall','Диаметр шарика в плитках',.5,4,.1,'×']],
  orbit:[['ribbon','Длина яркого следа',.7,4,.1,' с']],
};
let settings, player, time=0, frameTime=0, running=true, audio=null, audioOffset=0;
let job, resultUrl, pendingUse, previewFrame=0;
let plan, planTimer, sampleEnd=null, seekFrame=0, seekToken=0, seeking=false, displayed=-1;
const studioParams=new URLSearchParams(location.search);
const embedded=window.parent!==window&&studioParams.get('editor')==='1';
const parentOrigin=new URL(document.URL).origin;
const paletteKey='clipfinder.ball-studio.palette';
const numberFormat=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
const timeFormat=new Intl.NumberFormat('ru-RU',{minimumFractionDigits:1,maximumFractionDigits:1});

function controlButton(text,action) {
  const button=document.createElement('button');
  button.type='button';
  button.textContent=text;
  button.addEventListener('click',action);
  return button;
}

function clearResult() {
  pendingUse=null;
  get('result').replaceChildren();
  if(resultUrl) URL.revokeObjectURL(resultUrl);
  resultUrl=undefined;
}

function resetPreview(clear=true) {
  cancelAnimationFrame(seekFrame);
  seekToken++;
  seeking=false;
  if(clear) {
    clearTimeout(planTimer);
    plan=currentReel();
    showForecast();
  }
  get('seek').max=settings.duration;
  player=new ReelPlayer(canvas,plan);
  time=frameTime=audioOffset=0;
  sampleEnd=null;
  running=true;
  get('play').textContent='Пауза';
  renderAt(0);
  schedulePreview();
}

function currentReel() {
  const following=follow.map(item=>({limit:item.limit,
    settings:{...memberConfigs.get(item.mode),palette:item.palette,seed:item.seed}}));
  const first=get('first-limit');
  const limit=Number.isFinite(first.valueAsNumber)?clamp(first.valueAsNumber,3,120):null;
  if(embedded) for(const entry of following) entry.settings.compactFootage=true;
  return planReel({...settings,compactFootage:embedded},following,get('continue-scenes').checked,limit);
}

function showForecast() {
  const part=plan.parts[0],{finish,opened,escaped}=part;
  showAutoFit(part);
  const count=numberFormat.format;
  let forecast='';
  if(finish!=null) {
    forecast='Первая развязка на '+timeFormat.format(finish)+' с.';
  } else if(escaped!==undefined) {
    forecast='Шарик пройдёт '+escaped+' из '+settings.escapeRings+' колец за первую сцену.';
  } else if(opened!==undefined) {
    forecast='В первой сцене откроется '+count(opened)+' из '+count(settings.rings)+' колец.';
  }
  if(ringMode(settings.mode)&&part.settings.batch>settings.batch) {
    forecast+=' Сейчас '+count(part.settings.batch)+' колец в секции.';
  }
  get('forecast').textContent=forecast;
  const list=get('reel-marks');
  list.replaceChildren();
  if(plan.parts.length>1) for(const [index,entry] of plan.parts.entries()){
    const item=document.createElement('li');
    const label=MODES.find(mode=>mode.id===entry.settings.mode).name;
    const mark=controlButton(timeFormat.format(entry.start)+' с · '+label,()=>{
      running=false;
      sampleEnd=null;
      get('play').textContent='Продолжить';
      void seekTo(entry.start);
    });
    mark.dataset.reelIndex=index;
    mark.title=PALETTES.find(([id])=>id===entry.settings.palette)[1];
    item.append(mark);
    list.append(item);
  }
}

function showAutoFit(part) {
  const {settings:fitted,finish}=part;
  const enabled=settings.autoFit;
  const calculated=enabled&&Number.isFinite(finish);
  get('auto-fit').setAttribute('aria-pressed',String(enabled));
  get('autoFinale').disabled=enabled;
  get('autoFinale').checked=calculated||settings.autoFinale;
  updateGrowthLabel();
  for(const key of AUTO_FIELDS[settings.mode]) {
    const input=get('setting-'+key);
    if(!input) continue;
    const suffix=input.dataset.suffix;
    const value=(calculated?fitted:settings)[key];
    input.disabled=calculated;
    input.min=calculated?Math.min(value,Number(input.dataset.manualMin)):input.dataset.manualMin;
    input.max=calculated?Math.max(value,Number(input.dataset.manualMax)):input.dataset.manualMax;
    input.step=calculated?'any':input.dataset.manualStep;
    input.value=value;
    const label=numberFormat.format(value)+suffix;
    input.setAttribute('aria-valuetext',label);
    input.closest('label').querySelector('output').value=label;
  }
  const note=get('auto-fit-note');
  note.hidden=!enabled;
  note.textContent=calculated?'Скорость рассчитана на '+numberFormat.format(fitted.duration)+' с.':
    'Для текущих настроек развязка не рассчитана.';
  if(calculated&&settings.mode==='spring'&&fitted.springAngle!==undefined) {
    note.textContent+=' Подобран угол запуска.';
  }
}

get('auto-fit').addEventListener('click',()=>{
  if(job) return;
  settings.autoFit=!settings.autoFit;
  resetPreview();
});

function showFollow() {
  const container=get('reel-rows');
  container.replaceChildren();
  follow.forEach((item,index)=>{
    const row=document.createElement('div');
    row.className='reel-row';
    const palette=document.createElement('select');
    for(const [id,title] of PALETTES) palette.add(new Option(title,id));
    palette.value=item.palette;
    palette.setAttribute('aria-label','Палитра сцены '+(index+2));
    palette.addEventListener('change',()=>{item.palette=palette.value;resetPreview();});
    const seconds=document.createElement('input');
    seconds.type='number';seconds.min=3;seconds.max=120;seconds.step=1;seconds.value=item.limit;
    seconds.setAttribute('aria-label','Длительность сцены '+(index+2));
    seconds.addEventListener('input',()=>{
      if(!seconds.validity.valid||!Number.isFinite(seconds.valueAsNumber)) return;
      item.limit=seconds.valueAsNumber;
      settingsChanged();
    });
    seconds.addEventListener('change',()=>{
      item.limit=Number.isFinite(seconds.valueAsNumber)?clamp(seconds.valueAsNumber,3,120):10;
      seconds.value=item.limit;
      resetPreview();
    });
    const label=document.createElement('small');
    label.textContent=(index+2)+'. '+MODES.find(mode=>mode.id===item.mode).name+' · до указанного времени';
    const remove=controlButton('Убрать',()=>{follow.splice(index,1);showFollow();resetPreview();});
    row.append(label,palette,seconds,remove);
    container.append(row);
  });
  get('reel-add').disabled=follow.length>=4;
}

for(const mode of MODES) get('next-mode').add(new Option(mode.name,mode.id));
get('reel-add').addEventListener('click',()=>{
  if(follow.length>=4) return;
  const mode=get('next-mode').value;
  const config=memberConfigs.get(mode);
  const last=follow.at(-1)?.palette??settings.palette;
  follow.push({mode,limit:10,palette:config.palette===last?nextScenePalette(last):config.palette,
    seed:(config.seed+104729*(follow.length+1)-1)%9999999+1});
  showFollow();
  resetPreview();
});
for(const id of ['first-limit','continue-scenes']) get(id).addEventListener('change',()=>resetPreview());
get('first-limit').addEventListener('input',settingsChanged);

function settingsChanged() {
  clearTimeout(planTimer);
  planTimer=setTimeout(()=>resetPreview(),90);
}

function renderAt(position,updateTime=true) {
  player.draw(position);
  if(!updateTime&&Math.floor(position*10)===displayed) return;
  displayed=Math.floor(position*10);
  for(const button of get('reel-marks').querySelectorAll('button')){
    button.setAttribute('aria-current',String(Number(button.dataset.reelIndex)===player.index));
  }
  get('seek').value=position;
  get('time').textContent=timeFormat.format(position)+' / '+settings.duration+' с';
  get('seek').setAttribute('aria-valuetext',timeFormat.format(position)+' с');
}

async function seekTo(position) {
  const current=++seekToken;
  seeking=true;
  frameTime=0;
  if(position<player.time||player.indexAt(position)!==player.index) player.resetAt(position);
  let deadline=performance.now()+9;
  while(player.time+.25<position) {
    player.advance(player.time+.25);
    if(performance.now()<deadline) continue;
    await yieldFrame();
    if(current!==seekToken) return false;
    deadline=performance.now()+9;
  }
  time=position;
  renderAt(time);
  audioOffset=player.events.length;
  seeking=false;
  schedulePreview();
  return true;
}

function applySavedColors(value) {
  if(!Array.isArray(value)||value.length!==5||!value.every(color=>/^#[0-9a-f]{6}$/i.test(color))) return;
  for(const config of memberConfigs.values()) config.colors=[...value];
  if(settings?.palette==='custom') {
    showPalette();
    settingsChanged();
  }
}

function saveColors(colors) {
  applySavedColors(colors);
  if(embedded) window.parent.postMessage({type:'clipfinder:studio-save-palette',colors},parentOrigin);
  else try {localStorage.setItem(paletteKey,JSON.stringify(colors));} catch {}
}

function slider(parent,key,name,min,max,step,suffix,type='range') {
  const row=document.createElement('label');
  row.className='metric';
  const heading=document.createElement('span');
  const label=document.createElement('span');
  label.textContent=name;
  const result=document.createElement('output');
  result.setAttribute('aria-hidden','true');
  result.value=numberFormat.format(settings[key])+suffix;
  heading.append(label,result);
  const input=document.createElement('input');
  input.id='setting-'+key;
  input.dataset.suffix=suffix;
  input.setAttribute('aria-label',name);
  input.type=type;
  if(type==='number') {
    result.hidden=true;
    input.addEventListener('change',()=>{input.value=settings[key];});
  }
  input.dataset.manualMin=min;
  input.dataset.manualMax=max;
  input.dataset.manualStep=step;
  input.min=min;input.max=max;input.step=step;input.value=settings[key];
  input.setAttribute('aria-valuetext',result.value);
  input.addEventListener('input',()=>{
    if(!input.validity.valid||!Number.isFinite(input.valueAsNumber)) return;
    settings[key]=input.valueAsNumber;
    result.value=numberFormat.format(settings[key])+suffix;
    input.setAttribute('aria-valuetext',result.value);
    settingsChanged();
  });
  row.append(heading,input);
  parent.append(row);
}

function showPalette() {
  const palette=PALETTES.find(row=>row[0]===settings.palette);
  get('palette-name').textContent=palette[1];
  get('custom-palette').hidden=palette[0]!=='custom';
  for(const [id,button] of swatchButtons) {
    button.setAttribute('aria-pressed',String(id===settings.palette));
    if(id==='custom') button.style.background=`linear-gradient(100deg,${settings.colors.join(',')})`;
  }
  get('custom-palette').querySelectorAll('input').forEach((input,index)=>{input.value=settings.colors[index];});
}

function selectMode(id) {
  if(job) return;
  const recording=settings&&{duration:settings.duration,fps:settings.fps,exportSound:settings.exportSound};
  settings=memberConfigs.get(id);
  if(recording) Object.assign(settings,recording);
  const mode=MODES.find(item=>item.id===id);
  for(const [key,button] of btns) button.setAttribute('aria-pressed',String(key===id));
  get('scene-title').textContent=mode.name;
  get('scene-description').textContent=mode.text;
  const motion=get('motion');
  motion.replaceChildren();
  slider(motion,'speed','Скорость полёта',95,850,5,' px/s');
  if(supportsGravity(id)) slider(motion,...gravitySetting);
  for(const field of modeParameters[id]) slider(motion,...field);
  if(id==='orbit') {
    const field=document.createElement('label');
    field.className='metric';
    field.append('Итоговая форма');
    const select=document.createElement('select');
    select.add(new Option('Сюрприз','surprise'));
    for(const [shape,title] of ORBIT_SHAPES) select.add(new Option(title,shape));
    select.value=settings.orbitShape;
    select.addEventListener('change',()=>{settings.orbitShape=select.value;resetPreview();});
    field.append(select);
    motion.append(field);
  }
  get('color-settings').replaceChildren();
  slider(get('color-settings'),'saturation','Насыщенность',.50,1.35,.05,'×');
  for(const key of ['colorMode','background','duration','fps','seed']) get(key).value=settings[key];
  for(const key of ['hud','trail','sound','autoFinale','exportSound']) get(key).checked=settings[key];
  get('trail').closest('label').hidden=!supportsTrail(id);
  get('finale-setting').hidden=!supportsTrail(id);
  updateGrowthLabel();
  showPalette();
  resetPreview();
}

function updateGrowthLabel() {
  const input=get('setting-growth');
  if(settings.mode!=='grow'||!input) return;
  const name=settings.autoFinale&&!settings.autoFit?'Темп роста':'Рост за отскок';
  input.setAttribute('aria-label',name);
  input.closest('label').querySelector('span span').textContent=name;
}

let group;
for(const mode of MODES) {
  if(mode.group!==group) {
    group=mode.group;
    const heading=document.createElement('h3');
    heading.textContent=group;
    get('modes').append(heading);
  }
  const button=controlButton(mode.name,()=>selectMode(mode.id));
  const poster=document.createElement('canvas');
  poster.className='mode-thumb';
  poster.width=90;poster.height=160;
  poster.setAttribute('aria-hidden','true');
  button.prepend(poster);
  btns.set(mode.id,button);
  get('modes').append(button);
}
for(const [id,title,...colors] of PALETTES) {
  const button=controlButton('',()=>{
    settings.palette=id;
    showPalette();
    settingsChanged();
  });
  button.title=title;
  button.className='swatch';
  button.setAttribute('aria-label',title);
  if(colors.length) button.style.background=`linear-gradient(100deg,${colors.join(',')})`;
  swatchButtons.set(id,button);
  get('swatches').append(button);
}
for(let i=0;i<5;i++) {
  const input=document.createElement('input');
  input.type='color';
  input.setAttribute('aria-label','Цвет '+(i+1));
  input.addEventListener('input',()=>{
    settings.colors[i]=input.value;
    saveColors(settings.colors);
  });
  get('custom-palette').append(input);
}

function syncNumber(input,key) {
  const fallback=defaultsFor(settings.mode)[key];
  settings[key]=clamp(Math.round(input.valueAsNumber||fallback),Number(input.min),Number(input.max));
  input.value=settings[key];
}
for(const key of ['colorMode','background','fps','duration','seed','hud','trail','sound','autoFinale','exportSound']) {
  const input=get(key);
  if(key==='duration') input.addEventListener('input',()=>{
    if(!input.validity.valid||!Number.isInteger(input.valueAsNumber)) return;
    settings.duration=input.valueAsNumber;
    settingsChanged();
  });
  input.addEventListener('change',()=>{
    if(input.type==='number') syncNumber(input,key);
    else if(input.type==='checkbox') settings[key]=input.checked;
    else settings[key]=key==='fps'?Number(input.value):input.value;
    if((key==='sound'||key==='exportSound')&&input.checked) {
      try {
        const Audio=window.AudioContext||window.webkitAudioContext;
        audio ||= new Audio();
        void audio.resume().catch(()=>{});
      } catch{}
    }
    if(key==='autoFinale') updateGrowthLabel();
    if(key!=='exportSound'&&key!=='sound') resetPreview();
  });
}

function playNote(pitch) {
  if(!audio||audio.state!=='running') return;
  scheduleNote(audio,audio.destination,pitch,audio.currentTime);
}

function schedulePreview() {
  if(!previewFrame&&!job&&running&&!seeking&&!document.hidden) previewFrame=requestAnimationFrame(preview);
}

function preview(now) {
  previewFrame=0;
  if(job||!running||seeking||document.hidden) {frameTime=0;return;}
  if(frameTime&&now-frameTime<14) {schedulePreview();return;}
  if(frameTime) time=Math.min(sampleEnd??settings.duration,time+(now-frameTime)/1000);
  frameTime=now;
  renderAt(time,time>=(sampleEnd??settings.duration));
  while(audioOffset<player.events.length) {
    const next=player.events[audioOffset++];
    if(settings.sound&&time-next.time<.12) playNote(next.pitch);
  }
  if(time>=(sampleEnd??settings.duration)) {
    running=false;
    sampleEnd=null;
    get('play').textContent=time>=settings.duration?'Повторить':'Продолжить';
  }
  schedulePreview();
}

document.addEventListener('visibilitychange',()=>{
  frameTime=0;
  schedulePreview();
});

get('restart').addEventListener('click',()=>resetPreview(false));
get('play').addEventListener('click',()=>{
  if(time>=settings.duration) {resetPreview(false);return;}
  running=!running;
  frameTime=0;
  get('play').textContent=running?'Пауза':'Продолжить';
  schedulePreview();
});
get('seek').addEventListener('input',()=>{
  running=false;
  sampleEnd=null;
  get('play').textContent='Продолжить';
  seekToken++;
  cancelAnimationFrame(seekFrame);
  const position=get('seek').valueAsNumber;
  seekFrame=requestAnimationFrame(()=>void seekTo(position));
});
get('sample').addEventListener('click',async()=>{
  const start=Math.min(time,settings.duration-3);
  if(!await seekTo(start)) return;
  sampleEnd=start+3;
  running=true;
  get('play').textContent='Пауза';
  schedulePreview();
});
get('new-seed').addEventListener('click',()=>{
  settings.seed=(settings.seed+1+Math.floor(Math.random()*9999998)-1)%9999999+1;
  get('seed').value=settings.seed;
  resetPreview();
});
function showCrop() {
  const split=get('split-preview').checked;
  get('viewport').classList.toggle('split',split);
  get('crop-setting').hidden=!split;
  canvas.style.objectPosition='50% '+get('crop-y').value+'%';
}
function resizePreview() {
  if(!player) return;
  const pixels=get('viewport').clientWidth*Math.min(devicePixelRatio||1,2);
  const width=clamp(Math.round(pixels/18)*18,360,720);
  if(canvas.width===width) return;
  canvas.width=width;canvas.height=width*16/9;
  player.resize();
  if(!seeking) renderAt(time);
}
new ResizeObserver(resizePreview).observe(get('viewport'));
get('split-preview').addEventListener('change',showCrop);
get('crop-y').addEventListener('input',showCrop);

function lock(value) {
  for(const id of ['settings','restart','play','sample','seek','export']) get(id).disabled=value;
  for(const button of btns.values()) button.disabled=value;
  for(const button of get('reel-marks').querySelectorAll('button')) button.disabled=value;
  get('cancel').hidden=!value;
}

function showResult(blob,exact) {
  const webm=blob.type.includes('webm');
  const filename='Ball Escape - '+(plan.parts.length>1?'sequence':settings.mode)+'-'+settings.duration+'s.'+(webm?'webm':'mp4');
  resultUrl=URL.createObjectURL(blob);
  const link=document.createElement('a');
  link.href=resultUrl;
  link.download=filename;
  link.textContent=webm?'Скачать WebM':'Скачать MP4';
  get('result').append(link);
  if(embedded) {
    pendingUse=controlButton('Добавить футаж в клип',()=>{
      pendingUse.disabled=true;
      get('status').textContent='Передаём футаж в ClipFinder…';
      window.parent.postMessage({type:'clipfinder:footage',blob,name:filename,cropY:get('crop-y').valueAsNumber},parentOrigin);
    });
    get('result').append(pendingUse);
  }
  const size=Math.round(blob.size/1024**2*10)/10;
  get('status').textContent=(exact?'Готово · '+settings.duration+' с · ':'Запись готова · ')+size+' МБ';
}

window.addEventListener('message',event=>{
  if(!embedded||event.source!==window.parent||event.origin!==parentOrigin) return;
  if(event.data?.type==='clipfinder:studio-palette') {
    applySavedColors(event.data.colors);
    return;
  }
  if(!pendingUse||event.data?.type!=='clipfinder:footage-status') return;
  pendingUse.disabled=event.data.busy===true;
  get('status').textContent=event.data.message;
});

get('export').addEventListener('click',async()=>{
  if(job) return;
  cancelAnimationFrame(seekFrame);
  seekToken++;
  seeking=false;
  syncNumber(get('duration'),'duration');
  syncNumber(get('seed'),'seed');
  settings.fps=Number(get('fps').value);
  clearTimeout(planTimer);
  plan=currentReel();
  showForecast();
  const renderSettings={...settings,reel:plan};
  const request=new AbortController();
  job=request;
  clearResult();
  lock(true);
  get('progress').hidden=false;
  get('progress').value=0;
  get('status').textContent='Подбираем видеокодировщик…';
  let exact=false;
  const exportCanvas=document.createElement('canvas');
  exportCanvas.width=WIDTH;
  exportCanvas.height=HEIGHT;
  try {
    const config=await exactConfig(renderSettings);
    request.signal.throwIfAborted();
    let blob;
    const update=fraction=>{get('progress').value=fraction;};
    if(config) {
      get('status').textContent='Рисуем кадры и собираем MP4…';
      try {
        blob=await encodeExact(renderSettings,exportCanvas,update,request.signal,config);
        exact=true;
      } catch(error) {
        request.signal.throwIfAborted();
        console.info('Точный MP4 недоступен в этом браузере',error.message);
      }
    }
    if(!blob) {
      get('progress').value=0;
      get('status').textContent='Записываем в реальном времени. Оставь вкладку открытой.';
      blob=await recordFallback(renderSettings,exportCanvas,update,request.signal,audio);
    }
    get('progress').value=1;
    showResult(blob,exact);
  } catch(error) {
    get('status').textContent=request.signal.aborted?'Экспорт отменён.':error.message;
    get('progress').hidden=true;
  } finally {
    job=null;
    lock(false);
    resetPreview(false);
    running=false;
    get('play').textContent='Воспроизвести';
  }
});

get('cancel').addEventListener('click',()=>job?.abort());

if(embedded) {
  for(const link of document.querySelectorAll('.studio-nav')) link.hidden=true;
  const duration=get('duration'),requested=Number(studioParams.get('seconds'));
  duration.min=3;
  const seconds=Number.isInteger(requested)&&requested>=3&&requested<=120?requested:30;
  for(const config of memberConfigs.values()) Object.assign(config,{duration:seconds,autoFit:true});
  get('viewport').classList.add('compact-footage');
  get('split-preview').checked=true;
  showCrop();
  window.parent.postMessage({type:'clipfinder:studio-ready'},parentOrigin);
} else try {applySavedColors(JSON.parse(localStorage.getItem(paletteKey)));} catch {}
selectMode(embedded?'ring':'paint');
resizePreview();
schedulePreview();

function renderPoster(index=0) {
  const mode=MODES[index];
  if(!mode) return;
  if(job) {setTimeout(()=>renderPoster(index),200);return;}
  const previewSettings={...defaultsFor(mode.id),duration:15,hud:false};
  const previewScene=new Scene(previewSettings);
  const thumbnail=new Renderer(btns.get(mode.id).querySelector('canvas'),previewSettings);
  const position=mode.id==='grow'?12:mode.id==='paint'?10:8;
  thumbnail.draw(previewScene,position,previewScene.advance(position));
  setTimeout(()=>renderPoster(index+1),90);
}
setTimeout(renderPoster,200);
