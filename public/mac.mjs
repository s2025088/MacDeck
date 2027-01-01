const $ = id => document.getElementById(id);
const post = (path,body={}) => fetch(path, { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(body) }).then(r=>r.json());
let iphone = false, url, asking = false, timer, grantMessage;
let askingCapture = false, captureMessage;
async function update() {
  clearTimeout(timer);
  let data;
  try {
    const res = await fetch('/mac/info', { signal:AbortSignal.timeout(6000) });
    data = await res.json();
  } catch { data = {}; }
  $('state').textContent = data.url ? '연결 준비 완료' : data.pin ? 'Wi-Fi 대기 중' : '서버 연결 끊김';
  $('status').classList.toggle('offline', !data.url);
  $('pin').textContent = data.pin ? data.pin.slice(0,3) + ' ' + data.pin.slice(3) : '··· ···';
  $('reset').disabled = !data.pin;
  const address = data.url ? data.url + (iphone ? 'phone' : '') : null;
  if (address) {
    if (url !== address) $('qr').src = iphone ? '/mac/phone.svg' : '/mac/qr.svg';
    $('url').href = address;
    $('url').textContent = address.replace(/\/$/,'');
  } else {
    $('qr').removeAttribute('src');
    $('url').removeAttribute('href');
    $('url').textContent = '접속 주소 대기 중';
    $('waiting').textContent = data.pin ? '맥을 사설 Wi-Fi에 연결해 주세요.' : 'Mac Deck을 다시 실행해 주세요.';
  }
  url = address;
  $('qr').hidden = $('copy').hidden = !url;
  $('waiting').hidden = !!url;
  $('music').textContent = data.installed === false ? 'Spotify를 사용하려면 맥에 데스크톱 앱을 설치하세요.' :
    '처음 음악을 재생할 때 Spotify 제어를 허용하세요.';
  $('lock').textContent = data.accessibility ? '끝내기는 Safari와 Spotify에만 정상 종료를 요청합니다.' :
    grantMessage || '시스템 설정 → 개인정보 보호 및 보안 → 손쉬운 사용에서 MacDeck을 켜세요.';
  $('grant').disabled = !!data.accessibility || !data.ok || asking;
  $('grant').textContent = data.accessibility ? '손쉬운 사용 허용됨' : asking ? '설정 확인 중' : '손쉬운 사용 권한 요청';
  $('grantCapture').disabled = !!data.captureReady || !data.ok || askingCapture;
  $('grantCapture').textContent = data.captureReady ? '화면 기록 허용됨' : askingCapture ? '설정 확인 중' : '화면 기록 권한 요청';
  $('captureInfo').textContent = data.captureReady ? '탭에서 녹화를 시작하고 멈출 수 있어요.' :
    captureMessage || '권한이 없어도 캡처 도구 막대에서 직접 녹화를 시작할 수 있어요.';
  clearTimeout(timer);
  if (!document.hidden) timer = setTimeout(update, 4000);
}
$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(url);
    $('copy').textContent = '복사됨';
  } catch {
    window.getSelection().selectAllChildren($('url'));
    $('copy').textContent = '⌘C';
  }
  setTimeout(() => $('copy').textContent = '복사', 1800);
};
$('reset').onclick = async () => {
  if (!confirm('연결한 모든 기기에서 로그아웃하고 PIN을 바꿀까요?')) return;
  try { await post('/mac/reset'); } catch { alert('서버 연결을 확인해 주세요.'); }
  await update();
};
$('grant').onclick = async () => {
  asking = true;
  $('grant').disabled = true;
  try { grantMessage = (await post('/mac/access')).message; }
  catch { grantMessage = '맥에서 손쉬운 사용 설정을 확인해 주세요.'; }
  asking = false;
  await update();
};
$('grantCapture').onclick = async () => {
  askingCapture = true;
  $('grantCapture').disabled = true;
  $('grantCapture').textContent = '설정 확인 중';
  try { captureMessage = (await post('/mac/record-access')).message; }
  catch { captureMessage = '맥에서 화면 기록 권한 설정을 확인해 주세요.'; }
  askingCapture = false;
  await update();
};
document.addEventListener('visibilitychange', () => { if (document.hidden) clearTimeout(timer); else update(); });
window.onfocus = () => update();
update();

function selectDevice(phone) {
  iphone = phone;
  $('tablet').setAttribute('aria-pressed',String(!phone));
  $('iphone').setAttribute('aria-pressed',String(phone));
  $('deviceHelp').textContent = phone ? 'Safari에서 홈 화면에 추가 → 웹 앱으로 열기를 켜세요.' : 'Chrome에 직접 입력할 때는 http://부터 쓰세요.';
  $('qr').alt = (phone ? '아이폰' : '갤럭시 탭') + ' 접속 주소 QR 코드';
  update();
}
$('tablet').onclick = () => selectDevice(false);
$('iphone').onclick = () => selectDevice(true);

let youtube = false;
function showYT(enabled) {
  youtube = enabled;
  $('enabled').textContent = enabled ? '켜짐' : '';
  $('ytEnable').textContent = enabled ? '연결 끄기' : 'Safari 연결하기';
}
function showLists(playlists) {
  $('count').textContent = playlists.length ? playlists.length + '개' : '';
  const rows = playlists.map(({name,key})=>{
    const row = document.createElement('div');
    const del = document.createElement('button');
    row.textContent = name;
    del.textContent = '삭제';
    del.onclick = async () => {
      if (!confirm('‘' + name + '’ 바로가기를 덱에서 삭제할까요?')) return;
      try {
        const result = await post('/mac/playlists/remove',{key});
        if (result.ok) showLists(result.playlists);
        $('feedback').textContent = result.message || '덱에서 삭제했어요.';
      } catch { $('feedback').textContent = '서버 연결을 확인하세요.'; }
    };
    row.append(del);
    return row;
  });
  $('saved').replaceChildren(...rows);
}
async function mediaSettings() {
  try {
    const d = await fetch('/mac/media').then(r=>r.json());
    showLists(d.playlists);
    showYT(d.youtube);
  } catch { $('feedback').textContent = $('ytResult').textContent = '서버 연결을 확인하세요.'; }
}
$('addList').onsubmit = async event => {
  event.preventDefault();
  const button = $('addList').querySelector('button');
  button.disabled = true;
  try {
    const result = await post('/mac/playlists/add',{name:$('nickname').value.trim(),link:$('link').value.trim(),track:$('first').value.trim()});
    $('feedback').textContent = result.message || '탭의 스포티파이 → 플레이리스트에서 선택하세요.';
    if (result.ok) {
      showLists(result.playlists);
      $('addList').reset();
    }
  } catch { $('feedback').textContent = '서버 연결을 확인하세요.'; }
  finally { button.disabled = false; }
};
$('ytEnable').onclick = async () => {
  $('ytEnable').disabled = true;
  $('ytResult').textContent = youtube ? '' : '맥에 나타나는 권한 요청을 확인해 주세요.';
  try {
    const result = await post('/mac/youtube',{enabled:!youtube});
    $('ytResult').textContent = result.message;
    showYT(result.youtube);
  } catch { $('ytResult').textContent = '서버 연결을 확인하세요.'; }
  finally { $('ytEnable').disabled = false; }
};
for (const element of document.querySelectorAll('.close')) element.onclick = () => element.closest('dialog').close();
$('openMusic').onclick = () => { mediaSettings(); $('registration').showModal(); };
$('openYoutube').onclick = () => { mediaSettings(); $('youtubeLink').showModal(); };
mediaSettings();
