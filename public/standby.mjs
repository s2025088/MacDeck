const delays = new Set([0, 30, 60, 120, 300, 600, 900]);
const pad = n => String(n).padStart(2, '0');

export function createStandby({ request, onWake, onSleep, blocked }) {
  const screen = document.createElement('button');
  screen.type = 'button';
  screen.className = 'md-standby';
  screen.hidden = true;
  screen.innerHTML = `
    <span class="sd-date"></span>
    <time></time>
    <span class="sd-media" hidden>
      <span class="sd-cover">
        <svg viewBox="0 0 48 48" fill="currentColor" aria-hidden="true">
          <path d="M37 6v25a7 6 0 1 1-4-5.4V16L17 19v16a7 6 0 1 1-4-5.4V11z"/>
          <path d="M15 7v34l27-17z"/>
        </svg>
        <img hidden alt="" decoding="async" referrerpolicy="no-referrer">
      </span>
      <span class="sd-info">
        <span class="sd-source">
          <svg viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true">
            <path d="M2 10v5m5-10v14m5-17v20m5-15v11m5-9v5"/>
          </svg><span></span>
        </span>
        <strong dir="auto"></strong>
        <span class="sd-artist" dir="auto"></span>
      </span>
    </span>
    <span class="sd-wake"><img src="/mark.svg" alt="">탭하여 덱 열기</span>`;
  document.body.append(screen);
  const find = selector => screen.querySelector(selector);
  const date = find('.sd-date'), time = find('time'), media = find('.sd-media');
  const source = find('.sd-source span'), title = find('strong'), artist = find('.sd-artist');
  const cover = find('.sd-cover img');
  let delay = 0, idle, minute, poll, generation = 0, art = '';
  const pressed = new Set();
  let releaseUntil = 0, ignoreRelease = false;
  const active = () => !screen.hidden;

  function clock() {
    const now = new Date();
    date.textContent = `${now.getMonth() + 1}월 ${now.getDate()}일 ${'일월화수목금토'[now.getDay()]}요일`;
    time.textContent = pad(now.getHours()) + ':' + pad(now.getMinutes());
    minute = setTimeout(clock, 60005 - Date.now() % 60000);
  }

  function render(data) {
    const youtube = data?.source === 'youtube';
    const playing = data?.playing && (youtube || data.source === 'spotify');
    const track = playing ? data.track : null;
    media.hidden = !playing;
    media.classList.toggle('sd-video', !!playing && youtube);
    source.textContent = youtube ? 'YouTube' : 'Spotify';
    title.textContent = track?.title || (playing ? (youtube ? '유튜브 영상' : '스포티파이 음악') : '');
    artist.textContent = track?.artist || '';
    const url = track?.artwork || '';
    if (art === url) return;
    art = url;
    cover.hidden = true;
    cover.onload = () => { if (art === url && url) cover.hidden = false; };
    cover.onerror = () => { cover.hidden = true; };
    if (url) cover.src = url;
    else cover.removeAttribute('src');
  }

  // Late network results must not revive a dismissed screen or a signed-out session.
  async function refresh(token) {
    let data;
    try { data = await request('phone'); } catch { data = { playing:false }; }
    if (token !== generation || !active() || document.hidden) return;
    if (!data) { reset(); return; }
    render(data);
    poll = setTimeout(() => refresh(token), data.playing ? 4000 : 7000);
  }

  function stopTimers() {
    generation++;
    clearTimeout(idle);
    clearTimeout(minute);
    clearTimeout(poll);
  }

  function arm() {
    clearTimeout(idle);
    if (delay && !pressed.size && !active() && !document.hidden) {
      idle = setTimeout(() => { if (!sleep()) arm(); }, delay * 1000);
    }
  }

  function sleep() {
    if (active() || document.hidden || blocked()) return false;
    stopTimers();
    ignoreRelease = pressed.size > 0 || performance.now() < releaseUntil;
    screen.hidden = false;
    screen.focus({ preventScroll:true });
    onSleep();
    clock();
    refresh(generation);
    return true;
  }

  function reset() {
    stopTimers();
    clearPress();
    delay = 0;
    screen.hidden = true;
    render(null);
  }

  function wake(event) {
    if (!active()) {
      if (event.type === 'click') releaseUntil = 0;
      else if (event.code === 'Space' || event.code === 'Enter') pressed.add(event.code);
      arm();
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    // The initiating long press can produce a click on release, including
    // when sleep() ran in a pointerup handler. A new tap clears this guard.
    if (event.repeat) return;
    if (event.type === 'click' && ignoreRelease && (pressed.size || performance.now() < releaseUntil)) {
      ignoreRelease = false;
      return;
    }
    stopTimers();
    screen.hidden = true;
    render(null);
    arm();
    onWake();
  }

  function clearPress() {
    pressed.clear();
    releaseUntil = 0;
    ignoreRelease = false;
  }

  function activity(event) {
    if (event.type === 'pointerdown') {
      pressed.add(event.pointerId);
      ignoreRelease = false;
      releaseUntil = 0;
    } else if (pressed.delete(event.pointerId ?? event.code)) {
      releaseUntil = event.type === 'pointercancel' ? 0 : performance.now() + 450;
    }
    arm();
  }

  function configure(seconds) {
    const next = delays.has(seconds) ? seconds : 0;
    if (next === delay) return;
    delay = next;
    arm();
  }

  // Keep the overlay over the deck for the entire touch. Removing it on
  // pointerdown can deliver the synthesized click to an underlying command.
  screen.oncontextmenu = event => event.preventDefault();
  window.addEventListener('click', wake, true);
  window.addEventListener('keydown', wake, true);
  for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'keyup', 'input', 'wheel']) {
    window.addEventListener(type, activity, { capture:true, passive:true });
  }
  window.addEventListener('blur', () => { clearPress(); arm(); });
  document.addEventListener('visibilitychange', () => {
    clearPress();
    stopTimers();
    if (document.hidden) return;
    if (active()) {
      clock();
      refresh(generation);
    } else arm();
  });
  return { configure, sleep, reset, active };
}
