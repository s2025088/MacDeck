const $ = id => document.getElementById(id);
const phone = $('phone'), volume = $('volume'), toggle = $('toggle');
const disconnected = '맥과 연결할 수 없어요. Wi-Fi와 맥의 접속 주소를 확인해 주세요.';
const pad = n => String(n).padStart(2, '0');
let poll, tick, noticeTimer, reading, busy = false, dragging = false;
let state, received, coverURL = '';

function notice(message = '', duration = 0) {
  clearTimeout(noticeTimer);
  noticeTimer = undefined;
  $('notice').hidden = !message;
  $('notice').textContent = message;
  if (duration) noticeTimer = setTimeout(() => notice(), duration);
}

function pair(message = '') {
  clearTimeout(poll);
  clearTimeout(tick);
  closeScreenHelp();
  notice();
  phone.hidden = true;
  $('pair').hidden = false;
  $('error').textContent = message;
}

async function request(path, data, controller = new AbortController()) {
  const deadline = setTimeout(() => controller.abort(), data?.action === 'phone-toggle' ? 93000 : 8500);
  try {
    const response = await fetch('/api/' + path, {
      signal:controller.signal, cache:'no-store',
      ...(data && { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(data) })
    });
    if (response.status === 401 && path !== 'pair') {
      pair();
      return null;
    }
    return await response.json();
  } finally { clearTimeout(deadline); }
}

function elapsed(seconds) {
  const n = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(n / 60);
  return (minutes >= 60 ? Math.floor(minutes/60) + ':' + pad(minutes % 60) : minutes) + ':' + pad(n % 60);
}

// Extrapolate between status reads. The progress bar is informational.
function clock() {
  clearTimeout(tick);
  const now = new Date();
  $('clock').textContent = pad(now.getHours()) + ':' + pad(now.getMinutes());
  $('date').textContent = now.getMonth() + 1 + '월 ' + now.getDate() + '일 ' + '일월화수목금토'[now.getDay()] + '요일';
  if (state?.playing) {
    const duration = state.duration || 0;
    const position = (state.position || 0) + (performance.now() - received) / 1000 * (state.rate || 1);
    $('progress').max = duration || 1;
    $('progress').value = duration ? position : 0;
    $('elapsed').textContent = elapsed(duration ? Math.min(position, duration) : position);
    $('duration').textContent = duration ? elapsed(duration) : '−:−−';
  }
  const interval = state?.playing ? 1000 : 60000;
  if (!document.hidden) tick = setTimeout(clock, interval - Date.now() % interval + 5);
}

function showVolume(value) {
  const available = Number.isFinite(value);
  volume.disabled = !available;
  volume.value = available ? value : 0;
  volume.style.setProperty('--level', volume.value + '%');
  volume.parentElement.classList.toggle('unavailable', !available);
  volume.parentElement.classList.toggle('quiet', value < 42);
  volume.parentElement.classList.toggle('muted', !value);
  $('percent').textContent = available ? volume.value + '%' : '—';
  volume.setAttribute('aria-valuetext', available ? volume.value + '%' : '볼륨 조절 불가');
}

function render(data) {
  const warning = data.message !== state?.message ? data.message : '';
  state = data;
  received = performance.now();
  const youtube = data.source === 'youtube';
  const active = !!(data.source && data.playing);
  $('pair').hidden = true;
  phone.hidden = false;
  phone.classList.toggle('playing', active);
  phone.dataset.app = data.source || '';
  $('app').textContent = youtube ? 'YouTube' : 'Spotify';
  $('track').textContent = data.track?.title || (youtube ? 'YouTube 동영상' : 'Spotify 음악');
  $('artist').textContent = data.track?.artist || '';
  toggle.disabled = false;
  toggle.setAttribute('aria-label', $('app').textContent + (active ? ' 일시 정지' : ' 재생'));
  const url = data.track?.artwork || '';
  if (url !== coverURL) {
    const art = $('art');
    art.hidden = true;
    art.alt = youtube ? '동영상 미리보기' : '앨범 표지';
    coverURL = url;
    art.onload = () => { if (art.src === coverURL) art.hidden = false; };
    art.onerror = () => { art.hidden = true; };
    if (url) art.src = url;
    else art.removeAttribute('src');
  }
  if (!dragging) showVolume(data.volume);
  if (!noticeTimer) notice(warning, warning ? 4200 : 0);
  clock();
}

async function refresh() {
  clearTimeout(poll);
  if (reading || busy) return;
  const controller = reading = new AbortController();
  try {
    const data = await request('phone', undefined, controller);
    if (reading !== controller || !data) return;
    if (!data.ok) throw new Error(data.message || disconnected);
    render(data);
  } catch (error) {
    if (reading !== controller) return;
    toggle.disabled = true;
    showVolume(null);
    notice(error.name === 'Error' ? error.message : disconnected);
  } finally {
    if (reading === controller) {
      reading = null;
      if (!document.hidden && $('pair').hidden) poll = setTimeout(refresh, 2500);
    }
  }
}

async function send(action, value) {
  if (busy || phone.hidden) return;
  busy = true;
  clearTimeout(poll);
  reading?.abort();
  reading = null;
  if (action === 'phone-toggle') toggle.setAttribute('aria-busy','true');
  try {
    const result = await request('action', { action, value });
    if (result && !result.ok) notice(result.message || '요청을 처리할 수 없어요.', 4000);
  } catch { notice(disconnected, 4000); }
  finally {
    busy = false;
    toggle.removeAttribute('aria-busy');
    if (!document.hidden && $('pair').hidden) refresh();
  }
}

toggle.onclick = () => send('phone-toggle');
volume.onpointerdown = () => { dragging = true; };
volume.onpointerup = volume.onpointercancel = volume.onlostpointercapture = () => { dragging = false; };
volume.oninput = () => showVolume(volume.valueAsNumber);
volume.onchange = () => {
  dragging = false;
  send('mac-volume', volume.valueAsNumber);
};

const screenButton = $('fullscreen'), screenHelp = $('screenHelp');
const standalone = () => navigator.standalone || matchMedia('(display-mode: standalone)').matches;
const nativeFull = () => document.fullscreenElement || document.webkitFullscreenElement;
let screenTimer;

function closeScreenHelp() {
  if (screenHelp.close) screenHelp.close();
  else screenHelp.removeAttribute('open');
}
$('closeHelp').onclick = closeScreenHelp;

function syncScreen() {
  clearTimeout(screenTimer);
  const immersive = phone.classList.contains('immersive');
  const label = nativeFull() ? '전체화면 종료' : immersive ? '조작 버튼 다시 보기' :
    standalone() ? '전체화면으로 보기 · 조작 버튼 숨기기' : '전체화면';
  screenButton.classList.toggle('expanded', !!nativeFull() || immersive);
  screenButton.setAttribute('aria-label', label);
  screenButton.title = label;
  if (nativeFull()) closeScreenHelp();
}

function screenFailed() {
  syncScreen();
  if (phone.hidden || screenHelp.hasAttribute('open')) return;
  if (nativeFull()) return notice('전체화면을 종료할 수 없어요. 브라우저의 종료 버튼을 눌러 주세요.', 4000);
  if (screenHelp.showModal) screenHelp.showModal();
  else screenHelp.setAttribute('open', '');
}

screenButton.onclick = async () => {
  const root = document.documentElement;
  const exit = document.exitFullscreen || document.webkitExitFullscreen;
  const enter = root.requestFullscreen || root.webkitRequestFullscreen;
  if (!nativeFull() && standalone()) {
    phone.classList.toggle('immersive');
    syncScreen();
    return;
  }
  if (!nativeFull() && !enter) return screenFailed();
  const wasFull = !!nativeFull();
  // Some WebKit versions return void and report the change only through an event.
  clearTimeout(screenTimer);
  screenTimer = setTimeout(() => wasFull === !!nativeFull() ? screenFailed() : syncScreen(), 1600);
  try {
    if (wasFull) await exit.call(document);
    else await enter.call(root);
    if (wasFull !== !!nativeFull()) syncScreen();
  } catch { screenFailed(); }
};
for (const type of ['fullscreenchange','webkitfullscreenchange']) document.addEventListener(type, syncScreen);
for (const type of ['fullscreenerror','webkitfullscreenerror']) document.addEventListener(type, screenFailed);
window.addEventListener('pageshow', syncScreen);
syncScreen();

$('pin').oninput = event => {
  event.target.value = event.target.value.replace(/\D/g, '').slice(0,6);
  $('error').textContent = '';
};
$('form').onsubmit = async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  if (button.disabled) return;
  button.disabled = true;
  try {
    const data = await request('pair', { pin:$('pin').value });
    $('pin').value = '';
    if (data.ok) {
      $('pin').blur();
      $('pair').hidden = true;
      notice('맥에 연결하는 중…');
      await refresh();
    } else {
      pair(data.message);
      $('pin').focus();
    }
  } catch { pair(disconnected); }
  finally { button.disabled = false; }
};

document.addEventListener('visibilitychange', () => {
  clearTimeout(tick);
  clearTimeout(poll);
  dragging = false;
  if (!document.hidden && $('pair').hidden) {
    clock();
    refresh();
  }
});
refresh();
