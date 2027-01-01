const $ = id => document.getElementById(id);
const lost = '맥과 연결할 수 없어요. Wi-Fi를 확인해 주세요.';

export function controlPage({request,refresh,say}) {
  const sheet=$('controlSheet'), rows=$('sheetRows'), volume=$('sysVolume');
  const visible=()=>document.body.classList.contains('controls');
  let state, dragging=false, busy=false, errorText='', view=0;

  function show(title, text='') {
    view++;
    $('sheetTitle').textContent=title;
    $('sheetText').textContent=text;
    rows.replaceChildren();
    if (!sheet.open) sheet.showModal();
    sheet.scrollTop=0;
    return view;
  }
  function button(label, handler, style='', parent=rows) {
    const element=document.createElement('button');
    element.textContent=label;
    element.className=style;
    element.onclick=()=>handler(element);
    parent.append(element);
    return element;
  }
  function confirm(title,text,action,label,params={}) {
    show(title,text);
    button(label,b=>act(b,action,params),'caution');
    button('취소',()=>sheet.close());
  }
  $('sheetClose').onclick=()=>sheet.close();
  sheet.addEventListener('click',event=>{
    if(event.target!==sheet) return;
    const r=sheet.getBoundingClientRect();
    if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom) sheet.close();
  });

  function paint(value) {
    const ready=Number.isFinite(value);
    volume.value=ready ? value : 0;
    volume.disabled=!ready;
    volume.style.setProperty('--level',volume.value+'%');
    $('sysLevel').textContent=ready ? value+'%' : '—';
  }
  function draw(data) {
    if (!data.ok) {
      if (data.message && data.message!==errorText) say(data.message,4600);
      errorText=data.message;
      return;
    }
    state=data;
    if (!dragging&&!busy) paint(data.volume);
    $('sysMute').disabled=typeof data.muted!=='boolean';
    $('sysMute').setAttribute('aria-pressed',String(!!data.muted));
    $('sysMute').querySelector('span').textContent=data.muted?'해제':'음소거';
    $('soundWaves').setAttribute('d',data.muted?'M23 12l7 8m0-8-7 8':'M22 11q4 5 0 10m4-14q7 9 0 18');
    $('deviceName').textContent=data.output||'출력 기기';
    $('sysDark').setAttribute('aria-pressed',String(!!data.dark));
    $('sysRecord').classList.toggle('recording',!!data.recording);
    $('sysRecord').querySelector('span').textContent=data.recording?'녹화 중지':'화면 녹화';
    if(data.recordingError && errorText!==data.recordingError) say(data.recordingError,5000);
    errorText=data.recordingError||'';
  }
  async function act(element,action,params={}) {
    if (busy || $('deck').hidden) return;
    busy=true;
    if(sheet.open) sheet.close();
    element.classList.add('pressed');
    const slow=setTimeout(()=>say(action==='sys-dark'?'맥에서 System Events 제어 요청을 확인해 주세요.':'맥에서 처리 중이에요.',5000),1300);
    try {
      const result=await request('action',{action,...params},action==='sys-dark'?93000:15000);
      if (!result) return;
      if(!result.ok) say(result.message||'맥에서 권한 설정을 확인해 주세요.',5200);
      else {
        if(result.message) say(result.message,action==='sys-record'?4200:2200);
        if(action==='mac-volume') paint(params.value);
      }
    } catch {
      say(action==='sys-sleep'?'맥이 잠자기에 들어가면 연결이 잠시 끊겨요.':lost,3800);
    } finally {
      busy=false;
      clearTimeout(slow);
      element.classList.remove('pressed');
      if (!$('deck').hidden) setTimeout(refresh,160);
    }
  }
  volume.onpointerdown=()=>{dragging=true;};
  volume.onpointerup=volume.onpointercancel=volume.onlostpointercapture=()=>{dragging=false;};
  volume.oninput=()=>paint(volume.valueAsNumber);
  volume.onchange=()=>{
    dragging=false;
    act(volume,'mac-volume',{value:volume.valueAsNumber});
  };
  for(const key of document.querySelectorAll('[data-ctl]')) key.onclick=()=>act(key,key.dataset.ctl);
  $('sysOutput').onclick=()=>{
    const outputs=state?.outputs||[];
    show('사운드 출력', outputs.length<2?'다른 스피커나 이어폰을 사용하려면 먼저 맥에 연결해 주세요.':'맥에 연결된 출력 기기를 선택하세요.');
    for(const item of outputs) {
      const choice=button((item.selected?'✓  ':'')+item.name,b=>act(b,'sys-output',{id:item.id}),item.selected?'selected':'');
      choice.disabled=item.selected;
    }
  };
  async function favorites(textOnly) {
    const opened=show(textOnly?'자주 쓰는 문구':'앱 관리','불러오는 중…');
    let data;
    try { data=await request('favorites'); }
    catch { if(view===opened) $('sheetText').textContent=lost; return; }
    if (!data||view!==opened||!sheet.open) return;
    if(textOnly) {
      $('sheetText').textContent=data.phrases?.length?'맥에서 입력칸을 먼저 클릭하세요. 문구는 자동으로 전송되지 않아요.':'맥 연결 화면에서 ‘자주 쓰는 문구’를 눌러 문구를 등록하세요.';
      for(const {label,key} of data.phrases||[]) button(label,b=>act(b,'fav-paste',{key}));
      return;
    }
    $('sheetText').textContent=data.apps?.length?'초록 점은 실행 중인 앱이에요. 등록할 앱은 맥에서 바꿀 수 있어요.':'맥 연결 화면에서 ‘자주 쓰는 앱’을 눌러 앱을 등록하세요.';
    for(const {id,name,running} of data.apps||[]) {
      const row=document.createElement('div'),label=document.createElement('span');
      row.className='sheet-row';
      label.textContent=name;
      label.classList.toggle('running',running);
      row.append(label);
      button(running?'앞으로':'열기',b=>act(b,'fav-open',{id}),'selected',row);
      if (running&&id.toLowerCase()!=='com.apple.finder') {
        button('종료',()=>confirm(name+' 종료','앱에 정상 종료를 요청합니다. 저장 확인 창이 나타나면 맥에서 선택하세요.','fav-quit','종료 요청',{id}),'caution',row);
      }
      rows.append(row);
    }
  }
  $('sysApps').onclick=()=>favorites(false);
  $('sysText').onclick=()=>favorites(true);
  $('sysLock').onclick=()=>confirm('화면을 잠글까요?','앱은 그대로 열어 둡니다. 잠금 해제는 맥에서 하세요.','sys-lock','화면 잠금');
  $('sysSleep').onclick=()=>confirm('맥을 잠자기로 전환할까요?','맥을 깨우면 덱이 다시 연결됩니다.','sys-sleep','잠자기');
  $('sysRecord').onclick=()=>{
    if (state?.recording) {
      show('화면 녹화 중','녹화를 마치면 맥의 동영상 폴더에 저장합니다.');
      button('녹화 중지 및 저장',b=>act(b,'rec-stop'),'action');
      return;
    }
    show('화면 녹화',state?.captureReady?
      '주 화면과 사용 가능한 시스템 소리를 맥의 동영상 폴더에 저장해요. 마이크는 사용하지 않아요.':
      '직접 녹화하려면 맥 연결 화면에서 화면 녹화 권한을 허용하세요. 맥의 기본 도구로 녹화할 수도 있어요.');
    if(state?.captureReady) button('주 화면 녹화 시작',b=>act(b,'rec-start'),'action');
    button('맥 녹화 도구 열기',b=>act(b,'sys-record'));
    button('맥 기본 도구로 시작한 녹화 중지',b=>act(b,'sys-stop-record'));
  };
  // Reuse the same confirmation sheets for actions placed on other pages.
  async function shortcut(element,key,name) {
    if (key.startsWith('fav-quit:')) {
      confirm(name+' 종료','앱에 정상 종료를 요청합니다. 저장 여부는 맥에서 확인하세요.',
        'fav-quit','종료 요청',{id:key.slice(9)});
      return;
    }
    const modal = {'sys-record':'sysRecord','sys-output':'sysOutput','sys-lock':'sysLock',
      'sys-sleep':'sysSleep','sys-apps':'sysApps','sys-text':'sysText'}[key];
    if (modal) {
      if (modal==='sysRecord'||modal==='sysOutput') {
        const latest = await request('controls');
        if (!latest || $('deck').hidden) return;
        if (!latest.ok) return say(latest.message||lost,4400);
        draw(latest);
      }
      return $(modal).onclick();
    }
    if (key.startsWith('fav-open:')) return act(element,'fav-open',{id:key.slice(9)});
    if (key.startsWith('fav-paste:')) return act(element,'fav-paste',{key:key.slice(10)});
    return act(element,key);
  }
  return {visible,draw,shortcut};
}
