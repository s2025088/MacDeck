import { createPad } from './pad.mjs';
import { createStandby } from './standby.mjs';
import { controlPage } from "./controls.mjs";
import { youtubePage } from './youtube.mjs';
import { spotifyPage } from './spotify.mjs';
const $ = id => document.getElementById(id);
let snapshot, timer, toastTimer, busy = false, refreshing = false;
let coverURL = '', refreshAgain = false;

function say(text, ms=2200) {
  clearTimeout(toastTimer);
  $('toast').textContent = text;
  $('connection').hidden = true;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; $('connection').hidden = false; }, ms);
}

function showPair(message='') {
  pad.reset();
  standby.reset();
  clearTimeout(timer);
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  snapshot = null;
  $('deck').hidden = true;
  $('pair').hidden = false;
  $('error').textContent = message;
}

async function request(path, data, timeout = 8500) {
  const controller = new AbortController();
  const signal = controller.signal;
  const deadline = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch('/api/' + path, data === undefined ? { signal } : {
      signal, method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(data)
    });
    if (response.status === 401 && path !== 'pair') {
      showPair();
      return null;
    }
    return await response.json();
  } finally { clearTimeout(deadline); }
}

function drawPlayer(info) {
  const song = info.track;
  $('source').textContent = !song ? 'Spotify' : info.playing ? '지금 재생 중' : '일시 정지';
  $('track').textContent = song?.title || (!info.ok ? 'Spotify 연결 확인' : '재생 중인 곡이 없어요');
  $('artist').textContent = song?.artist || info.message ||
    (info.installed ? 'Spotify에서 음악을 재생해 보세요' : '맥에 Spotify 앱을 설치해 주세요');
  const url = song?.artwork || '';
  if (coverURL !== url) {
    const art = $('art');
    art.hidden = true;
    coverURL = url;
    if (url) {
      art.onload = () => { if (art.src === coverURL) art.hidden = false; };
      art.onerror = () => { art.hidden = true; };
      art.src = url;
    } else art.removeAttribute('src');
  }
}

const lost = '맥과 연결할 수 없어요. 맥 화면에서 주소와 Wi-Fi를 확인해 주세요.';
async function refresh() {
  if (standby.active() || document.hidden) return;
  if (refreshing) { refreshAgain = true; return; }
  refreshing = true;
  clearTimeout(timer);
  let delay = 5000;
  try {
    const controlView = controls.visible();
    const data = await request(controlView ? 'controls' : 'status');
    if (!data || standby.active()) return;
    if (!await pad.sync() || standby.active()) return;
    if (controlView !== controls.visible()) { refreshAgain = true; return; }
    delay = controlView ? 2250 : video.visible() && data.youtube ? 1450 : spotify.visible() || data.youtube || video.visible() ? 2400 : data.track || !data.ok ? 4000 : 8500;
    delay = Math.min(delay, 2500);
    $('pair').hidden = true;
    $('deck').hidden = false;
    $('connection').classList.remove('offline');
    $('stateText').textContent = 'MacBook Air';
    if (controlView) controls.draw(data);
    else { snapshot = data; drawPage(); }
    pad.updateKeys(data);
  } catch {
    if ($('deck').hidden) showPair(lost);
    else {
      $('connection').classList.add('offline');
      $('stateText').textContent = '연결 확인 중';
    }
  } finally {
    refreshing = false;
    if (!standby.active() && (refreshAgain || (!$('deck').hidden && !document.hidden))) timer = setTimeout(refresh, refreshAgain ? 0 : delay);
    refreshAgain = false;
  }
}

$('pin').oninput = () => {
  $('pin').value = $('pin').value.replace(/\D/g, '').slice(0,6);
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
      await refresh();
    } else {
      showPair(data.message);
      $('pin').focus();
    }
  } catch { showPair(lost); }
  finally { button.disabled = false; }
};

const success = {
  school:'Safari에서 창천중학교를 열었어요.',
  youtube:'Safari에서 유튜브를 열었어요.',
  'yt-subs':'맥에서 구독 목록을 열었어요.',
  'yt-later':'맥에서 나중에 볼 영상을 열었어요.',
  spotify:'Spotify를 열었어요.',
  safari:'Safari를 열었어요.',
  finish:'화면 잠금을 요청했어요.'
};
async function send(button, action, id) {
  if (busy) return;
  busy = true;
  button.classList.add('pressed');
  const slow = setTimeout(() => say('맥 화면에 권한 요청이 있는지 확인해 주세요.', 8000), 1500);
  try {
    const result = await request('action', { action, id }, 93000);
    if (!result) return;
    say(result.message || success[action], result.ok ? 1600 : 5000);
    if (action === 'spotify' || action === 'finish') refresh();
  } catch { say(lost, 5000); }
  finally {
    busy = false;
    clearTimeout(slow);
    button.classList.remove('pressed');
  }
}
for (const button of document.querySelectorAll('[data-action]')) {
  button.onclick = () => { send(button, button.dataset.action); };
}

document.addEventListener('visibilitychange', () => {
  clearTimeout(timer);
  if (!document.hidden && ($('pair').hidden || !$('deck').hidden)) refresh();
});

const controls = controlPage({request,refresh,say});
const spotify = spotifyPage({request,refresh,say});
const video = youtubePage({request,refresh,say});
const full = () => document.fullscreenElement || document.webkitFullscreenElement;
$('full').onclick = async () => {
  try {
    if (full()) await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    else {
      const root = document.documentElement;
      await (root.requestFullscreen || root.webkitRequestFullscreen).call(root);
    }
  } catch { say('이 브라우저에서 전체화면을 열 수 없어요.'); }
};
function setFullscreenLabel() {
  $('full').querySelector('span').textContent = full() ? '전체화면 종료' : video.visible() ? '덱 전체화면' : '전체화면';
  $('corners').setAttribute('d', full() ? 'M9 3v6H3m12-6v6h6m-6 12v-6h6M9 21v-6H3' : 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6');
}
for (const type of ['fullscreenchange','webkitfullscreenchange']) document.addEventListener(type, setFullscreenLabel);

function clock() {
  const n = new Date();
  const two = num => String(num).padStart(2,'0');
  $('date').textContent = `${n.getMonth()+1}월 ${n.getDate()}일 ${'일월화수목금토'[n.getDay()]}요일`;
  $('time').textContent = two(n.getHours()) + ':' + two(n.getMinutes());
  setTimeout(clock, 60005 - (Date.now() % 60000));
}
function drawPage() {
  if (!snapshot || controls.visible() || document.body.classList.contains('extra')) return;
  if (video.visible()) video.draw(snapshot);
  else {
    drawPlayer(snapshot);
    if (spotify.visible()) spotify.draw(snapshot);
  }
}
const standby = createStandby({
  request, onSleep:()=>{ clearTimeout(timer); pad.cancel(); $('deck').hidden=true; },
  onWake:()=>{ $('deck').hidden=false; refresh(); }, blocked:()=>busy || pad.blocked() || $('deck').hidden
});
const pad = createPad({request,refresh,say,standby,controls,setFullscreenLabel,send,
  drawPage,locked:()=>busy});
clock();
refresh();
