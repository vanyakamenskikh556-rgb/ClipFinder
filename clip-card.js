const time = seconds => {
  const values = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60];
  if (!values[0]) values.shift();
  return values.map(value => String(value).padStart(2, '0')).join(':');
};

function clipOptionsHeader(options) {
  return JSON.stringify(options).replace(/[^\x20-\x7e]/g, character =>
    '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));
}

function updateText(node, value) {
  if (node.textContent !== value) node.textContent = value;
}

const clipMetadata = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
  for (const {target, isIntersecting} of entries) {
    if (!isIntersecting) continue;
    target.preload = 'metadata';
    clipMetadata.unobserve(target);
  }
}, {rootMargin:'320px 0px'}) : null;
let playingClip;

function resetClipCards() {
  const clips = document.getElementById('clips');
  playingClip?.pause();
  playingClip = undefined;
  for (const player of clips.querySelectorAll('video')) clipMetadata?.unobserve(player);
  clips.replaceChildren();
  document.getElementById('results').hidden = true;
}

function addClip(id, clip, index) {
  const address = '/api/jobs/' + id + '/' + clip.name;
  const card = document.createElement('article');
  card.dataset.job = id;
  card.dataset.clip = clip.name;
  const player = document.createElement('video');
  player.controls = true;
  player.playsInline = true;
  player.preload = clipMetadata ? 'none' : 'metadata';
  player.src = address;
  clipMetadata?.observe(player);
  player.addEventListener('play', () => {
    if (playingClip !== player) playingClip?.pause();
    playingClip = player;
  });
  const title = document.createElement('h3');
  const setTitle = value => {
    title.textContent = value;
    title.title = value;
    player.setAttribute('aria-label', 'Предпросмотр · ' + value);
  };
  setTitle(clip.title || 'Клип ' + index);
  const meta = document.createElement('p');
  meta.className = 'meta';
  meta.textContent = time(clip.length) + ' · с ' + time(clip.start);
  const link = document.createElement('a');
  link.href = address + '?download=1';
  link.className = 'download';
  link.textContent = 'Скачать';
  link.setAttribute('aria-label', 'Скачать MP4 клипа ' + index);
  const quality = document.createElement('label');
  quality.className = 'clip-quality';
  quality.textContent = 'Разрешение скачивания';
  const resolution = document.createElement('select');
  resolution.add(new Option('Full HD · 1080 × 1920', 'fullhd'));
  resolution.add(new Option('Разрешение исходника', 'source'));
  quality.append(resolution);
  const qualityStatus = document.createElement('p');
  qualityStatus.className = 'hint';
  qualityStatus.setAttribute('role', 'status');
  qualityStatus.hidden = true;
  let sourceDownload = '';
  let preparing = false;
  resolution.addEventListener('change', () => {
    link.href = (resolution.value === 'source' && sourceDownload) || address + '?download=1';
    qualityStatus.hidden = true;
  });
  link.addEventListener('click', async event => {
    if (resolution.value !== 'source' || sourceDownload) return;
    event.preventDefault();
    if (preparing) return;
    preparing = true;
    resolution.disabled = true;
    qualityStatus.hidden = false;
    qualityStatus.textContent = 'Готовим MP4 в разрешении исходника…';
    try {
      if (!await ready) throw new Error('Для этого разрешения открой обновлённый ClipFinder.');
      const response = await fetch('/api/edits', {method:'POST', headers:{
        'X-ClipFinder':'1', 'X-Clip-Options':clipOptionsHeader({job:id, clip:clip.name, quality:'source'})
      }});
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      const editAddress = '/api/edits/' + result.id;
      for (;;) {
        const statusResponse = await fetch(editAddress, {cache:'no-store'});
        if (!statusResponse.ok) throw new Error('Статус экспорта недоступен.');
        const status = await statusResponse.json();
        if (status.state === 'error') throw new Error(status.status);
        if (status.state === 'done') {
          sourceDownload = editAddress + '/video?download=1';
          link.href = sourceDownload;
          resolution.options[1].textContent = 'Разрешение исходника · ' + status.size.join(' × ');
          qualityStatus.textContent = 'MP4 готов. Ссылка скачивания активна.';
          if (link.isConnected) link.click();
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 1200));
      }
    } catch (error) {
      qualityStatus.textContent = error.message;
    } finally {
      resolution.disabled = false;
      preparing = false;
    }
  });
  const captionStatus = document.createElement('p');
  captionStatus.className = 'caption-card-status';
  const variants = document.createElement('div');
  variants.className = 'caption-result';
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'editor-open';
  edit.textContent = 'Редактировать';
  edit.addEventListener('click', async () => {
    if (await ready) {
      playingClip?.pause();
      openClipEditor(id, clip, title.textContent, setTitle);
    }
    else document.getElementById('version-note').scrollIntoView();
  });
  const actions = document.createElement('div');
  actions.className = 'clip-actions';
  actions.append(edit, link);
  card.append(player, title, meta);
  if (Number.isInteger(clip.score)) {
    const review = document.createElement('p');
    review.className = 'clip-review';
    const grade = document.createElement('strong');
    grade.textContent = clip.score + '/100';
    review.append(grade);
    const categories = [
      ['profanity', 'Мат обнаружен', 'Мат не обнаружен', 'Мат · не проверено'],
      ['adult', 'Возможен 18+', 'Признаки 18+ не обнаружены', '18+ · не проверено']
    ];
    for (const [key, detected, clear, unknown] of categories) {
      const badge = document.createElement('span');
      badge.dataset.result = clip[key] || 'unknown';
      badge.textContent = {detected, clear, unknown}[badge.dataset.result];
      review.append(badge);
    }
    if (Number.isInteger(clip.chat_viewers)) {
      const badge = document.createElement('span');
      badge.textContent = 'Реакция чата · зрителей: ' + clip.chat_viewers;
      review.append(badge);
    }
    card.append(review);
  }
  card.append(quality, actions, qualityStatus, captionStatus, variants);
  const clips = document.getElementById('clips');
  clips.append(card);
  const count = document.getElementById('results-count');
  if (count) updateText(count, String(clips.childElementCount));
  document.getElementById('results').hidden = false;
}


function clipDuration(select, seconds, field, hint) {
  function update(busy = false) {
    const custom = select.value === 'custom';
    field.hidden = !custom;
    seconds.disabled = busy || !custom;
    seconds.required = custom;
    if (hint) {
      hint.textContent = custom
        ? 'От 15 до 120 секунд. Монтаж идёт по порядку, чтобы уложиться в указанное время.'
        : 'Авто выбирает границы момента. От 15 секунд до 2 минут.';
    }
  }
  select.addEventListener('change', () => update());
  update();
  return {
    options() {
      if (select.value === 'custom') return {length: 'custom', custom_seconds: seconds.valueAsNumber};
      return {length: select.value === 'auto' ? 'auto' : Number(select.value)};
    },
    setBusy: update
  };
}

function clipReviewOptions() {
  return {min_score: document.getElementById('min-score').valueAsNumber};
}

async function currentClipFinder(note, destination) {
  try {
    const response = await fetch('/api/version', {cache: 'no-store'});
    if (response.ok && (await response.json()).version === 24) return true;
  } catch {
    // The local backend may have been closed while the tab remained open.
  }
  const link = document.createElement('a');
  const updatedOrigin = 'http://localhost:8830';
  link.href = updatedOrigin + destination;
  for (const nav of document.querySelectorAll('.topbar .nav-link')) {
    nav.href = updatedOrigin + new URL(nav.href).pathname;
  }
  link.textContent = 'Открыть обновлённый ClipFinder';
  note.replaceChildren('Эта вкладка подключена к прежней версии. ', link);
  note.hidden = false;
  return false;
}

function wireCaptions(ready) {
  const clips = document.getElementById('clips');
  const style = document.getElementById('caption-style');
  const sample = document.getElementById('caption-preview');
  const submit = document.getElementById('caption-generate');
  const status = document.getElementById('caption-status');
  const picker = document.getElementById('caption-picker');
  const choices = document.getElementById('caption-choices');
  const summary = picker.querySelector('summary');
  const inputs = new Map();
  const styleNames = Object.fromEntries([...style.options].map(option => [option.value, option.textContent]));
  let submitting = false;
  let revision = 0;
  let backgroundBusy = false;
  let selectingClips = false;
  let jobId;
  const selection = () => [...inputs].filter(([, input]) => input.checked).map(([name]) => name);

  function updateButton() {
    const count = selection().length;
    summary.textContent = count ? 'Клипов выбрано: ' + count : 'Выбрать клипы';
    submit.disabled = submitting || backgroundBusy || selectingClips || !count;
  }

  function sync(id, state) {
    const cards = [...clips.querySelectorAll('article[data-clip]')].filter(card => card.dataset.job === id);
    if (!cards.length) return;
    jobId = id;
    const batch = state.caption_batch;
    backgroundBusy = Boolean(batch?.busy);
    if (selectingClips && state.state !== 'running') {
      status.textContent = 'Отметь один или несколько клипов.';
    }
    selectingClips = state.state === 'running' && state.buffer === undefined;
    if (selectingClips) status.textContent = 'Дождись завершения подборки клипов.';
    for (const card of cards) {
      const name = card.dataset.clip;
      if (!inputs.has(name)) {
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        label.append(input, document.createElement('span'));
        choices.append(label);
        inputs.set(name, input);
      }
      const input = inputs.get(name);
      input.disabled = selectingClips;
      updateText(input.nextElementSibling, card.querySelector('h3').textContent);
      const note = card.querySelector('.caption-card-status');
      const item = batch?.items[name];
      if (item) updateText(note, item.message);
      const versions = state.caption_results?.[name] || {};
      const variants = card.querySelector('.caption-result');
      for (const [key, file] of Object.entries(versions)) {
        if (!Object.hasOwn(styleNames, key) || variants.querySelector('[data-style="' + key + '"]')) continue;
        const row = document.createElement('div');
        row.dataset.style = key;
        const address = '/api/jobs/' + id + '/' + file;
        const preview = document.createElement('a');
        preview.href = address;
        preview.textContent = 'Смотреть · ' + styleNames[key];
        preview.addEventListener('click', event => {
          event.preventDefault();
          const player = card.querySelector('video');
          player.src = address;
          player.setAttribute('aria-label', 'Предпросмотр с субтитрами · ' + styleNames[key]);
          void player.play().catch(() => {});
        });
        const download = document.createElement('a');
        download.href = address + '?download=1';
        download.textContent = 'Скачать MP4 с субтитрами';
        row.append(preview, download);
        variants.append(row);
      }
    }
    updateButton();
  }

  choices.addEventListener('change', updateButton);
  style.addEventListener('change', () => { sample.dataset.style = style.value; });
  submit.addEventListener('click', async () => {
    if (submitting || backgroundBusy || selectingClips) return;
    const selected = selection();
    if (!selected.length) return;
    const id = jobId;
    const destination = '/api/jobs/' + id;
    const current = revision;
    submitting = true;
    updateButton();
    try {
      if (!await ready) {
        status.textContent = 'Открой обновлённый ClipFinder по ссылке над формой.';
        return;
      }
      if (current !== revision) return;
      picker.open = false;
      const options = {clips: selected, style: style.value};
      status.textContent = 'Готовим субтитры для выбранных клипов…';
      const response = await fetch(destination + '/captions', {
        method: 'POST',
        headers: {'X-ClipFinder': '1', 'X-Clip-Options': clipOptionsHeader(options)},
        body: ''
      });
      if (!response.ok) throw new Error((await response.json()).error);
      while (current === revision) {
        const response = await fetch(destination, {cache: 'no-store'});
        if (!response.ok) throw new Error('Состояние субтитров недоступно.');
        const state = await response.json();
        if (current !== revision) break;
        sync(id, state);
        if (!state.caption_batch?.busy) {
          const values = Object.values(state.caption_batch?.items || {});
          const completed = values.filter(item => item.state === 'done').length;
          status.textContent = 'Готово с субтитрами: ' + completed + ' из ' + selected.length + '.';
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 1200));
      }
    } catch (error) {
      if (current === revision) {
        status.textContent = error.message;
        backgroundBusy = false;
      }
    } finally {
      if (current === revision) {
        submitting = false;
        updateButton();
      }
    }
  });
  return {sync, reset() {
    revision++;
    submitting = false;
    backgroundBusy = false;
    selectingClips = false;
    inputs.clear();
    jobId = undefined;
    choices.replaceChildren();
    picker.open = false;
    status.textContent = 'Отметь один или несколько клипов.';
    updateButton();
  }};
}
