const $ = id => document.getElementById(id);
const list = $('library'), volume = $('volume');
const stamp = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2,'0');
const labels = {
  'sp-back':'15초 뒤로 이동했어요.', 'sp-forward':'15초 앞으로 이동했어요.',
  'sp-next':'다음 곡', 'sp-prev':'이전 곡', 'sp-playlist':'플레이리스트를 재생합니다.'
};

export function spotifyPage({request,refresh,say}) {
  let busy = false, dragging = false, received = 0, snapshot, tick, warned;
  const visible = () => document.body.classList.contains('music');
  function updateTime() {
    clearTimeout(tick);
    if (!visible() || !snapshot || $('deck').hidden) return;
    const length = snapshot.duration || 0;
    const passed = snapshot.playing ? (performance.now()-received) / 1000 : 0;
    const time = Math.min(length,Math.max(0,(snapshot.position || 0) + passed));
    $('progress').max = length || 1;
    $('progress').value = time;
    $('elapsed').textContent = stamp(time);
    $('duration').textContent = stamp(length);
    if (snapshot.playing && !document.hidden) tick = setTimeout(updateTime,1000);
  }
  function paintLevel(value) {
    const known = Number.isFinite(value);
    volume.value = known ? value : 0;
    volume.style.setProperty('--value',volume.value+'%');
    $('level').textContent = known ? value+'%' : '—';
  }
  function showItems(playlists) {
    $('noLists').hidden = playlists.length > 0;
    const items = playlists.map(({key,name})=>{
      const button = document.createElement('button');
      button.textContent = name;
      button.onclick = () => { list.close(); act($('lists'),'sp-playlist',{key}); };
      return button;
    });
    $('items').replaceChildren(...items);
  }
  function draw(data) {
    snapshot = data;
    received = performance.now();
    if (!visible()) return;
    $('shuffle').setAttribute('aria-pressed', String(!!data.shuffle));
    $('repeat').setAttribute('aria-pressed', String(!!data.repeat));
    $('play').classList.toggle('on', !!data.playing);
    $('play').querySelector('span').textContent = data.playing ? '일시 정지' : '재생';
    const ready = data.ok && data.running;
    $('launchSpotify').hidden = !!ready;
    $('timeline').hidden = !ready;
    if (!ready) {
      $('track').textContent = data.ok ? 'Spotify를 열어 주세요' : 'Spotify 연결 확인';
      $('artist').textContent = !data.ok ? '맥에서 Spotify 제어를 허용해 주세요' : '재생 버튼으로도 시작할 수 있어요';
    } else if (!data.track) {
      $('artist').textContent = '오른쪽에서 플레이리스트를 선택해 보세요';
    }
    if (!dragging && !busy) {
      volume.disabled = !ready;
      paintLevel(ready ? data.volume : null);
    }
    if (data.warning && data.warning !== warned) say(data.warning,5000);
    warned = data.warning;
    updateTime();
    if (!$('library').open) showItems(data.playlists || []);
  }
  async function act(button, action, params={}) {
    if (busy) return;
    busy = true;
    button.classList.add('pressed');
    const pending = setTimeout(()=>say('맥에서 Spotify 제어 요청을 확인해 주세요.',7000),1800);
    try {
      const res = await request('action',{action,...params},93000);
      if (!res) return;
      if (!res.ok) say(res.message || '맥에서 Spotify를 확인해 주세요.',4500);
      else if (labels[action]) say(labels[action],1200);
      else if (action === 'sp-volume') paintLevel(params.value);
    } catch { say('맥과 연결할 수 없어요. Wi-Fi를 확인해 주세요.',4000); }
    finally {
      clearTimeout(pending);
      busy = false;
      button.classList.remove('pressed');
      if (!$('deck').hidden) setTimeout(refresh,175);
    }
  }
  for (const button of document.querySelectorAll('[data-sp]')) {
    button.onclick = () => act(button,button.dataset.sp);
  }
  $('lists').onclick = () => {
    showItems(snapshot?.playlists || []);
    list.showModal();
  };
  $('dismiss').onclick = () => list.close();
  list.onclick = event => {
    if (event.target !== list) return;
    const rect = list.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) list.close();
  };
  volume.onpointerdown = () => { dragging = true; };
  volume.onpointerup = volume.onpointercancel = volume.onlostpointercapture = () => { dragging = false; };
  volume.oninput = () => paintLevel(volume.valueAsNumber);
  volume.onchange = () => {
    dragging = false;
    act(volume,'sp-volume',{value:volume.valueAsNumber});
  };

  return {visible, draw};
}
