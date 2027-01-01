// Shared identifiers and presentation for the editor, the tablet and layout
// validation. Network and native command allowlists remain independent.
export const colors = {auto:'자동',mint:'민트',blue:'블루',violet:'보라',rose:'로즈',gold:'골드',sky:'하늘',green:'초록',peach:'살구'};
const palette={mint:'#73efd6',blue:'#84abff',violet:'#bfaaff',rose:'#ff869e',gold:'#ffda91',sky:'#83e2ff',green:'#72eca1',peach:'#ffaf88'};
export const icons = {
  auto:'자동', grid:'앱', star:'별', heart:'하트', home:'홈', school:'학교', safari:'브라우저',
  music:'음악', youtube:'동영상', spotify:'Spotify', play:'재생', pause:'일시 정지', prev:'이전', next:'다음',
  back:'뒤로', forward:'앞으로', repeat:'반복', shuffle:'셔플', list:'목록', clock:'시계',
  screen:'모니터', fullscreen:'전체화면', sound:'소리', mute:'음소거', text:'문구', left:'왼쪽', right:'오른쪽',
  camera:'카메라', record:'녹화', moon:'달', dark:'화면 모드', lock:'잠금', power:'전원', page:'페이지',
  captions:'자막', speed:'속도', close:'종료', bolt:'번개'
};
const ink={heart:'rose',star:'gold',school:'peach',music:'green',spotify:'green',youtube:'rose',
  play:'mint',pause:'mint',safari:'blue',screen:'sky',text:'mint',left:'sky',right:'sky',camera:'sky',record:'rose',
  moon:'violet',dark:'gold',lock:'violet',power:'rose',close:'rose',page:'blue',clock:'violet',bolt:'gold'};
export function tint(key){return palette[Object.hasOwn(palette,key)?key:ink[key]] || palette.mint;}
const paths={
  grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  star:'M12 2l3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z',
  heart:'M12 21 3.7 13C-2 6.5 6 .1 12 7c6-7 14-.5 8.3 6z',
  home:'M2 11 12 3l10 8M5 9v12h5v-7h4v7h5V9',
  school:'M2 9 12 4l10 5-10 5zM6 12v5q6 5 12 0v-5m4-3v8',
  safari:'M12 2a10 10 0 1 0 .1 0M17 7l-3 7-7 3 3-7zM10 10l4 4',
  music:'M9 17V6l11-3v12M9 7l11-3M9 17a3.4 2.8 0 1 0-6.7 1 3.4 2.8 0 0 0 6.7-1M20 15a3.4 2.8 0 1 0-6.7 1 3.4 2.8 0 0 0 6.7-1',
  youtube:'M6 5h12q4 0 4 4v6q0 4-4 4H6q-4 0-4-4V9q0-4 4-4zM10 9v6l5-3z',
  spotify:'M12 2a10 10 0 1 0 .1 0M6 9q6-2.3 12 1M7 12q5-1.6 10 1M8 15q4-1 8 1',
  play:'M6 4v16l14-8z',pause:'M6 4h3v16H6zM15 4h3v16h-3z',
  prev:'M4 5v14M19 5 6 12l13 7z',next:'M20 5v14M5 5l13 7-13 7z',
  back:'M3 4v6h6M3 10A9 9 0 1 1 5 18M12 8v5l3 2',
  forward:'M21 4v6h-6M21 10A9 9 0 1 0 19 18M12 8v5l-3 2',
  repeat:'M4 11V9q0-3 3-3h14l-3 3m3-3-3-3M20 13v2q0 3-3 3H3l3-3m-3 3 3 3',
  shuffle:'M3 6c9 0 9 12 18 12l-3 3m3-3-3-3M3 18q4 0 7-4m4-5q3-3 7-3l-3 3m3-3-3-3',
  list:'M3 5h18M3 12h14M3 19h10',
  clock:'M12 2a10 10 0 1 0 .1 0M12 6v7l4 2',
  screen:'M4 4h16q2 0 2 2v9q0 2-2 2H4q-2 0-2-2V6q0-2 2-2zM12 17v4m-4 0h8',
  fullscreen:'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
  sound:'M2 9h4l6-5v16l-6-5H2zM16 8q4 4 0 8m3-11q7 7 0 14',
  mute:'M2 9h4l6-5v16l-6-5H2zM16 9l6 6m0-6-6 6',
  text:'M5 3h14q3 0 3 3v9q0 3-3 3h-8l-6 4v-4q-3 0-3-3V6q0-3 3-3zM7 8h10M7 13h6',
  left:'M2 4h20v16H2zM12 4v16M6 8v8m2-8v8',
  right:'M2 4h20v16H2zM12 4v16M16 8v8m2-8v8',
  camera:'M3 7h5l2-3h4l2 3h5q1 0 1 1v11q0 1-1 1H3q-1 0-1-1V8q0-1 1-1zM12 10a3.5 3.5 0 1 0 .1 0',
  record:'M12 2a10 10 0 1 0 .1 0M12 7a5 5 0 1 0 .1 0',
  moon:'M10 3a9.5 9.5 0 1 0 11 11A8.4 8.4 0 0 1 10 3ZM18 3v6m-3-3h6',
  dark:'M12 2a10 10 0 1 0 .1 0M12 2v20M9 6v12M6 9v6',
  lock:'M4 11h16v10H4zM7 11V8a5 5 0 1 1 10 0v3m-5 4v2',
  power:'M7 5a9 9 0 1 0 10 0M12 2v10',
  page:'M8 3h13v13H8zM3 8v13h13',
  captions:'M2 5h20v14H2zM5 12h3m3 0h4m-10 3h6m3 0h5',
  speed:'M4 19a10 10 0 1 1 16 0H4zM12 15l5-7',
  close:'M5 5l14 14M5 19 19 5',bolt:'M14 2 4 14h7l-1 8 10-12h-7z'
};
export function glyph(icon) {
  const path = Object.hasOwn(paths,icon)?paths[icon]:paths.grid;
  return '<svg viewBox="0 0 24 24" aria-hidden="true" stroke="currentColor" stroke-width="1.85" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="'+path+'"/></svg>';
}
export function defaultLayout() {
  const button=(tap,hold='')=>({tap,hold,label:'',color:'auto',icon:'auto'});
  const page=(id,title,keys)=>({id,title,buttons:keys.map(k=>typeof k==='string'?button(k):k)});
  return {
    idle:120,auto:true,rules:[{app:'com.spotify.client',page:'spotify'},{app:'@youtube',page:'youtube'}],
    pages:[
      page('home','홈',['school','safari',button('youtube','page:youtube'),button('spotify','page:spotify'),button('','finish')]),
      page('spotify','스포티파이',['sp-prev','sp-back','sp-toggle','sp-forward','sp-next']),
      page('youtube','유튜브',['yt-loop','yt-back','yt-toggle','yt-forward','yt-next']),
      page('controls','맥 조작',['sys-apps','sys-text','sys-left','sys-right','sys-screenshot','sys-record','sys-focus','sys-dark','sys-lock','sys-sleep'])
    ]
  };
}
export function actionsFor({apps=[],phrases=[],playlists=[],pages=[]}={}) {
  const items=[];
  function add(group,id,label,icon){items.push({group,id,label,icon});}
  function group(name, list) { for(const [id,label,icon] of list) add(name,id,label,icon); }
  group('홈',[
    ['school','창천중학교','school'],['safari','사파리','safari'],['youtube','유튜브 열기','youtube'],
    ['spotify','스포티파이 열기','spotify'],['finish','끝내기','power']
  ]);
  for(const page of pages) add('페이지 이동','page:'+page.id,page.title,{home:'home',spotify:'spotify',youtube:'youtube',controls:'screen'}[page.id]||'page');
  add('페이지 이동','idle','대기 시계','clock');
  add('페이지 이동','fullscreen','덱 전체화면','fullscreen');
  group('Spotify',[
    ['sp-toggle','재생 / 정지','play'],['sp-prev','이전 곡','prev'],['sp-next','다음 곡','next'],
    ['sp-back','15초 뒤로','back'],['sp-forward','15초 앞으로','forward'],['sp-shuffle','셔플','shuffle'],
    ['sp-repeat','반복','repeat']
  ]);
  for(const {key,name} of playlists) add('플레이리스트','sp-playlist:'+key,name,'list');
  group('YouTube',[
    ['yt-toggle','재생 / 정지','play'],['yt-back','10초 뒤로','back'],['yt-forward','10초 앞으로','forward'],
    ['yt-next','다음 영상','next'],['yt-caption','자막','captions'],['yt-fullscreen','맥 전체화면','fullscreen'],
    ['yt-loop','구간 반복','repeat'],['yt-loop-off','반복 해제','repeat'],['yt-subs','구독','youtube'],['yt-later','나중에 보기','clock']
  ]);
  for (const rate of [0.5,0.75,1,1.5,2]) add('YouTube','yt-speed:'+rate,rate+'배속','speed');
  group('맥 조작',[
    ['sys-apps','앱 관리','grid'],['sys-text','자주 쓰는 문구','text'],['sys-left','창 왼쪽','left'],
    ['sys-right','창 오른쪽','right'],['sys-mute','음소거','mute'],['sys-output','출력 기기','sound'],
    ['sys-screenshot','스크린샷','camera'],['sys-record','화면 녹화','record'],['sys-focus','방해금지','moon'],
    ['sys-dark','다크 모드','dark'],['sys-lock','화면 잠금','lock'],['sys-sleep','잠자기','moon']
  ]);
  for (const {id,name} of apps) {
    add('앱 열기','fav-open:'+id,name,'grid');
    if(id.toLowerCase()!=='com.apple.finder') add('앱 종료','fav-quit:'+id,name+' 종료','close');
  }
  for(const {key,label} of phrases) add('문구 입력','fav-paste:'+key,label,'text');
  return items;
}
