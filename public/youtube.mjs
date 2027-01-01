const $ = id => document.getElementById(id);
const rateKeys = document.querySelectorAll('[data-rate]');
const pad = num => String(num).padStart(2,'0');
function stamp(value) {
  const seconds = Math.floor(Math.max(0,value));
  const min = Math.floor(seconds/60);
  return (min >= 60 ? Math.floor(min/60)+':'+pad(min%60) : min) + ':' + pad(seconds%60);
}

export function youtubePage({request,refresh,say}) {
  const loop = $('ytLoop'), help = $('ytGuide');
  const visible = () => document.body.classList.contains('video');
  let video = null, enabled = false, cover = '', received = 0, timer, busy = false;
  function updateTime() {
    clearTimeout(timer);
    if (!visible() || !video?.track || $('deck').hidden) return;
    const {loopA:a,loopB:b,duration:duration=0} = video;
    const passed = video.playing ? ((performance.now()-received)/1000) * (video.rate || 1) : 0;
    let pos = (video.position || 0) + passed;
    if (Number.isFinite(a) && b > a && pos >= b) pos = a + (pos-a) % (b-a);
    if (duration) pos = Math.min(pos,duration);
    $('ytElapsed').textContent = stamp(pos);
    $('ytLength').textContent = duration ? stamp(duration) : '실시간';
    $('ytProgress').max = duration || 1;
    $('ytProgress').value = duration ? pos : 0;
    if (video.playing && !document.hidden) timer = setTimeout(updateTime,500);
  }
  function drawLoop() {
    const {loopA:a,loopB:b,duration} = video || {};
    const started = Number.isFinite(a);
    const repeating = started && Number.isFinite(b) && b > a;
    loop.dataset.video = repeating ? 'yt-loop-off' : started ? 'yt-loop-b' : 'yt-loop-a';
    loop.classList.toggle('repeating',repeating);
    loop.classList.toggle('waiting',started && !repeating);
    $('ytLoopLabel').textContent = repeating ? '반복 해제' : started ? 'B 지점 설정' : '구간 반복';
    $('ytLoopHint').textContent = repeating ? stamp(a)+' – '+stamp(b) : started ? 'A  '+stamp(a) : 'A 지점 설정';
    $('ytCancel').hidden = !started || repeating;
    $('ytA').hidden = !started || !duration;
    $('ytB').hidden = $('ytRange').hidden = !repeating || !duration;
    if (started && duration) {
      $('ytA').style.left = $('ytRange').style.left = (100*a/duration) + '%';
      if (repeating) {
        $('ytB').style.left = (100*b/duration) + '%';
        $('ytRange').style.width = (100*(b-a)/duration) + '%';
      }
    }
  }
  function draw(data) {
    enabled = !!data.youtube;
    video = data.video;
    received = performance.now();
    const track = video?.track;
    const denied = !enabled || video?.ok === false;
    const running = !!video?.playing;
    const url = track?.artwork || '';
    if (url !== cover) {
      cover = url;
      const image = $('ytImage');
      image.hidden = true;
      image.onload = () => { if (image.src === cover) image.hidden = false; };
      image.onerror = () => { image.hidden = true; };
      if (url) image.src = url;
      else image.removeAttribute('src');
    }
    document.querySelector('.yt-panel').classList.toggle('empty',!track);
    $('ytTitle').textContent = track?.title || (denied ? 'Safari 연결이 필요해요' : '재생할 영상을 골라 주세요');
    $('ytArtist').textContent = track ? track.artist || 'YouTube' :
      denied ? video?.message || '맥 연결 화면에서 Safari 유튜브 연결을 켜세요.' : '맥 Safari에서 영상을 열면 여기에 표시됩니다.';
    $('ytState').textContent = track ? running ? '재생 중' : '일시 정지' : '';
    $('ytLinks').hidden = !!track;
    $('ytSetup').hidden = !denied;
    $('ytClock').hidden = !track;
    $('ytPlay').classList.toggle('on',running);
    $('ytPlay').querySelector('span').textContent = running ? '일시 정지' : '재생';
    $('ytScreen').setAttribute('aria-pressed',String(!!video?.fullscreen));
    $('ytScreen').querySelector('span').textContent = video?.fullscreen ? '전체화면 종료' : '맥 전체화면';
    $('ytCorners').setAttribute('d', video?.fullscreen ? 'M4 12h8V5m8 0v7h8M4 20h8v7m8 0v-7h8' : 'M12 5H4v7M20 5h8v7M12 27H4v-7m16 7h8v-7');
    $('ytCaptions').setAttribute('aria-pressed',String(!!video?.captions));
    for (const key of rateKeys) key.setAttribute('aria-pressed',String(Number(key.dataset.rate) === (video?.rate || 1)));
    drawLoop();
    updateTime();
    if (!denied && help.open) help.close();
  }
  function guide() {
    if (!help.open) help.showModal();
  }
  $('ytSetup').onclick = guide;
  $('guideOK').onclick = $('closeGuide').onclick = () => help.close();

  async function act(button) {
    if (busy) return;
    if (!enabled || ['yt_automation','yt_javascript'].includes(video?.code)) return guide();
    if (!video?.track) return say(video?.message || '맥 Safari에서 유튜브 영상을 열어 주세요.',3500);
    const action = button.dataset.video;
    const value = button.dataset.rate ? Number(button.dataset.rate) : undefined;
    busy = true;
    button.classList.add('pressed');
    try {
      const response = await request('action',{action,value},13500);
      if (!response) return;
      if (!response.ok) {
        say(response.message || '맥에서 유튜브 연결을 확인해 주세요.',5000);
        return;
      }
      if (response.track && visible()) draw({youtube:true, video:response});
      if (response.message) say(response.message,2600);
      else if (action === 'yt-loop-a') say('끝낼 위치에서 B 지점 설정을 누르세요.',3000);
      else if (action === 'yt-loop-b') say('A–B 구간 반복을 시작했어요.');
      else if (action === 'yt-loop-off') say('구간 반복을 해제했어요.');
    } catch { say('맥과 연결할 수 없어요. Wi-Fi를 확인해 주세요.',4000); }
    finally {
      busy = false;
      button.classList.remove('pressed');
      if (!$('deck').hidden) setTimeout(refresh,180);
    }
  }
  for (const button of document.querySelectorAll('[data-video]')) button.onclick = () => act(button);
  return {visible,draw};
}
