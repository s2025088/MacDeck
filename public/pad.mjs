import {actionsFor,defaultLayout,glyph,tint} from './catalog.mjs';
const $ = id=>document.getElementById(id);
const defaults=defaultLayout();
const nav=['home','musicPage','videoPage','controlsPage'];
const startID=()=>location.pathname.slice(1)||'home';
const homeActions=new Set(['school','safari','youtube','spotify','finish','yt-subs','yt-later']);

// Explicit slots leave each built-in player's timeline, options and live
// feedback intact. Customized keys are siblings of the originals.
function slots() {
  return [
    [...document.querySelectorAll('.grid>.key:not(.music-only):not(.video-only)')],
    [...document.querySelectorAll('.grid>.music-only.key')],
    [...document.querySelectorAll('.grid>.video-only.key,.grid>.yt-cycle')],
    [...document.querySelectorAll('#macKeys>.ctl-tile,#macKeys>.ctl-stack>button')]
  ];
}
export function createPad({request,refresh,say,standby,controls,setFullscreenLabel,send,drawPage,locked}) {
  const originals=slots(), grid=document.querySelector('.grid'), menu=$('pageMenu');
  let layout, catalog, current, lastTarget, executing=false, gesture, touch, ignoreClick=0;
  let bindings=new WeakMap(), custom=[], generation=0, lastManual=0;
  const blocked=()=>!!(gesture || touch || executing || locked() || document.querySelector('dialog[open],.pressed'));
  const find=id=>layout?.pages.find(p=>p.id===id);
  const loadLabel=k=>catalog.get(k)?.label || '';
  const primary=k=>k.tap||k.hold;

  function updateKeys(data) {
    for(const {element,button} of custom) {
      if(!button || !element.isConnected)continue;
      const action=primary(button);
      const video=action.startsWith('yt-');
      const player=video?data.video:data;
      let label, icon;
      if((action==='sp-toggle'||action==='yt-toggle') && typeof player?.playing==='boolean') {
        icon=player.playing?'pause':'play';
        label=player.playing?'일시 정지':'재생';
      } else if(action==='yt-loop'&&player) {
        label=Number.isFinite(player.loopB)?'반복 해제':Number.isFinite(player.loopA)?'B 지점 설정':'구간 반복';
      } else if(action==='sys-record'&&typeof data.recording==='boolean') {
        label=data.recording?'녹화 중지':'화면 녹화';
      }
      if(label&&!button.label) element.querySelector('span').textContent=label;
      if(icon&&button.icon==='auto'&&element.dataset.icon!==icon) {
        element.querySelector('svg').outerHTML=glyph(icon);
        element.dataset.icon=icon;
      }
    }
  }

  function bind(element,button) {
    bindings.set(element,button);
    if(!button.hold) return;
    element.classList.add('dual');
    element.title='길게 누르기 · '+loadLabel(button.hold);
    if(element.id==='finish')return;
    const tag=document.createElement('small');
    tag.className='hold-mark';
    tag.textContent=button.hold==='finish'?'1초 · 끝내기':button.tap?'•••':'길게 누르기';
    element.append(tag);
  }
  function tile(button,kind='') {
    const element=document.createElement('button');
    element.className='pad-key '+kind;
    if(!button || !catalog.has(primary(button))) {
      element.disabled=true;
      element.classList.add('empty');
      element.setAttribute('aria-label','빈 버튼');
      return element;
    }
    const def=catalog.get(primary(button));
    const icon=button.icon==='auto'?def.icon:button.icon;
    element.dataset.icon=icon;
    element.style.setProperty('--tint',tint(button.color==='auto'?icon:button.color));
    element.innerHTML=glyph(icon)+'<span></span>';
    element.querySelector('span').textContent=button.label||def.label;
    custom.push({element,button});
    bind(element,button);
    return element;
  }

  function install(data) {
    const previous=layout;
    layout=data.layout;
    catalog=new Map(actionsFor({...data,pages:layout.pages}).map(item=>[item.id,item]));
    bindings=new WeakMap();
    custom=[];
    for(const elem of grid.querySelectorAll('.pad-key,.hold-mark'))elem.remove();
    originals.forEach((row,i)=>{
      const page=layout.pages[i];
      const navButton=$(nav[i]);
      navButton.lastChild.textContent=page.title;
      navButton.title=page.title;
      row.forEach((original,j)=>{
        const key=page.buttons[j], def=defaults.pages[i].buttons[j];
        const same=key && def.tap===key.tap && def.hold===key.hold && !key.label &&
          key.color==='auto' && key.icon==='auto';
        original.classList.remove('dual');
        original.removeAttribute('title');
        original.classList.toggle('overridden',!same);
        if(!same) {
          const kind=i===3?(original.closest('.ctl-stack')?'compact':'ctl-tile'):
            ['key','key music-only','key video-only'][i];
          const element=tile(key,kind);
          if(i===0&&j>=3)element.classList.add('wide-home');
          original.after(element);
        } else if(key.hold)bind(original,key);
      });
    });
    standby.configure(layout.idle);
    select(previous?current:startID(),'apply');
  }

  function select(id,mode='manual') {
    if(!layout)return;
    const page=find(id)||layout.pages[0];
    const index=layout.pages.indexOf(page);
    const extra=index>=4;
    cancel();
    for(const dialog of document.querySelectorAll('dialog[open]'))dialog.close();
    current=page.id;
    for(const [name,match] of Object.entries({music:index===1,video:index===2,controls:index===3,extra}))
      document.body.classList.toggle(name,match);
    nav.forEach((id,i)=>{
      if(i===index)$(id).setAttribute('aria-current','page');
      else $(id).removeAttribute('aria-current');
    });
    $('openPages').querySelector('span').textContent=extra?page.title:'Mac Deck';
    $('openPages').classList.toggle('has-pages',layout.pages.length>4);
    $('openPages').setAttribute('aria-label',page.title+' · 페이지 목록과 대기 시계');
    grid.setAttribute('aria-label',page.title);
    document.title='Mac Deck · '+page.title;
    custom=custom.filter(t=>!$('extraKeys').contains(t.element));
    $('extraKeys').replaceChildren(...(extra?page.buttons.map(k=>tile(k)):[]));
    const path='/'+page.id;
    if(mode==='manual'||mode==='history')lastManual=performance.now();
    if(mode==='manual'&&location.pathname!==path)history.pushState(null,'',path);
    else if(mode==='auto'||!find(id) && location.pathname!=='/')history.replaceState(null,'',path);
    setFullscreenLabel();
    drawPage();
    if(mode!=='apply'&&!$('deck').hidden) refresh();
  }
  nav.forEach((id,i)=>$(id).onclick=()=>select(defaults.pages[i].id));
  window.addEventListener('popstate',()=>select(startID(),'history'));
  $('openPages').onclick=()=>{
    if(!layout)return;
    $('pageList').replaceChildren(...layout.pages.map((page,i)=>{
      const b=document.createElement('button');
      b.innerHTML=glyph(['home','spotify','youtube','screen'][i]||'page')+'<span></span>';
      b.querySelector('span').textContent=page.title;
      if(page.id===current)b.setAttribute('aria-current','page');
      b.onclick=()=>select(page.id);
      return b;
    }));
    menu.showModal();
  };
  $('closePages').onclick=()=>menu.close();
  $('clockNow').onclick=()=>{menu.close();standby.sleep();};

  async function sync() {
    if(standby.active() || (layout && blocked()))return true;
    const run=generation;
    const context=await request('context');
    if(!context||run!==generation)return false;
    if(standby.active() || (layout&&blocked()))return true;
    const initial=!layout;
    if(context.revision!==layout?.revision || initial) {
      const data=await request('layout');
      if(!data || run!==generation)return false;
      if(standby.active() || (layout&&blocked()))return true;
      if(!data.ok) throw Error('Layout unavailable');
      install(data);
      if(!initial)say('덱을 업데이트했어요.',1400);
    }
    // A manual selection wins until the focused app changes again.
    const next=context.target;
    if (lastTarget!==next) {
      lastTarget=next;
      if(layout.auto&&find(next)&&next!==current&&(!initial||location.pathname==='/')&&
          (!lastManual || performance.now()-lastManual>650))select(next,'auto');
    }
    return true;
  }
  async function perform(element,key,token) {
    if(!key||!catalog.has(key)||$('deck').hidden||document.hidden||standby.active()||locked()||executing)return;
    if(key==='finish'&&!token)return;
    if(key.startsWith('page:'))return select(key.slice(5));
    if(key==='idle')return standby.sleep();
    if(key==='fullscreen')return $('full').onclick();
    if(homeActions.has(key))return send(element,key,token);
    executing=true;
    element.classList.add('pressed');
    try {
      if(key.startsWith('sys-')||key.startsWith('fav-')) {
        const name=key.startsWith('fav-quit:')?loadLabel('fav-open:'+key.slice(9)):loadLabel(key);
        return await controls.shortcut(element,key,name);
      }
      let [action,arg]=key.split(':');
      const data={action};
      if(action==='yt-speed')data.value=Number(arg);
      if(action==='sp-playlist')data.key=arg;
      if(action==='yt-loop'){
        const status=await request('status');
        if(!status||$('deck').hidden||document.hidden)return;
        const player=status.video;
        data.action=Number.isFinite(player?.loopB)?'yt-loop-off':Number.isFinite(player?.loopA)?'yt-loop-b':'yt-loop-a';
      }
      const res=await request('action',data,action.startsWith('sp-')?93000:15000);
      if (res?.message)say(res.message,res.ok?1900:4800);
      else if(res&&!res.ok)say('맥 연결을 확인해 주세요.',3800);
      else if(res&&action==='sp-playlist')say('플레이리스트를 재생합니다.');
    } catch { say('맥과 연결할 수 없어요. Wi-Fi를 확인해 주세요.',4200); }
    finally {
      executing=false;
      element.classList.remove('pressed');
      if(!$('deck').hidden)setTimeout(refresh,165);
    }
  }

  function endPress() {
    if(!gesture)return;
    clearTimeout(gesture.timer);
    gesture.element.classList.remove('holding','pending');
    if(gesture.element.id==='finish')$('tip').textContent='1초 꾹 누르기';
    gesture=null;
  }
  function cancel(){endPress();touch=null;}
  async function startPress(element,button,pointer) {
    if(gesture||executing||locked())return;
    const g=gesture={element,button,pointer};
    const finish=button.hold==='finish';
    element.classList.add('pending');
    if(element.id==='finish')$('tip').textContent='계속 누르세요';
    let token;
    if(finish){
      try{
        const response=await request('hold',{},3000);
        if(gesture!==g)return;
        if(!response?.ok)throw Error('hold');
        token=response.id;
      }catch{
        if(gesture===g){endPress();say('연결을 확인하고 다시 눌러 주세요.');}
        return;
      }
    }
    const duration=finish?1000:720;
    const at=performance.now()+duration;
    element.style.setProperty('--press-time',duration+'ms');
    element.classList.add('holding');
    function commit() {
      if(gesture!==g)return;
      const remaining=at-performance.now();
      if(remaining>0){g.timer=setTimeout(commit,Math.ceil(remaining));return;}
      cancel();
      ignoreClick=performance.now()+680;
      perform(element,button.hold,token);
    }
    g.timer=setTimeout(commit,duration);
  }
  function release(pointer) {
    const g=gesture;
    if(g?.pointer!==pointer)return;
    endPress();
    if(g.button.tap)perform(g.element,g.button.tap);
    else say(g.button.hold==='finish'?'끝내려면 1초 동안 꾹 눌러 주세요.':'버튼을 길게 눌러 주세요.');
  }

  grid.addEventListener('click',event=>{
    const element=event.target.closest('button');
    const key=bindings.get(element);
    if(!key&&(event.detail===0||performance.now()>=ignoreClick))return;
    event.stopImmediatePropagation();
    event.preventDefault();
    if(!key||performance.now()<ignoreClick)return;
    if(!key.hold||event.detail===0){
      if(key.tap)perform(element,key.tap);
      else say('버튼을 길게 눌러 주세요.');
    }
  },true);
  grid.addEventListener('contextmenu',e=>{if(e.target.closest('.dual'))e.preventDefault();});
  grid.addEventListener('keydown',event=>{
    if(!['Space','Enter'].includes(event.code))return;
    const key=bindings.get(event.target);
    if(!key?.hold)return;
    event.preventDefault();
    if(!event.repeat)startPress(event.target,key,event.code);
  });
  grid.addEventListener('keyup',event=>release(event.code));
  grid.addEventListener('focusout',event=>{if(gesture?.element===event.target)endPress();});
  grid.addEventListener('pointerdown',event=>{
    if(!event.isPrimary){cancel();ignoreClick=performance.now()+680;return;}
    if(event.button!==0||event.target.closest('input')||standby.active())return;
    const element=event.target.closest('button'),key=bindings.get(element);
    touch={x:event.clientX,y:event.clientY,id:event.pointerId,swipe:false};
    ignoreClick=0;
    if(key?.hold){
      event.preventDefault();
      element.setPointerCapture(event.pointerId);
      startPress(element,key,event.pointerId);
    }
  });
  window.addEventListener('pointermove',event=>{
    if(touch?.id!==event.pointerId)return;
    const dx=Math.abs(touch.x-event.clientX),dy=Math.abs(touch.y-event.clientY);
    if(dx>18||dy>18){endPress();touch.swipe=true;}
    if(gesture){
      const r=gesture.element.getBoundingClientRect();
      if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)endPress();
    }
  });
  window.addEventListener('pointerup',event=>{
    if(touch?.id!==event.pointerId)return;
    const dx=event.clientX-touch.x,dy=event.clientY-touch.y,swipe=touch.swipe;
    touch=null;
    if(!swipe)return release(event.pointerId);
    endPress();
    ignoreClick=performance.now()+450;
    if(layout&&Math.abs(dx)>Math.max(62,innerWidth*.09)&&Math.abs(dx)>Math.abs(dy)*1.7) {
      const i=layout.pages.findIndex(p=>p.id===current);
      select(layout.pages[(i+(dx<0?1:-1)+layout.pages.length)%layout.pages.length].id);
    }
  });
  window.addEventListener('pointercancel',cancel);
  grid.addEventListener('lostpointercapture',event=>{if(gesture?.pointer===event.pointerId)cancel();});
  for(const type of ['blur','pagehide'])window.addEventListener(type,cancel);
  document.addEventListener('visibilitychange',cancel);
  return {sync,cancel,blocked,updateKeys, reset(){generation++;cancel();layout=null;lastTarget=null;current=null;}};
}
