const timelineEffects = {
  snow: {label:'Снег', period:6, density:12, drift:72, color:'#fff', shape:[[-6,0],[-4,-4],[0,-6],[4,-4],[6,0],[4,4],[0,6],[-4,4]]},
  rain: {label:'Дождь', period:1.45, density:28, drift:-55, color:'#b8e2fb', shape:[[0,0],[3,0],[-3,23],[-6,23]]},
  sparks: {label:'Искры', period:3, density:10, drift:100, color:'#ffcf64', shape:[[-4,0],[0,-5],[4,0],[0,5]]},
  confetti: {label:'Конфетти', period:4.2, density:20, drift:185, colors:['#ff697d','#ffdc66','#7cf2c3','#77baff','#cd8dff'], shape:[[-4,-9],[6,-6],[3,9],[-7,6]]},
  dust: {label:'Светящаяся пыль', period:13, density:18, drift:160, color:'#fde1a0', shape:[[-3,0],[-2,-2],[0,-3],[2,-2],[3,0],[2,2],[0,3],[-2,2]]},
  neon: {label:'Неоновые полосы', period:2.4, density:15, drift:-225, colors:['#52ebff','#b580ff','#ff7bde'], shape:[[0,0],[4,1],[-13,36],[-17,34]]},
  bubbles: {label:'Пузырьки', period:7, density:12, drift:84, color:'#a8edff', rises:true, shape:[[-11,-5],[-5,-11],[5,-11],[11,-5],[11,5],[5,11],[-5,11],[-11,5]], hollow:true}
};

const clipTimelineMarkup = `
  <fieldset class="clip-timeline">
    <legend>Таймлайн</legend>
    <div class="timeline-row"><span>Видео</span><div class="timeline-lane" data-lane="trim" aria-label="Границы клипа"></div></div>
    <div class="timeline-row"><span>Эффекты</span><div class="timeline-lane" data-lane="effects"></div></div>
    <div class="timeline-row"><span>Баннеры</span><div class="timeline-lane" data-lane="banners"></div></div>
    <div class="timeline-fields">
      <label>Начало, с<input data-tl="start" type="number" min="0" step="0.05"></label>
      <label>Конец, с<input data-tl="end" type="number" min="0.5" step="0.05"></label>
      <button type="button" data-tl="reset">Сбросить подрезку</button>
    </div>
    <p class="hint" data-tl="length" aria-live="polite"></p>
    <div class="actions">
      <select data-tl="kind" aria-label="Эффект">${Object.entries(timelineEffects).map(([kind, {label}]) =>
        '<option value="' + kind + '">' + label + '</option>').join('')}</select>
      <button type="button" data-tl="addEffect">Добавить эффект</button>
      <button type="button" data-tl="addBanner">Добавить баннер</button>
    </div>
    <div data-tl="details"></div>
    <p class="hint" data-tl="status" role="status"></p>
    <div class="timeline-presets">
      <div class="timeline-fields">
        <label>Наборы эффектов<input data-tl="presetName" maxlength="40" placeholder="Название набора"></label>
        <button type="button" data-tl="savePreset">Сохранить набор</button>
      </div>
      <div data-tl="presets" class="timeline-preset-list"></div>
      <p class="hint" data-tl="presetStatus" role="status"></p>
    </div>
  </fieldset>`;


function setupClipTimeline(root, player, effectsCanvas, bannerCanvas, onChange, onSeek, playButton) {
  const ui = Object.fromEntries([...root.querySelectorAll('[data-tl]')].map(e => [e.dataset.tl,e]));
  const lanes = Object.fromEntries([...root.querySelectorAll('[data-lane]')].map(e => [e.dataset.lane,e]));
  const effectsCtx = effectsCanvas.getContext('2d');
  const bannerCtx = bannerCanvas.getContext('2d');
  for (const ctx of [effectsCtx, bannerCtx]) {
    ctx.scale(ctx.canvas.width / 1080, ctx.canvas.height / 1920);
  }
  let draft, selected, drag, hold, seen;
  let previousTime = 0;
  let logoRequest = 0;
  const seconds = value => Math.round(value * 100) / 100;
  const presetKey = 'clipfinder-effect-presets-v1:';
  let presets = [];
  try {
    presets = Object.keys(localStorage).filter(key => key.startsWith(presetKey)).slice(0, 20).flatMap(key => {
      const layers = JSON.parse(localStorage.getItem(key));
      const valid = Array.isArray(layers) && layers.length > 0 && layers.length <= 6 &&
        layers.every(item => item && Object.hasOwn(timelineEffects, item.kind) &&
          ['all', 'game'].includes(item.scope) && Number.isFinite(item.intensity) &&
          item.intensity >= 10 && item.intensity <= 100 && Number.isFinite(item.start) &&
          Number.isFinite(item.end) && item.start >= 0 && item.start < item.end && item.end <= 1);
      return valid ? [{name:key.slice(presetKey.length), layers}] : [];
    });
  } catch {
    // Editing remains available with browser storage disabled.
  }

  function renderPresets() {
    ui.presets.replaceChildren(...presets.map(({name, layers}) => {
      const row = document.createElement('div');
      row.className = 'timeline-preset';
      const apply = document.createElement('button');
      apply.type = 'button';
      apply.textContent = name;
      apply.setAttribute('aria-label', 'Применить набор «' + name + '»');
      apply.addEventListener('click', () => {
        player.pause();
        const [left, right] = draft.timeline.trim;
        const length = right - left;
        draft.timeline.effects = layers.map(layer => {
          const start = seconds(Math.min(right - .25, left + layer.start * length));
          return {...layer, start, end:seconds(Math.min(right, Math.max(start + .25, left + layer.end * length)))};
        });
        selected = draft.timeline.effects[0];
        seek(selected.start);
        details();
        update();
        ui.presetStatus.textContent = 'Применён набор «' + name + '».';
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Удалить';
      remove.setAttribute('aria-label', 'Удалить набор «' + name + '»');
      remove.addEventListener('click', () => {
        try {
          localStorage.removeItem(presetKey + name);
          presets = presets.filter(preset => preset.name !== name);
          renderPresets();
          ui.presetStatus.textContent = 'Набор «' + name + '» удалён.';
        } catch {
          ui.presetStatus.textContent = 'Браузер заблокировал удаление набора.';
        }
      });
      row.append(apply, remove);
      return row;
    }));
  }

  ui.savePreset.addEventListener('click', () => {
    const name = ui.presetName.value.trim();
    if (!name) {
      ui.presetName.focus();
      ui.presetStatus.textContent = 'Введи название набора.';
      return;
    }
    const [left, right] = draft.timeline.trim;
    const length = right - left;
    const layers = draft.timeline.effects.filter(item => item.end > left && item.start < right).map(item => ({
      ...item, start:clamp((item.start - left) / length, 0, 1), end:clamp((item.end - left) / length, 0, 1)
    }));
    if (!layers.length) {
      ui.presetStatus.textContent = 'Добавь эффект внутри границ клипа.';
      return;
    }
    const existing = presets.findIndex(preset => preset.name === name);
    if (existing < 0 && presets.length >= 20) {
      ui.presetStatus.textContent = 'Можно сохранить до 20 наборов. Удали один из них.';
      return;
    }
    try {
      localStorage.setItem(presetKey + name, JSON.stringify(layers));
      if (existing < 0) presets.push({name, layers});
      else presets[existing] = {name, layers};
      renderPresets();
      ui.presetName.value = '';
      ui.presetStatus.textContent = (existing < 0 ? 'Сохранён' : 'Обновлён') + ' набор «' + name + '».';
    } catch {
      ui.presetStatus.textContent = 'Браузер заблокировал сохранение набора.';
    }
  });

  function activeBanners() {
    return draft.timeline.banners.filter(item => item.at >= draft.timeline.trim[0] && item.at < draft.timeline.trim[1]);
  }

  function laneItem(lane, item, start, end, label) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = 'timeline-block' + (item === selected ? ' selected' : '');
    if (lane === 'banners') node.classList.add('timeline-marker');
    node.dataset.index = item ? draft.timeline[lane].indexOf(item) : '0';
    node.style.left = start / draft.duration * 100 + '%';
    if (end !== null) node.style.width = (end - start) / draft.duration * 100 + '%';
    node.textContent = label;
    node.title = label;
    if (lane !== 'banners') {
      for (const handle of ['start','end']) {
        const grip = document.createElement('span');
        grip.className = 'timeline-grip';
        grip.dataset.grip = handle;
        node.append(grip);
      }
    }
    node.addEventListener('click', event => {
      if (event.detail !== 0 || !item) return;
      selected = item;
      drawLanes();
      details();
    });
    return node;
  }

  function drawLanes() {
    const {trim, effects, banners} = draft.timeline;
    ui.start.value = trim[0]; ui.end.value = trim[1];
    lanes.trim.replaceChildren(laneItem('trim', null, ...trim, 'Оставить'));
    lanes.effects.replaceChildren(...effects.map(item => laneItem('effects', item, item.start, item.end, timelineEffects[item.kind].label)));
    lanes.banners.replaceChildren(...banners.map(item => laneItem('banners', item, item.at, null, 'Пауза')));
    const length = trim[1] - trim[0] + activeBanners().reduce((sum, item) => sum + item.duration, 0);
    ui.length.textContent = 'Готовый ролик · ' + seconds(length).toLocaleString('ru') + ' с';
    ui.addEffect.disabled = effects.length >= 6;
    ui.addBanner.disabled = banners.length >= 6;
  }

  function applyTrim(key, value) {
    if (!Number.isFinite(value)) return;
    const trim = draft.timeline.trim;
    if (key === 'start') trim[0] = seconds(clamp(value, 0, trim[1] - .5));
    else trim[1] = seconds(clamp(value, trim[0] + .5, draft.duration));
  }

  function update() {
    drawLanes();
    onChange();
  }

  function applyNumber(item, field, value) {
    if (!Number.isFinite(value)) return;
    if (field === 'start') item.start = seconds(clamp(value, 0, item.end - .25));
    if (field === 'end') item.end = seconds(clamp(value, item.start + .25, draft.duration));
    if (field === 'at') item.at = seconds(clamp(value, 0, draft.duration - .05));
    if (field === 'duration') item.duration = seconds(clamp(value, 1, 15));
    if (field === 'intensity') item.intensity = clamp(value, 10, 100);
  }

  function details() {
    const item = selected;
    ui.details.replaceChildren();
    if (!item) return;
    const form = document.createElement('div');
    form.className = 'timeline-fields';
    const isBanner = 'at' in item;
    function control(label, input) {
      const row = document.createElement('label');
      row.append(label, input);
      form.append(row);
    }
    function numeric(label, key, min, max, step = .05) {
      const input = document.createElement('input');
      input.type = 'number';
      Object.assign(input,{min,max,step,value:item[key]});
      input.addEventListener('input', () => {
        applyNumber(item, key, input.valueAsNumber);
        if (key === 'at' && Number.isFinite(input.valueAsNumber)) seek(item.at);
        update();
      });
      input.addEventListener('change', () => { input.value = item[key]; });
      control(label,input);
    }
    if (isBanner) {
      numeric('Начало паузы, с', 'at', 0, draft.duration - .05);
      numeric('Длительность паузы, с', 'duration', 1, 15);
      const text = document.createElement('input');
      text.type = 'text'; text.maxLength = 100; text.value = item.text;
      text.addEventListener('input', () => { item.text = text.value; onChange(); });
      control('Текст баннера',text);
      const image = document.createElement('input');
      image.type = 'file'; image.accept = 'image/png,image/jpeg,image/webp';
      image.addEventListener('change', async () => {
        const token = ++logoRequest;
        const current = draft;
        const file = image.files[0];
        if (!file) return;
        try {
          if (file.size > 12 * 1024 * 1024) throw new Error('Выбери изображение до 12 МБ.');
          const bitmap = await createImageBitmap(file);
          if (token !== logoRequest || current !== draft || !draft.timeline.banners.includes(item)) {
            bitmap.close();
            return;
          }
          item.image?.close();
          item.image = bitmap;
          ui.status.textContent = 'Изображение добавлено.';
          onChange();
        } catch (error) {
          if (token === logoRequest) ui.status.textContent = error.message || 'Не удалось открыть изображение.';
        }
      });
      control('Картинка или логотип',image);
      const removeImage = document.createElement('button');
      removeImage.type = 'button';
      removeImage.textContent = 'Убрать картинку';
      removeImage.addEventListener('click', () => {
        ++logoRequest;
        item.image?.close();
        item.image = null;
        image.value = '';
        ui.status.textContent = '';
        onChange();
      });
      form.append(removeImage);
    } else {
      numeric('Начало эффекта, с','start',0,draft.duration);
      numeric('Конец эффекта, с','end',0,draft.duration);
      numeric('Интенсивность, %','intensity',10,100,1);
      const scope = document.createElement('select');
      for (const [value,name] of [['all','Весь ролик'],['game','Под вебкой']]) scope.add(new Option(name,value));
      scope.value = item.scope;
      scope.addEventListener('change', () => { item.scope = scope.value; onChange(); });
      control('Область эффекта',scope);
    }
    const remove = document.createElement('button');
    remove.type = 'button'; remove.textContent = isBanner ? 'Удалить баннер' : 'Удалить эффект';
    remove.addEventListener('click', () => {
      const list = draft.timeline[isBanner ? 'banners' : 'effects'];
      list.splice(list.indexOf(item),1);
      item.image?.close();
      selected = null;
      details();
      update();
    });
    form.append(remove);
    ui.details.append(form);
  }

  function stopHold() {
    if (hold) {
      clearTimeout(hold.timer);
      if (player.paused) playButton.textContent = 'Воспроизвести';
    }
    hold = null;
  }

  function seek(time) {
    stopHold();
    seen = new Set();
    previousTime = time - .001;
    onSeek(time);
  }

  function showBanner(item) {
    player.pause();
    selected = item;
    seek(item.at);
    details();
    update();
  }

  for (const lane of Object.keys(lanes)) {
    const element = lanes[lane];
    element.addEventListener('pointerdown', event => {
      const block = event.target.closest('.timeline-block');
      if (!block || event.button !== 0) return;
      event.preventDefault();
      player.pause();
      stopHold();
      const bounds = element.getBoundingClientRect();
      const item = lane === 'trim' ? null : draft.timeline[lane][Number(block.dataset.index)];
      selected = item;
      drag = {lane, id:event.pointerId, item, bounds, grip:event.target.dataset.grip,
        origin:event.clientX, original:item ? {...item} : [...draft.timeline.trim]};
      element.setPointerCapture(event.pointerId);
      details();
      drawLanes();
      if (lane === 'banners') seek(item.at);
      if (lane === 'effects') seek(item.start);
    });
    element.addEventListener('pointermove', event => {
      if (!drag || drag.lane !== lane || drag.id !== event.pointerId) return;
      const {item, original, bounds, grip, origin} = drag;
      const delta = (event.clientX - origin) / bounds.width * draft.duration;
      if (lane === 'trim') {
        if (!grip) return;
        applyTrim(grip, original[grip === 'start' ? 0 : 1] + delta);
        seek(draft.timeline.trim[grip === 'start' ? 0 : 1]);
      } else if (lane === 'banners') {
        applyNumber(item,'at',original.at + delta);
        seek(item.at);
      } else if (grip) {
        applyNumber(item,grip,original[grip] + delta);
        seek(item[grip]);
      } else {
        const move = clamp(delta, -original.start, draft.duration - original.end);
        item.start = seconds(original.start + move);
        item.end = seconds(original.end + move);
        seek(item.start);
      }
      update();
    });
    element.addEventListener('lostpointercapture', () => {
      drag = null;
      details();
    });
  }

  for (const key of ['start','end']) ui[key].addEventListener('change', () => {
    player.pause();
    applyTrim(key, ui[key].valueAsNumber);
    seek(draft.timeline.trim[key === 'start' ? 0 : 1]);
    update();
  });
  ui.reset.addEventListener('click', () => { draft.timeline.trim = [0,draft.duration]; update(); });
  ui.addEffect.addEventListener('click', () => {
    if (draft.timeline.effects.length >= 6) return;
    const [left,right] = draft.timeline.trim;
    const start = seconds(clamp(player.currentTime,left,right - .25));
    selected = {kind:ui.kind.value,start,end:seconds(Math.min(start + 5,right)),intensity:70,scope:'all'};
    draft.timeline.effects.push(selected);
    details();
    update();
  });
  ui.addBanner.addEventListener('click', () => {
    if (draft.timeline.banners.length >= 6) return;
    const [left,right] = draft.timeline.trim;
    const item = {at:seconds(clamp(player.currentTime,left,right - .05)),duration:3,text:'',image:null,x:50,y:72};
    draft.timeline.banners.push(item);
    ui.status.textContent = 'Добавь текст или картинку. Баннер можно двигать прямо в кадре.';
    showBanner(item);
    ui.details.querySelector('input[type="text"]').focus();
  });

  function drawBanner(ctx, item, placeholder = false) {
    ctx.clearRect(0,0,1080,1920);
    const text = item.text.trim() || (placeholder && !item.image ? 'Рекламный баннер' : '');
    if (!text && !item.image) return;
    const width = 704;
    const height = text ? (item.image ? 250 : 168) : 300;
    const x = item.x * 10.8 - width / 2, y = item.y * 19.2 - height / 2;
    ctx.fillStyle = '#101b26ed';
    ctx.beginPath(); ctx.roundRect(x,y,width,height,25); ctx.fill();
    ctx.strokeStyle = '#c4f68c'; ctx.lineWidth = 4; ctx.stroke();
    if (item.image) {
      const maxWidth = text ? 156 : width - 48, maxHeight = height - 44;
      const scale = Math.min(maxWidth / item.image.width, maxHeight / item.image.height);
      const w = item.image.width * scale, h = item.image.height * scale;
      const center = text ? x + 104 : x + width / 2;
      ctx.drawImage(item.image,center - w/2,y + (height-h)/2,w,h);
    }
    if (text) {
      const left = x + (item.image ? 210 : 32), max = x + width - 32 - left;
      ctx.font = 'bold 42px Arial, sans-serif';
      ctx.fillStyle = '#fff';
      ctx.textBaseline = 'middle';
      const lines = [];
      for (const word of text.split(/\s+/)) {
        const prior = lines.at(-1);
        if (!prior || ctx.measureText(prior + ' ' + word).width > max) lines.push(word);
        else lines[lines.length-1] += ' ' + word;
      }
      const lineStep = Math.min(50,(height - 24) / lines.length);
      const first = y + height / 2 - (lines.length - 1) * lineStep / 2;
      lines.forEach((line,i) => ctx.fillText(line,left,first + i*lineStep,max));
    }
  }

  bannerCanvas.addEventListener('pointerdown', event => {
    if (!selected || !('at' in selected) || !player.paused || hold || event.button !== 0) return;
    bannerCanvas.setPointerCapture(event.pointerId);
  });
  bannerCanvas.addEventListener('pointermove', event => {
    if (!bannerCanvas.hasPointerCapture(event.pointerId) || !selected || !('at' in selected)) return;
    const bounds = bannerCanvas.getBoundingClientRect();
    selected.x = clamp((event.clientX - bounds.left) / bounds.width * 100,33,67);
    selected.y = clamp((event.clientY - bounds.top) / bounds.height * 100,9,91);
    onChange();
  });

  function paint(time, cameraHeight) {
    if (!draft) return;
    root.style.setProperty('--timeline-head', clamp(time / draft.duration * 100,0,100) + '%');
    const effects = draft.timeline.effects.filter(item => item.start <= time && time < item.end);
    effectsCanvas.hidden = effects.length === 0;
    if (effects.length) effectsCtx.clearRect(0,0,1080,1920);
    for (const item of effects) {
      const {period,density,drift,color,colors,shape,rises,hollow} = timelineEffects[item.kind];
      const top = item.scope === 'game' ? cameraHeight : 0;
      effectsCtx.save();
      effectsCtx.beginPath(); effectsCtx.rect(0,top,1080,1920-top); effectsCtx.clip();
      effectsCtx.globalAlpha = .79;
      const count = Math.max(3,Math.round(density * item.intensity / 50));
      for (let i=0;i<count;i++) {
        const t = ((time - item.start) / period + ((i*73+19)%101)/101) % 1;
        const x = 26 + (i*197+97)%1028 + drift*t;
        const y = top - 32 + (1920-top+64)*(rises ? 1-t : t);
        effectsCtx.fillStyle = effectsCtx.strokeStyle = colors ? colors[i % colors.length] : color;
        effectsCtx.beginPath();
        shape.forEach(([px,py],index) => index ? effectsCtx.lineTo(x+px,y+py) : effectsCtx.moveTo(x+px,y+py));
        effectsCtx.closePath();
        if (hollow) {
          effectsCtx.lineWidth = 2;
          effectsCtx.stroke();
        } else effectsCtx.fill();
      }
      effectsCtx.restore();
    }
    const edit = !hold && player.paused && selected && 'at' in selected && Math.abs(time - selected.at) < .11;
    const banner = hold?.item || (edit ? selected : null);
    bannerCanvas.hidden = !banner;
    bannerCanvas.classList.toggle('movable',Boolean(edit));
    if (banner) drawBanner(bannerCtx,banner,Boolean(edit));
  }

  function tick() {
    if (!draft || player.paused || hold) return;
    const time = player.currentTime;
    const upcoming = activeBanners().filter(item => !seen.has(item) && (item.text.trim() || item.image) &&
      item.at >= previousTime && item.at <= time).sort((a,b) => a.at-b.at)[0];
    previousTime = time;
    if (upcoming) {
      seen.add(upcoming);
      hold = {item:upcoming,timer:setTimeout(() => {
        hold = null;
        previousTime = upcoming.at;
        void player.play().catch(() => {});
      },upcoming.duration * 1000)};
      player.pause();
      onSeek(upcoming.at);
      playButton.textContent = 'Пропустить паузу';
    } else if (time >= draft.timeline.trim[1]) {
      player.pause();
      onSeek(draft.timeline.trim[1]);
    }
  }

  return {
    open(edit) {
      stopHold();
      ++logoRequest;
      draft = edit;
      draft.timeline ||= {trim:[0,edit.duration],effects:[],banners:[]};
      selected = null;
      seen = new Set();
      drawLanes();
      details();
      ui.status.textContent = '';
      ui.presetName.value = '';
      ui.presetStatus.textContent = '';
      renderPresets();
    },
    close:stopHold,
    seeked(time) {
      stopHold();
      seen = new Set();
      previousTime = time - .001;
    },
    play() {
      if (hold) {
        stopHold();
        void player.play().catch(() => {});
        return;
      }
      if (!player.paused) { player.pause(); return; }
      const [start,end] = draft.timeline.trim;
      if (player.currentTime < start || player.currentTime >= end - .02) seek(start);
      else previousTime = player.currentTime - .001;
      void player.play().catch(() => {});
    },
    isHolding:() => Boolean(hold),
    tick, paint,
    changed(edit) {
      const {trim,effects,banners} = edit.timeline;
      return trim[0] !== 0 || trim[1] !== edit.duration || effects.length || banners.length;
    },
    async payload(edit, upload) {
      const {trim,effects,banners} = edit.timeline;
      // Render before the first await so an edit during upload can never change this export.
      const objects = banners.filter(item => trim[0] <= item.at && item.at < trim[1]).map(item => {
        if (!item.text.trim() && !item.image) throw new Error('Добавь текст или картинку в баннер.');
        const canvas = document.createElement('canvas');
        canvas.width = 1080; canvas.height = 1920;
        drawBanner(canvas.getContext('2d'),item);
        return {at:item.at,duration:item.duration,blob:new Promise(resolve => canvas.toBlob(resolve,'image/png'))};
      });
      const snapshot = {trim:[...trim],effects:effects.map(item => ({...item}))};
      snapshot.banners = await Promise.all(objects.map(async ({at,duration,blob}) => {
        const image = await blob;
        if (!image) throw new Error('Не удалось подготовить баннер.');
        const {id} = await upload(image);
        return {at,duration,asset:id};
      }));
      return snapshot;
    }
  };
}
