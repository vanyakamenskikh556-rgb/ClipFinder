const clipEdits = new Map();
const captionSizes = {classic: 60, highlight: 64, box: 54};
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const studioPaletteKey = 'clipfinder.ball-studio.palette';
const studioClipHeight = 1190;
const framingDefaults = {cameraHeight:37, cameraZoom:100, screenZoom:100, screenX:50, screenY:50, follow:false};

let editorPanel;

function makeClipEditor() {
  const panel = document.createElement('dialog');
  panel.className = 'clip-editor';
  panel.setAttribute('aria-labelledby', 'clip-editor-title');
  panel.innerHTML = `
    <div class="topbar"><h2 id="clip-editor-title">Редактор клипа</h2><button type="button" data-control="studio-back" hidden>Вернуться к клипу</button><button type="button" data-control="close">Закрыть</button></div>
    <div data-control="studio" hidden>
      <iframe data-control="studio-frame" title="Ball Escape Studio" sandbox="allow-scripts allow-downloads"></iframe>
    </div>
    <div class="editor-grid" data-control="editor">
      <div class="editor-preview-column">
        <div class="editor-screen" data-control="preview">
          <div class="editor-player-frame">
            <video data-control="player" playsinline preload="metadata"></video>
            <canvas data-control="composite" width="540" height="960" aria-hidden="true" hidden></canvas>
          </div>
          <video data-control="overlay" playsinline muted loop preload="auto" hidden></video>
          <div class="editor-caption-sample" data-control="caption-sample" aria-hidden="true" hidden>
            <span>текст <em>субтитров</em></span>
          </div>
          <canvas class="timeline-overlay" data-control="effects-view" width="540" height="960" hidden></canvas>
          <canvas class="timeline-overlay timeline-banner" data-control="banner-view" width="540" height="960" hidden></canvas>
        </div>
        <div class="editor-transport">
          <button type="button" data-control="play">Воспроизвести</button>
          <span data-control="time">0,0 с</span>
        </div>
        <input data-control="seek" aria-label="Позиция в клипе" type="range" min="0" max="0" step="0.05" value="0">
      </div>
      <div class="editor-settings">
        <label class="editor-title-field">Название под видео
          <input data-control="title" type="text" maxlength="68">
        </label>
        <label class="editor-title-field">Описание клипа
          <textarea data-control="description" rows="2" maxlength="2000"></textarea>
        </label>
        ${typeof clipTimelineMarkup === 'string' ? clipTimelineMarkup : ''}
        <fieldset class="editor-framing" data-control="framing" hidden>
          <legend>Вебкамера</legend>
          <div class="editor-caption-sliders" data-control="camera-controls" hidden>
            <label>Высота вебки <output></output><input data-control="camera-height" aria-label="Высота вебки" type="range" min="15" max="65"></label>
            <label>Масштаб вебки <output></output><input data-control="camera-zoom" aria-label="Масштаб вебки" type="range" min="100" max="250"></label>
          </div>
          <div class="actions">
            <button type="button" data-control="crop-toggle" aria-expanded="false">Выделить вебку мышью</button>
            <button type="button" data-control="reset-framing">Сбросить вебку</button>
          </div>
          <div data-control="crop-picker" hidden>
            <p class="hint">Выдели вебку на исходном кадре. Потяни за угол, чтобы изменить границы, или за середину, чтобы сдвинуть рамку.</p>
            <canvas class="editor-crop-canvas" data-control="crop-canvas" aria-label="Рамка обрезки вебкамеры"></canvas>
          </div>
          <p class="hint" data-control="framing-status" role="status"></p>
        </fieldset>
        <h3>Футаж</h3>
        <div class="actions">
          <button type="button" data-control="studio-open">Создать в Ball Escape Studio</button>
          <button type="button" data-control="footage-open">Загрузить свой футаж</button>
          <input type="file" data-control="footage-file" accept="video/*,.mp4,.mov,.webm,.ogv,.mkv,.m4v" hidden>
        </div>
        <p class="hint" data-control="footage-status" role="status"></p>
        <div class="editor-insert" data-control="placement" hidden>
          <strong data-control="chosen"></strong>
          <div class="editor-range">
            <label>С какой секунды<input type="number" step="0.01" min="0" data-control="start"></label>
            <label>До какой секунды<input type="number" step="0.01" min="0" data-control="end"></label>
          </div>
          <label>Раскладка<select data-control="mode"><option value="below">Клип сверху · футаж снизу</option><option value="full">Футаж на весь экран</option></select></label>
          <div class="editor-caption-sliders">
            <label>Футаж по горизонтали<input data-control="crop-x" type="range" min="0" max="100" value="50"></label>
            <label>Футаж по вертикали<input data-control="crop-y" type="range" min="0" max="100" value="50"></label>
            <label>Клип по вертикали<input data-control="clip-y" type="range" min="0" max="100" value="50"></label>
          </div>
          <button type="button" data-control="insert">Сохранить участок</button>
          <button type="button" data-control="cancel-placement">Отмена</button>
          <p class="hint" data-control="placement-status" role="status"></p>
        </div>
        <ul class="editor-segments" data-control="segments" aria-label="Вставки на таймлайне"></ul>
        <div class="editor-captions">
          <label>Субтитры<select data-control="style">
            <option value="none">Без субтитров</option>
            <option value="classic">Белые с обводкой</option>
            <option value="highlight">Подсветка слова</option>
            <option value="box">Текст на тёмной плашке</option>
          </select></label>
          <div class="editor-caption-settings" data-control="caption-settings" hidden>
            <div class="editor-range">
              <label>Начало субтитров, с<input type="number" step="0.01" min="0" data-control="caption-start"></label>
              <label>Конец субтитров, с<input type="number" step="0.01" min="0" data-control="caption-end"></label>
            </div>
            <p class="hint">Перетащи пример текста на видео или настрой позицию ползунками.</p>
            <div class="editor-caption-sliders">
              <label>Горизонталь <input type="range" min="15" max="85" data-control="caption-x"></label>
              <label>Вертикаль <input type="range" min="10" max="90" data-control="caption-y"></label>
              <label>Размер <span data-control="caption-size-label" aria-hidden="true"></span>
                <input type="range" min="60" max="160" data-control="caption-scale">
              </label>
            </div>
            <p class="hint" data-control="caption-error" role="status"></p>
          </div>
        </div>
        <div class="editor-export">
        <div class="timeline-fields">
          <label>Разрешение MP4
            <select data-control="quality">
              <option value="fullhd">Full HD · 1080 × 1920</option>
              <option value="source" disabled>Разрешение исходника</option>
            </select>
          </label>
          <button class="primary" data-control="export" type="button">Собрать MP4</button>
        </div>
        <p class="hint" data-control="status" role="status"></p>
        <div class="editor-output" data-control="output"></div>
        </div>
      </div>
    </div>`;
  document.body.append(panel);
  const c = Object.fromEntries([...panel.querySelectorAll('[data-control]')].map(node => [
    node.dataset.control.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()), node
  ]));
  let draft;
  const timeline = typeof setupClipTimeline === 'function' ? setupClipTimeline(
    panel.querySelector('.clip-timeline'), c.player, c.effectsView, c.bannerView,
    () => { changed(); syncFrame(); },
    time => {
      if (pendingPosition === null) c.player.currentTime = time;
      else pendingPosition = time;
      syncFrame();
    }, c.play
  ) : null;
  let editing = null;
  let epoch = 0;
  let importing = false;
  let updateTitle;
  let originalTitle;
  let captionDragOffset;
  let frameRequest = null;
  let pendingPosition = null;
  let framingPreview = null;
  let cropDrag = null;
  const cropContext = c.cropCanvas.getContext('2d');
  const frameContext = c.composite.getContext('2d');
  const framingInputs = {cameraHeight:c.cameraHeight, cameraZoom:c.cameraZoom};

  function cameraRegion() {
    return draft?.geometry?.original ? draft.geometry.screen : draft?.geometry?.camera;
  }

  function cropSelection() {
    if (draft.framing?.cameraCrop) return draft.framing.cameraCrop;
    const camera = draft.geometry?.camera;
    if (!camera) return null;
    const [x, y, width, height] = camera;
    const [baseX, baseY, baseWidth, baseHeight] = cameraRegion();
    return [x - baseX, y - baseY, x + width - baseX, y + height - baseY].map((edge, index) =>
      clamp(Math.round(edge / (index % 2 ? baseHeight : baseWidth) * 10000), 0, 10000));
  }

  function cameraBox() {
    const crop = draft?.framing?.cameraCrop;
    if (!crop) return draft?.geometry?.camera;
    const [x, y, width, height] = cameraRegion();
    const [left, top, right, bottom] = crop.map((edge, index) =>
      Math.floor(edge * (index % 2 ? height : width) / 20000) * 2);
    return [x + left, y + top, Math.max(2, right - left), Math.max(2, bottom - top)];
  }

  function renderQuality() {
    const size = draft.geometry?.source_size;
    const source = c.quality.options[1];
    source.disabled = !size;
    source.textContent = size ? 'Разрешение исходника · ' + size.join(' × ') : 'Разрешение исходника недоступно';
    c.quality.value = draft.quality;
  }

  function renderFramingControls() {
    c.framing.hidden = !draft.geometry;
    c.cameraControls.hidden = !cameraBox();
    c.cropToggle.hidden = !cameraRegion();
    const settings = draft.framing || framingDefaults;
    for (const [field, input] of Object.entries(framingInputs)) {
      input.value = settings[field];
      const readout = input.parentElement.querySelector('output');
      if (readout) {
        readout.value = settings[field] + '%';
        input.setAttribute('aria-valuetext', readout.value);
      }
    }
    c.resetFraming.disabled = !draft.framing;
    c.framingStatus.textContent = !cameraRegion() ? 'Кадр вебки недоступен.' :
      !draft.geometry.original ? 'Рамка ограничена областью вебки в готовом клипе.' : '';
    renderQuality();
  }

  function updatePlayerSource() {
    const path = '/api/jobs/' + draft.job + '/' + draft.clip +
      ((draft.framing || !c.cropPicker.hidden) && draft.geometry?.original ? '/framing/video' : '');
    if (c.player.getAttribute('src') === path) return;
    pendingPosition = pendingPosition ?? c.player.currentTime;
    c.player.pause();
    c.player.src = path;
  }

  function updateFraming(settings) {
    draft.framing = settings;
    updatePlayerSource();
    renderFramingControls();
    changed();
    syncFrame();
  }

  function drawPanel(box, top, height, zoom, center, offset, fit = false) {
    const [x, y, sw, sh] = box;
    const scale = (fit ? Math.min : Math.max)(1080 / sw, height / sh) * zoom / 100;
    const w = Math.max(2, Math.floor(Math.min(sw, 1080 / scale) / 2) * 2);
    const h = Math.max(2, Math.floor(Math.min(sh, height / scale) / 2) * 2);
    const width = Math.min(1080, Math.max(2, Math.round(w * scale / 2) * 2));
    const visibleHeight = Math.min(height, Math.max(2, Math.round(h * scale / 2) * 2));
    const left = Math.floor(clamp(sw * center[0] - w / 2, 0, sw - w));
    const upper = Math.floor(clamp(sh * center[1] - h / 2, 0, sh - h));
    frameContext.fillStyle = '#000';
    frameContext.fillRect(0, (top - offset) / 2, 540, height / 2);
    frameContext.drawImage(c.player, x + left, y + upper, w, h,
      (1080 - width) / 4, (top - offset) / 2 + (height - visibleHeight) / 4, width / 2, visibleHeight / 2);
  }

  function paintFraming() {
    if (c.composite.hidden || !framingPreview || c.player.readyState < 2) return;
    const camera = cameraBox(), {screen} = draft.geometry;
    const {cameraHeight, cameraZoom} = draft.framing || framingDefaults;
    const height = camera ? Math.floor(1920 * cameraHeight / 200) * 2 : 0;
    const {limit, offset} = framingPreview;
    frameContext.clearRect(0, 0, 540, 960);
    frameContext.save();
    frameContext.beginPath();
    frameContext.rect(0, 0, 540, limit / 2);
    frameContext.clip();
    if (camera) drawPanel(camera, 0, height, cameraZoom, [.5, .5], offset, true);
    drawPanel(screen, height, 1920 - height, 100, [.5, .5], offset, Boolean(camera));
    frameContext.restore();
  }

  function showCropPicker(show) {
    cropDrag = null;
    c.cropPicker.hidden = !show;
    c.cropToggle.setAttribute('aria-expanded', String(show));
    c.cropToggle.textContent = show ? 'Закрыть рамку обрезки' : 'Выделить вебку мышью';
  }

  function paintCropPicker() {
    if (c.cropPicker.hidden || !draft?.geometry || c.player.readyState < 2) return;
    const region = cameraRegion();
    if (!region) return;
    const [x, y, width, height] = region;
    const factor = 640 / Math.max(width, height);
    const canvasWidth = Math.round(width * factor), canvasHeight = Math.round(height * factor);
    if (c.cropCanvas.width !== canvasWidth) c.cropCanvas.width = canvasWidth;
    if (c.cropCanvas.height !== canvasHeight) c.cropCanvas.height = canvasHeight;
    cropContext.drawImage(c.player, x, y, width, height, 0, 0, canvasWidth, canvasHeight);
    const selection = cropSelection();
    if (!selection) return;
    const [left, top, right, bottom] = selection
      .map((edge, index) => edge * (index % 2 ? canvasHeight : canvasWidth) / 10000);
    cropContext.fillStyle = '#0009';
    cropContext.fillRect(0, 0, canvasWidth, top);
    cropContext.fillRect(0, bottom, canvasWidth, canvasHeight - bottom);
    cropContext.fillRect(0, top, left, bottom - top);
    cropContext.fillRect(right, top, canvasWidth - right, bottom - top);
    cropContext.strokeStyle = '#c4f68c';
    cropContext.lineWidth = 3;
    cropContext.strokeRect(left, top, right - left, bottom - top);
    cropContext.fillStyle = '#c4f68c';
    for (const px of [left, right]) {
      for (const py of [top, bottom]) cropContext.fillRect(px - 6, py - 6, 12, 12);
    }
  }

  function paintWhilePlaying() {
    frameRequest = null;
    paintFraming();
    paintCropPicker();
    timeline?.tick();
    paintTimeline(c.player.currentTime);
    if (panel.open && !c.player.paused && (!c.composite.hidden || timeline?.changed(draft))) {
      frameRequest = requestAnimationFrame(paintWhilePlaying);
    }
  }

  function paintTimeline(position) {
    if (!timeline || !draft) return;
    const height = draft.framing
      ? (cameraBox() ? Math.floor(1920 * draft.framing.cameraHeight / 200) * 2 : 0)
      : (draft.stacked ? 704 : 0);
    timeline.paint(position, height);
  }

  async function json(path, data, options) {
    const headers = {'X-ClipFinder': '1'};
    if (options) headers['X-Clip-Options'] = clipOptionsHeader(options);
    const response = await fetch(path, {headers, method: data === undefined ? 'GET' : 'POST',
      body: data, cache: 'no-store'});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
  }

  function button(label, action) {
    const item = document.createElement('button');
    item.type = 'button';
    item.textContent = label;
    item.addEventListener('click', action);
    return item;
  }

  function captionRangeValid() {
    const {start, end} = draft.captions;
    return Number.isFinite(start) && Number.isFinite(end) && start >= 0 &&
      end <= draft.duration && end - start >= .25 - 1e-8;
  }

  function showCaptionSample() {
    const {start, end, x, y, scale} = draft.captions;
    const withinRange = c.player.currentTime >= start && c.player.currentTime < end;
    c.captionSample.hidden = draft.style === 'none' || (!c.player.paused && !withinRange);
    c.captionSample.dataset.style = draft.style;
    c.captionSample.style.left = x + '%';
    c.captionSample.style.top = y + '%';
    c.captionSample.style.maxWidth = (2 * Math.min(x, 100 - x) - 3) + '%';
    c.captionSample.style.fontSize = ((captionSizes[draft.style] || 60) * scale / 1080) + 'cqw';
    c.captionSizeLabel.textContent = scale + '%';
    c.captionScale.setAttribute('aria-valuetext', scale + '%');
  }

  function refreshExportButton() {
    c.export.disabled = draft.busy ||
      (draft.style !== 'none' && !captionRangeValid());
  }

  function changed() {
    draft.revision++;
    draft.result = null;
    c.output.replaceChildren();
    if (!draft.busy) c.status.textContent = '';
    refreshExportButton();
  }

  function syncFrame() {
    if (!draft) return;
    timeline?.tick();
    const position = pendingPosition ?? c.player.currentTime;
    c.seek.value = position;
    c.time.textContent = position.toLocaleString('ru', {minimumFractionDigits: 1, maximumFractionDigits: 1}) + ' с';
    const playhead = Math.min(position, Math.max(0, draft.duration - .001));
    const active = draft.segments.find(item => playhead >= item.start && playhead < item.end);
    const segment = editing !== null && c.player.paused ? {
      ...draft.segments[editing], mode:c.mode.value, cropX:c.cropX.valueAsNumber,
      cropY:c.cropY.valueAsNumber, clipY:c.clipY.valueAsNumber
    } : active;
    const asset = segment ? draft.assets.get(segment.asset) : null;
    const compact = segment?.mode === 'below' && asset?.studio === true;
    const clipHeight = compact ? studioClipHeight : 960;
    c.preview.classList.toggle('split', segment?.mode === 'below');
    c.preview.classList.toggle('studio-split', compact);
    c.player.style.objectPosition = '50% ' + (segment?.clipY ?? 50) + '%';
    c.composite.hidden = !(draft.framing || (!c.cropPicker.hidden && draft.geometry?.original));
    c.preview.classList.toggle('reframed', !c.composite.hidden);
    framingPreview = segment?.mode === 'below'
      ? {limit:clipHeight, offset:Math.floor((1920 - clipHeight) * (segment.clipY ?? 50) / 100)}
      : {limit:1920, offset:0};
    paintFraming();
    paintCropPicker();
    paintTimeline(position);
    if (frameRequest === null && !c.player.paused && (!c.composite.hidden || timeline?.changed(draft))) {
      frameRequest = requestAnimationFrame(paintWhilePlaying);
    }
    const fillForeground = c.composite.hidden && segment?.mode === 'below' && draft.fitBox;
    c.preview.classList.toggle('split-fit', Boolean(fillForeground));
    if (fillForeground) {
      const [x, y, width, height] = draft.fitBox;
      const zoom = Math.max(1080 / width, clipHeight / height);
      const left = (1080 - width * zoom) / 2 - x * zoom;
      const top = (clipHeight - height * zoom) * (segment.clipY ?? 50) / 100 - y * zoom;
      c.preview.style.setProperty('--fit-zoom', zoom * 100 + '%');
      c.preview.style.setProperty('--fit-left', left / 1080 * 100 + '%');
      c.preview.style.setProperty('--fit-top', top / 1920 * 100 + '%');
    }
    c.overlay.style.objectPosition = (segment?.cropX ?? 50) + '% ' + (segment?.cropY ?? 50) + '%';
    c.overlay.hidden = !segment;
    showCaptionSample();
    if (!segment) {
      c.overlay.pause();
      return;
    }
    if (c.overlay.dataset.asset !== asset.id) {
      c.overlay.dataset.asset = asset.id;
      c.overlay.src = asset.video;
    }
    const span = segment.end - segment.start;
    const elapsed = Math.max(0, playhead - segment.start);
    const rate = asset.studio ? asset.duration / span : 1;
    const target = asset.studio
      ? clamp(elapsed * rate, 0, Math.max(0, asset.duration - .025))
      : elapsed % asset.duration;
    c.overlay.loop = !asset.studio;
    // Very large retimes are previewed by seeking, since Safari limits playbackRate.
    const canPlayAtRate = rate >= .25 && rate <= 4;
    c.overlay.playbackRate = canPlayAtRate ? rate : 1;
    const tolerance = c.player.paused || !canPlayAtRate ? .03 : .2;
    if (c.overlay.readyState && Math.abs(c.overlay.currentTime - target) > tolerance) c.overlay.currentTime = target;
    if (c.player.paused || !canPlayAtRate) c.overlay.pause();
    else if (c.overlay.paused) void c.overlay.play().catch(() => {});
  }

  function showSegments() {
    c.segments.replaceChildren();
    for (const [index, segment] of draft.segments.entries()) {
      const row = document.createElement('li');
      const text = document.createElement('span');
      text.textContent = segment.start + '–' + segment.end + ' с · ' + draft.assets.get(segment.asset).title;
      row.append(text, button('Настроить', () => showPlacement(index)),
        button('Убрать', () => {
          draft.segments.splice(index, 1);
          editing = null;
          c.placement.hidden = true;
          showSegments();
          changed();
        }));
      c.segments.append(row);
    }
    refreshExportButton();
    syncFrame();
  }

  function showPlacement(index) {
    editing = index;
    const segment = draft.segments[index];
    c.start.max = draft.duration;
    c.end.max = draft.duration;
    c.start.value = segment.start;
    c.end.value = segment.end;
    c.mode.value = segment.mode;
    c.cropX.value = segment.cropX ?? 50;
    c.cropY.value = segment.cropY ?? 50;
    c.clipY.value = segment.clipY ?? 50;
    c.clipY.closest('label').hidden = segment.mode !== 'below';
    c.chosen.textContent = draft.assets.get(segment.asset).title;
    c.placementStatus.textContent = '';
    c.placement.hidden = false;
    c.player.pause();
    c.player.currentTime = segment.start;
    syncFrame();
    c.start.focus();
  }

  function footagePlacement() {
    const position = Math.min(Math.floor(c.player.currentTime * 100) / 100, Math.max(0, draft.duration - .25));
    const active = draft.segments.find(item => position >= item.start && position < item.end);
    const start = draft.segments.length ? position : 0;
    const end = draft.segments.find(item => item.start > position)?.start ?? draft.duration;
    return {start, end, active};
  }

  function selectAsset(asset, cropY = 50) {
    const {start, end, active} = footagePlacement();
    if (!active && (draft.segments.length >= 12 || end - start < .25 - 1e-8)) {
      c.footageStatus.textContent = 'Для новой вставки выбери свободный участок от 0,25 секунды. В клипе может быть до 12 вставок.';
      return false;
    }
    draft.assets.set(asset.id, asset);
    if (active) {
      active.asset = asset.id;
      active.mode = 'below';
      active.cropX = 50;
      active.cropY = cropY;
    } else {
      draft.segments.push({asset: asset.id, start, end, mode: 'below', cropY});
      draft.segments.sort((a, b) => a.start - b.start);
    }
    editing = null;
    c.placement.hidden = true;
    c.footageStatus.textContent = asset.title + (asset.studio
      ? ' · один проход на весь отрезок.' : ' · футаж добавлен снизу.');
    c.player.pause();
    c.player.currentTime = active?.start ?? start;
    changed();
    showSegments();
  }

  function openStudio() {
    c.player.pause();
    c.overlay.pause();
    const {start, end, active} = footagePlacement();
    const span = active ? active.end - active.start : end - start;
    const seconds = clamp(Math.ceil(span - 1e-8), 3, 120);
    c.studioFrame.src = '/ClipFinder/studio?editor=1&seconds=' + seconds;
    panel.classList.add('studio-open');
    c.editor.hidden = true;
    c.close.hidden = true;
    c.studio.hidden = false;
    c.studioBack.hidden = false;
    c.studioBack.focus();
  }

  function closeStudio() {
    c.studio.hidden = true;
    c.studioFrame.removeAttribute('src');
    panel.classList.remove('studio-open');
    c.editor.hidden = false;
    c.close.hidden = false;
    c.studioBack.hidden = true;
  }

  window.addEventListener('message', async event => {
    const {data} = event;
    if (!panel.open || c.studio.hidden || event.source !== c.studioFrame.contentWindow || event.origin !== 'null') return;
    if (data?.type === 'clipfinder:studio-ready') {
      try {
        event.source.postMessage({
          type:'clipfinder:studio-palette', colors:JSON.parse(localStorage.getItem(studioPaletteKey))
        }, '*');
      } catch {}
      return;
    }
    if (data?.type === 'clipfinder:studio-save-palette') {
      const {colors} = data;
      if (Array.isArray(colors) && colors.length === 5 && colors.every(color => /^#[0-9a-f]{6}$/i.test(color))) {
        try {localStorage.setItem(studioPaletteKey, JSON.stringify(colors));} catch {}
      }
      return;
    }
    if (importing || data?.type !== 'clipfinder:footage' ||
        !(data.blob instanceof Blob) || typeof data.name !== 'string') return;
    const current = epoch;
    const sendStatus = (message, busy = false) => event.source.postMessage({
      type: 'clipfinder:footage-status', message, busy
    }, '*'); // The sandboxed studio has an opaque origin.
    importing = true;
    c.studioBack.disabled = true;
    try {
      sendStatus('Готовим футаж для клипа…', true);
      const asset = await json('/api/footage/upload', data.blob, {name: data.name, studio:true});
      if (current !== epoch) return;
      const position = typeof data.cropY === 'number' && Number.isFinite(data.cropY) ? clamp(data.cropY, 0, 100) : 50;
      if (selectAsset(asset, position) === false) {
        sendStatus(c.footageStatus.textContent);
        return;
      }
      closeStudio();
      c.studioOpen.focus();
    } catch (error) {
      if (current === epoch) sendStatus(error.message);
    } finally {
      importing = false;
      c.studioBack.disabled = false;
    }
  });

  function showExport() {
    c.output.replaceChildren();
    const result = draft.result;
    if (!result) return;
    const address = '/api/edits/' + result.id + '/video';
    const link = document.createElement('a');
    link.className = 'download';
    link.href = address + '?download=1';
    link.textContent = 'Скачать MP4 · ' + result.size.join(' × ');
    const preview = document.createElement('a');
    preview.href = address;
    preview.target = '_blank';
    preview.rel = 'noopener noreferrer';
    preview.textContent = 'Посмотреть результат';
    c.output.append(link, preview);
    if (result.credits.length) {
      const credits = document.createElement('textarea');
      credits.readOnly = true;
      credits.setAttribute('aria-label', 'Авторство футажей для описания');
      credits.rows = 3;
      credits.value = result.credits.map(item => [
        item.title, item.artist, item.license, item.source, item.license_url, 'Футаж обрезан и вставлен в клип'
      ].filter(Boolean).join(' · ')).join('\n');
      c.output.append(credits, button('Скопировать авторство', async () => {
        try {
          await navigator.clipboard.writeText(credits.value);
          c.status.textContent = 'Авторство скопировано для описания ролика.';
        } catch {
          credits.select();
        }
      }));
    }
  }

  c.studioOpen.addEventListener('click', openStudio);
  c.footageOpen.addEventListener('click', () => c.footageFile.click());
  c.footageFile.addEventListener('change', async () => {
    const file = c.footageFile.files[0];
    c.footageFile.value = '';
    if (!file || importing) return;
    if (file.size > 100 * 1024 ** 2) {
      c.footageStatus.textContent = 'Выбери футаж размером до 100 МБ.';
      return;
    }
    const current = epoch;
    importing = true;
    c.studioOpen.disabled = c.footageOpen.disabled = true;
    c.footageStatus.textContent = 'Готовим футаж…';
    try {
      const asset = await json('/api/footage/upload', file, {name: file.name});
      if (current === epoch) selectAsset(asset);
    } catch (error) {
      if (current === epoch) c.footageStatus.textContent = error.message;
    } finally {
      importing = false;
      c.studioOpen.disabled = c.footageOpen.disabled = false;
    }
  });
  c.studioBack.addEventListener('click', () => {
    closeStudio();
    c.studioOpen.focus();
  });
  panel.addEventListener('cancel', event => {
    if (c.studio.hidden) return;
    event.preventDefault();
    if (!importing) {
      closeStudio();
      c.studioOpen.focus();
    }
  });
  c.title.addEventListener('input', () => updateTitle(c.title.value.trim() || originalTitle));
  c.description.addEventListener('input', () => {
    draft.description = c.description.value;
    try {
      sessionStorage.setItem('clipfinder-description:' + draft.job + '/' + draft.clip, draft.description);
    } catch {}
  });
  c.insert.addEventListener('click', () => {
    const segment = draft.segments[editing];
    if (!segment) return;
    const start = c.start.valueAsNumber, end = c.end.valueAsNumber;
    if (!(Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end <= draft.duration && end - start >= .25 - 1e-8)) {
      c.placementStatus.textContent = 'Укажи отрезок внутри клипа длительностью от 0,25 секунды.';
      return;
    }
    const retained = draft.segments.filter((_, i) => i !== editing);
    if (retained.length >= 12 || retained.some(item => item.start < end && item.end > start)) {
      c.placementStatus.textContent = 'Убери пересечение отрезков. В клипе может быть до 12 вставок.';
      return;
    }
    draft.segments = [...retained, {...segment, start, end, mode: c.mode.value,
      cropX:c.cropX.valueAsNumber, cropY:c.cropY.valueAsNumber, clipY:c.clipY.valueAsNumber}].sort((a,b) => a.start-b.start);
    c.placement.hidden = true;
    editing = null;
    c.player.currentTime = start;
    changed();
    showSegments();
  });
  c.cancelPlacement.addEventListener('click', () => {
    editing = null;
    c.placement.hidden = true;
    syncFrame();
  });
  c.mode.addEventListener('change', () => {
    c.clipY.closest('label').hidden = c.mode.value !== 'below';
    syncFrame();
  });
  for (const control of [c.cropX, c.cropY, c.clipY]) {
    control.addEventListener('input', () => {c.player.pause(); syncFrame();});
  }
  c.style.addEventListener('change', () => {
    draft.style = c.style.value;
    c.captionSettings.hidden = draft.style === 'none';
    changed();
    syncFrame();
  });
  const captionInputs = {start: c.captionStart, end: c.captionEnd, x: c.captionX, y: c.captionY, scale: c.captionScale};
  for (const [field, input] of Object.entries(captionInputs)) {
    input.addEventListener('input', () => {
      draft.captions[field] = input.valueAsNumber;
      changed();
      c.captionError.textContent = captionRangeValid() ? '' : 'Укажи участок внутри клипа от 0,25 секунды.';
      showCaptionSample();
    });
  }
  c.captionSample.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    c.player.pause();
    const frame = c.preview.getBoundingClientRect();
    captionDragOffset = {
      x: event.clientX - frame.left - frame.width * draft.captions.x / 100,
      y: event.clientY - frame.top - frame.height * draft.captions.y / 100
    };
    c.captionSample.setPointerCapture(event.pointerId);
  });
  c.captionSample.addEventListener('pointermove', event => {
    if (!c.captionSample.hasPointerCapture(event.pointerId)) return;
    const frame = c.preview.getBoundingClientRect();
    for (const [field, offset, length] of [
      ['x', event.clientX - frame.left, frame.width],
      ['y', event.clientY - frame.top, frame.height],
    ]) {
      const input = captionInputs[field];
      input.value = clamp(Math.round((offset - captionDragOffset[field]) / length * 100), Number(input.min), Number(input.max));
      draft.captions[field] = input.valueAsNumber;
    }
    changed();
    showCaptionSample();
  });
  for (const [key, input] of Object.entries(framingInputs)) {
    input.addEventListener('input', () => {
      updateFraming({...(draft.framing || framingDefaults), [key]:input.valueAsNumber});
    });
  }
  c.cropToggle.addEventListener('click', () => {
    const show = c.cropPicker.hidden;
    c.player.pause();
    showCropPicker(show);
    updatePlayerSource();
    syncFrame();
  });

  function cropPointer(event) {
    const bounds = c.cropCanvas.getBoundingClientRect();
    return [clamp(Math.round((event.clientX - bounds.left) / bounds.width * 10000), 0, 10000),
      clamp(Math.round((event.clientY - bounds.top) / bounds.height * 10000), 0, 10000)];
  }

  c.cropCanvas.addEventListener('pointerdown', event => {
    if (event.button !== 0 || c.player.readyState < 2) return;
    c.player.pause();
    const [x, y] = cropPointer(event);
    const box = cropSelection();
    const bounds = c.cropCanvas.getBoundingClientRect();
    const horizontal = box ? [0, 2].find(i => Math.abs(x - box[i]) < 12 / bounds.width * 10000) : undefined;
    const vertical = box ? [1, 3].find(i => Math.abs(y - box[i]) < 12 / bounds.height * 10000) : undefined;
    const inside = box && x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3];
    const kind = horizontal !== undefined && vertical !== undefined ? 'resize' : inside ? 'move' : 'draw';
    cropDrag = {id:event.pointerId, x, y, box, kind, horizontal, vertical};
    c.cropCanvas.setPointerCapture(event.pointerId);
  });
  c.cropCanvas.addEventListener('pointermove', event => {
    if (!cropDrag || cropDrag.id !== event.pointerId) return;
    const [x, y] = cropPointer(event);
    const {x: startX, y: startY, box, kind, horizontal, vertical} = cropDrag;
    let crop;
    if (kind === 'resize') {
      crop = [...box];
      const minimum = 500;
      crop[horizontal] = horizontal === 0 ? Math.min(x, box[2] - minimum) : Math.max(x, box[0] + minimum);
      crop[vertical] = vertical === 1 ? Math.min(y, box[3] - minimum) : Math.max(y, box[1] + minimum);
    } else if (kind === 'move') {
      const dx = clamp(x - startX, -box[0], 10000 - box[2]);
      const dy = clamp(y - startY, -box[1], 10000 - box[3]);
      crop = [box[0] + dx, box[1] + dy, box[2] + dx, box[3] + dy];
    } else {
      if (Math.abs(x - startX) < 500 || Math.abs(y - startY) < 500) return;
      crop = [Math.min(x, startX), Math.min(y, startY), Math.max(x, startX), Math.max(y, startY)];
    }
    const selection = cropSelection();
    if (selection && crop.every((edge, index) => edge === selection[index])) return;
    updateFraming({...(draft.framing || framingDefaults), cameraCrop:crop});
  });
  c.cropCanvas.addEventListener('lostpointercapture', () => { cropDrag = null; });
  c.resetFraming.addEventListener('click', () => {
    showCropPicker(false);
    updateFraming(null);
  });
  c.quality.addEventListener('change', () => {
    draft.quality = c.quality.value;
    changed();
  });
  c.player.addEventListener('loadedmetadata', () => {
    if (pendingPosition !== null) {
      c.player.currentTime = Math.min(pendingPosition, Math.max(0, c.player.duration - .04));
      pendingPosition = null;
    }
    syncFrame();
  });
  c.player.addEventListener('loadeddata', syncFrame);
  c.player.addEventListener('timeupdate', syncFrame);
  c.player.addEventListener('seeked', syncFrame);
  c.overlay.addEventListener('loadedmetadata', syncFrame);
  c.player.addEventListener('pause', () => {
    c.play.textContent = timeline?.isHolding() ? 'Пропустить паузу' : 'Воспроизвести';
    syncFrame();
  });
  c.player.addEventListener('play', () => { c.play.textContent = 'Пауза'; syncFrame(); });
  c.play.addEventListener('click', () => {
    if (timeline) timeline.play();
    else if (c.player.paused) void c.player.play().catch(() => {});
    else c.player.pause();
  });
  c.seek.addEventListener('input', () => {
    timeline?.seeked(c.seek.valueAsNumber);
    if (pendingPosition === null) c.player.currentTime = c.seek.valueAsNumber;
    else pendingPosition = c.seek.valueAsNumber;
    syncFrame();
  });
  c.close.addEventListener('click', () => panel.close());
  panel.addEventListener('close', () => {
    timeline?.close();
    updateTitle(c.title.value.trim() || originalTitle);
    epoch++;
    if (frameRequest !== null) cancelAnimationFrame(frameRequest);
    frameRequest = null;
    c.player.pause();
    c.overlay.pause();
    if (!c.studio.hidden) closeStudio();
  });
  c.export.addEventListener('click', async () => {
    const edit = draft;
    if (c.export.disabled) return;
    const revision = edit.revision;
    edit.busy = true;
    showSegments();
    c.status.textContent = 'Начинаем экспорт…';
    try {
      const options = {
        job: edit.job, clip: edit.clip, segments: edit.segments.map(item => ({...item})), style: edit.style,
        quality:edit.quality, captions: edit.style === 'none' ? null : {...edit.captions}, framing:edit.framing ?? null
      };
      if (timeline?.changed(edit)) options.timeline = await timeline.payload(edit, image => json('/api/banner', image));
      const {id} = await json('/api/edits', '', options);
      for (;;) {
        const result = await json('/api/edits/' + id);
        if (draft === edit) c.status.textContent = [result.status, result.warning].filter(Boolean).join(' ');
        if (result.state === 'error') throw new Error(result.status);
        if (result.state === 'done') {
          if (edit.revision === revision) {
            edit.result = result;
            if (draft === edit) showExport();
          } else if (draft === edit) {
            c.status.textContent = 'Настройки изменились. Собери MP4 ещё раз.';
          }
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 1200));
      }
    } catch (error) {
      if (draft === edit) c.status.textContent = error.message;
    } finally {
      edit.busy = false;
      if (draft === edit) showSegments();
    }
  });

  return (id, clip, title, setTitle) => {
    epoch++;
    updateTitle = setTitle;
    originalTitle = title;
    c.title.value = title;
    const key = id + '/' + clip.name;
    if (!clipEdits.has(key)) clipEdits.set(key, {
      job:id, clip:clip.name, duration:Math.round(clip.length * 100) / 100,
      fitBox:clip.fit_box, stacked:clip.layout === 'stack' && !clip.camera_fallback,
      style:'none', quality:'fullhd', assets:new Map(), segments:[], busy:false, revision:0,
      captions:{start:0, end:Math.round(clip.length * 100) / 100, x:50, y:80, scale:100}
    });
    draft = clipEdits.get(key);
    timeline?.open(draft);
    showCropPicker(false);
    if (draft.description === undefined) {
      try { draft.description = sessionStorage.getItem('clipfinder-description:' + key) || ''; }
      catch { draft.description = ''; }
    }
    c.description.value = draft.description;
    editing = null;
    pendingPosition = 0;
    c.player.pause();
    c.player.src = '/api/jobs/' + key + (draft.framing && draft.geometry.original ? '/framing/video' : '');
    c.composite.hidden = true;
    c.preview.classList.remove('reframed');
    renderFramingControls();
    const opened = draft;
    const opening = epoch;
    if (!opened.geometry) {
      void json('/api/jobs/' + key + '/framing').then(geometry => {
        opened.geometry = geometry;
        if (draft === opened && epoch === opening) renderFramingControls();
      }).catch(() => {
        if (draft === opened && epoch === opening) {
          c.framing.hidden = false;
          c.framing.disabled = true;
          c.framingStatus.textContent = 'Исходный кадр недоступен.';
        }
      });
    }
    c.framing.disabled = false;
    c.seek.max = draft.duration;
    c.seek.value = 0;
    c.time.textContent = '0,0 с';
    c.style.value = draft.style;
    c.captionSettings.hidden = draft.style === 'none';
    c.captionStart.max = c.captionEnd.max = draft.duration;
    for (const [field, input] of Object.entries(captionInputs)) input.value = draft.captions[field];
    c.captionError.textContent = captionRangeValid() ? '' : 'Укажи участок внутри клипа от 0,25 секунды.';
    showCaptionSample();
    c.placement.hidden = true;
    c.footageStatus.textContent = '';
    c.status.textContent = draft.busy ? 'Собираем видео…' : '';
    showSegments();
    showExport();
    panel.showModal();
  };
}

function openClipEditor(id, clip, title, setTitle) {
  editorPanel ||= makeClipEditor();
  editorPanel(id, clip, title, setTitle);
}
