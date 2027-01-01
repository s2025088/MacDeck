import { actionsFor, colors, defaultLayout, glyph, icons, tint } from './catalog.mjs';

const $ = id => document.getElementById(id);
const main = document.querySelector('main');
const footer = document.querySelector('footer');
const buttons = ['home','spotify','youtube','screen'];
const defaults = defaultLayout();
const emptyKey = () => ({tap:'',hold:'',label:'',icon:'auto',color:'auto'});
const history = [];
let data, layout, original, actions, moving, busy = false;
let pageIndex = 0, slot = 0;
const page = () => layout.pages[pageIndex];
const key = () => page().buttons[slot];
const dirty = () => !!layout && JSON.stringify(layout) !== original;
const elem = (tag, text) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
};
function symbol(icon) {
  // Only catalog paths are markup. All user-provided strings use textContent.
  const temp = document.createElement('template');
  temp.innerHTML = glyph(icon);
  return temp.content.firstElementChild;
}
function focusPage(index, position = 0) {
  pageIndex = index;
  slot = position;
  render();
}
function message(text, kind = '') {
  $('status').textContent = text;
  $('status').className = kind;
}
function update(text, kind) {
  const changed = dirty();
  $('save').disabled = !changed || busy;
  $('undo').disabled = !history.length;
  message(text || (changed ? '저장하지 않은 변경 사항' : '저장됨'), kind);
}
function record() {
  history.push({ layout:structuredClone(layout), pageIndex, slot });
  if (history.length > 40) history.shift();
}
$('undo').onclick = () => {
  const undo = history.pop();
  if (!undo) return;
  layout = undo.layout;
  focusPage(undo.pageIndex,undo.slot);
};
function question(title, prompt, yes, name) {
  const dialog = $('question');
  const input = $('name');
  $('qTitle').textContent = title;
  $('prompt').textContent = prompt;
  $('confirm').textContent = yes;
  input.hidden = name === undefined;
  input.value = name ?? '';
  input.oninput = () => { $('confirm').disabled = !input.value.trim(); };
  $('confirm').disabled = false;
  return new Promise(resolve => {
    $('answer').onsubmit = e => {
      e.preventDefault();
      if (input.hidden || input.value.trim()) dialog.close('ok');
    };
    $('cancel').onclick = () => dialog.close('cancel');
    dialog.onclose = () => resolve(dialog.returnValue === 'ok' ? input.hidden ? true : input.value.trim() : null);
    dialog.returnValue = '';
    dialog.showModal();
    if (!input.hidden) input.select();
    else $('cancel').focus();
  });
}
async function request(path, body) {
  let response, result;
  try {
    response = await fetch('/mac/' + path, {
      cache:'no-store', signal:AbortSignal.timeout(20000),
      ...(body && { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) })
    });
    result = await response.json();
  } catch { throw new Error('맥 서버에 연결할 수 없어요. 연결을 확인하고 다시 시도하세요.'); }
  if (!response.ok || !result.ok) throw new Error(result.message || '요청을 처리하지 못했어요.');
  return result;
}
function lock(value) {
  busy = value;
  main.inert = footer.inert = $('toolbar').inert = value;
}
async function sync(path = 'layout', body) {
  lock(true);
  $('loading').hidden = true;
  message(!body ? '불러오는 중…' : path === 'restore' ? '복원 중…' : '저장 중…');
  try {
    data = await request(path, body);
    layout = data.layout;
    original = JSON.stringify(layout);
    history.length = 0;
    main.hidden = footer.hidden = false;
    if (!body || path === 'restore') pageIndex = slot = 0;
    render();
    update(path === 'restore' ? '백업을 복원했어요.' : body ? '덱에 저장했어요.' : '저장됨', 'success');
    return true;
  } catch (error) {
    message(error.message, 'error');
    $('loading').hidden = !!layout;
    return false;
  } finally {
    lock(false);
    $('toolbar').inert = !layout;
  }
}
function save() {
  for (const [i,p] of layout.pages.entries()) {
    const missing = p.buttons.findIndex(item => item && !item.tap && !item.hold);
    if (missing >= 0) {
      focusPage(i, missing);
      message('동작을 지정하거나 버튼을 비워 주세요.', 'error');
      $('tap').focus();
      return false;
    }
  }
  return sync('layout',{layout,revision:data.revision});
}
$('reload').onclick = () => sync();
$('save').onclick = save;
window.addEventListener('beforeunload', event => {
  if (dirty() || (busy && layout)) {
    event.preventDefault();
    event.returnValue = '';
  }
});
window.addEventListener('keydown', event => {
  if (busy || !layout || document.querySelector('dialog[open]')) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    if (dirty()) save();
  }
});
$('backup').onclick = async () => {
  const changed = dirty();
  if (!await question('덱 백업', '페이지와 설정, 앱 목록, 문구 원문, 플레이리스트를 JSON 파일로 내려받아요. PIN과 권한은 포함되지 않아요. 파일은 개인 공간에 보관하세요.' +
    (changed ? ' 현재 편집 내용도 먼저 저장합니다.' : ''), changed ? '저장 후 백업' : '다운로드')) return;
  if (changed && !await save()) return;
  lock(true);
  try {
    const backup = await request('backup');
    const link = elem('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(backup,null,2)], {type:'application/json'}));
    link.download = 'Mac-Deck-' + new Date().toISOString().slice(0,10) + '.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href),60000);
    message('백업 파일 다운로드를 요청했어요.', 'success');
  } catch (error) { message(error.message, 'error'); }
  finally { lock(false); }
};
$('restore').onclick = () => $('file').click();
$('file').onchange = async () => {
  const file = $('file').files[0];
  $('file').value = '';
  if (!file || busy) return;
  let backup;
  try {
    if (file.size > 512 * 1024) throw new Error();
    backup = JSON.parse(await file.text());
    if (backup?.format !== 'macdeck' || backup.version !== 1 ||
        !Array.isArray(backup.layout?.pages) || !Array.isArray(backup.favorites?.phrases) ||
        !Array.isArray(backup.favorites?.selected) || !Array.isArray(backup.playlists)) throw new Error();
  } catch {
    message('올바른 Mac Deck 백업 JSON 파일을 선택하세요.', 'error');
    return;
  }
  const summary = ['페이지 ' + backup.layout.pages.length + '개', '앱 ' + backup.favorites.selected.length + '개',
    '문구 ' + backup.favorites.phrases.length + '개', '플레이리스트 ' + backup.playlists.length + '개'].join(' · ');
  if (await question('백업을 복원할까요?', summary + '. 현재 설정과 저장하지 않은 변경 사항을 덮어씁니다. 신뢰할 수 있는 백업만 복원하세요.', '복원하기')) {
    await sync('restore',{backup,revision:data.revision});
  }
};

function drawPages() {
  $('pages').replaceChildren(...layout.pages.map((p, index) => {
    const button = elem('button');
    button.title = p.title;
    button.append(symbol(buttons[index] || 'page'),elem('span',p.title));
    if (index === pageIndex) button.setAttribute('aria-current','page');
    button.onclick = () => focusPage(index);
    makeTarget(button,index);
    return button;
  }));
  const current = $('pages').children[pageIndex];
  const offset = current.getBoundingClientRect().top - $('pages').getBoundingClientRect().top;
  if (offset < 0 || offset + current.offsetHeight > $('pages').clientHeight)
    $('pages').scrollTop += offset - 5;
  $('pageCount').textContent = layout.pages.length + ' / 16';
  $('addPage').disabled = layout.pages.length >= 16;
  $('rename').firstElementChild.textContent = page().title;
  $('resetPage').hidden = pageIndex >= 4;
  $('deletePage').hidden = pageIndex < 4;
  $('customTip').hidden = layout.pages.length === 4;
  $('nav').replaceChildren(...layout.pages.slice(0,4).map((p,index) => {
    const button = elem('button');
    button.append(symbol(buttons[index]),elem('span',p.title));
    button.title = p.title;
    if (pageIndex === index) button.setAttribute('aria-current','page');
    button.onclick = () => focusPage(index);
    return button;
  }));
  const full = elem('button');
  full.disabled = true;
  full.append(symbol('fullscreen'),elem('span','전체화면'));
  $('nav').append(full);
}
$('addPage').onclick = async () => {
  const title = await question('페이지 추가','새 페이지에 버튼 10개를 배치할 수 있어요. 이름은 12자까지 입력하세요.','추가','새 페이지 ' + (layout.pages.length - 3));
  if (!title) return;
  record();
  const id = 'p-' + crypto.randomUUID().slice(0,8);
  layout.pages.push({id,title,buttons:Array(10).fill(null)});
  focusPage(layout.pages.length - 1);
};
$('rename').onclick = async () => {
  const title = await question('페이지 이름 수정','탭에 표시할 이름을 12자 이내로 입력하세요.','변경',page().title);
  if (title && title !== page().title) {
    record();
    page().title = title;
    render();
  }
};
$('deletePage').onclick = async () => {
  if (pageIndex < 4 || !await question('‘' + page().title + '’ 페이지 삭제','이 페이지로 이동하는 동작과 자동 전환 규칙도 함께 삭제돼요.','삭제')) return;
  record();
  const id = page().id;
  layout.pages.splice(pageIndex,1);
  layout.rules = layout.rules.filter(r => r.page !== id);
  for (const p of layout.pages) {
    p.buttons = p.buttons.map(item => {
      if (!item) return null;
      if (item.tap === 'page:' + id) item.tap = '';
      if (item.hold === 'page:' + id) item.hold = '';
      return item.tap || item.hold ? item : null;
    });
  }
  focusPage(pageIndex - 1);
};
$('resetPage').onclick = async () => {
  if (pageIndex >= 4 || !await question('기본 배치로 복원','이 페이지의 버튼을 기본 상태로 되돌릴까요? 페이지 이름은 유지돼요.','복원')) return;
  record();
  page().buttons = structuredClone(defaults.pages[pageIndex].buttons);
  render();
};
$('defaults').onclick = async () => {
  if (!await question('덱 기본값 복원','추가 페이지를 지우고 버튼, 자동 전환 규칙, 대기 시간을 처음 상태로 되돌려요. 저장하기 전까지 실행을 취소할 수 있어요.','기본값 복원')) return;
  record();
  layout = defaultLayout();
  layout.rules = layout.rules.filter(rule => rule.app === '@youtube' || data.apps.some(a => a.id === rule.app));
  focusPage(0);
};

function exchange(index, position, source) {
  const target = layout.pages[index];
  if (index === pageIndex && position === source) return;
  if (position === -1) return message('이 페이지에 빈칸이 없어요.', 'error');
  record();
  const from = page().buttons;
  [from[source],target.buttons[position]] = [target.buttons[position],from[source]];
  focusPage(index,position);
  $('grid').querySelector('[aria-pressed=true]').focus({preventScroll:true});
}
function makeTarget(node, index, position) {
  node.ondragover = event => {
    if (!moving || (index === pageIndex && position === undefined)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    node.classList.add('target');
  };
  node.ondragleave = () => node.classList.remove('target');
  node.ondrop = event => {
    event.preventDefault();
    node.classList.remove('target');
    if (!moving || (index === pageIndex && position === undefined)) return;
    const source = moving.slot;
    moving = null;
    exchange(index,position ?? layout.pages[index].buttons.indexOf(null),source);
  };
}
function renderSlot(node, item, index) {
  node.replaceChildren();
  node.setAttribute('aria-pressed',String(index === slot));
  node.draggable = !!item;
  node.classList.toggle('empty',!item);
  const action = actions.get(item?.tap || item?.hold);
  const label = item?.label || action?.label || (item ? '동작 선택' : '빈칸');
  node.setAttribute('aria-label', (index+1) + '번 ' + label);
  node.title = label + (item?.hold ? ' · 길게 누르면 ' + (actions.get(item.hold)?.label || '미등록 동작') : '');
  if (!item) return;
  const icon = item.icon === 'auto' ? action?.icon || 'grid' : item.icon;
  node.style.setProperty('--tone', tint(item.color === 'auto' ? icon : item.color));
  node.append(symbol(icon),elem('span',label));
  if (item.hold) {
    const hold = symbol('clock');
    hold.classList.add('hold');
    node.append(hold);
  }
}
function drawGrid() {
  const grid = $('grid');
  grid.replaceChildren();
  grid.classList.toggle('controls',pageIndex === 3);
  if (pageIndex < 4) {
    const fixed = elem('div');
    fixed.className = 'fixed';
    if (pageIndex === 3) {
      fixed.classList.add('sound');
      fixed.append('맥 음량',elem('i'),elem('small','출력 기기 · 음소거'));
    } else {
      const record = elem('div');
      record.className = 'vinyl';
      const text = elem('div');
      text.append(elem('small', ['Spotify','Spotify','YouTube'][pageIndex]),
        elem('strong', ['지금 재생 중','재생 정보 · 음량','재생 정보 · 속도'][pageIndex]));
      fixed.append(pageIndex === 2 ? symbol('youtube') : record,text);
    }
    grid.append(fixed);
  }
  page().buttons.forEach((item,index) => {
    const node = elem('button');
    node.className = 'slot';
    if (pageIndex === 3 && [2,3,8,9].includes(index)) node.classList.add('short');
    renderSlot(node,item,index);
    node.onclick = () => {
      grid.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed','false');
      slot = index;
      node.setAttribute('aria-pressed','true');
      drawInspector();
    };
    node.ondragstart = event => {
      moving = { slot:index };
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain',String(index + 1));
      node.classList.add('dragging');
    };
    node.ondragend = () => {
      moving = null;
      node.classList.remove('dragging');
      document.querySelectorAll('.target').forEach(n => n.classList.remove('target'));
    };
    node.onkeydown = event => {
      if (!event.altKey || !['ArrowRight','ArrowLeft'].includes(event.key)) return;
      event.preventDefault();
      const dest = index + (event.key === 'ArrowRight' ? 1 : -1);
      if (dest < 0 || dest >= page().buttons.length) return;
      exchange(pageIndex,dest,index);
    };
    makeTarget(node,pageIndex,index);
    grid.append(node);
  });
}

function actionMenu(field) {
  const groups = new Map();
  const select = $(field);
  select.replaceChildren(new Option('동작 없음',''));
  for (const item of actions.values()) {
    if (field === 'tap' && item.id === 'finish') continue;
    if (!groups.has(item.group)) {
      const group = elem('optgroup');
      group.label = item.group;
      groups.set(item.group,group);
      select.append(group);
    }
    const prefix = ['Spotify','YouTube','페이지 이동'].includes(item.group) ? item.group + ' · ' : '';
    groups.get(item.group).append(new Option(prefix + item.label,item.id));
  }
  const value = key()?.[field] || '';
  if (value && !actions.has(value)) select.append(new Option('등록 해제됨 · 다시 선택',value));
  select.value = value;
}
function drawInspector() {
  const item = key() || emptyKey();
  $('index').textContent = (slot+1) + '번';
  $('label').value = item.label;
  $('label').placeholder = actions.get(item.tap || item.hold)?.label || '동작 이름 사용';
  actionMenu('tap');
  actionMenu('hold');
  $('finishNote').hidden = item.hold !== 'finish';
  for (const field of ['color','icon']) {
    const palette = $(field + 's');
    for (const button of palette.children)
      button.setAttribute('aria-pressed',String(button.dataset.id === item[field]));
    $(field + 'Name').textContent = (field === 'color' ? colors : icons)[item[field]];
  }
  const active = $('icons').querySelector('[aria-pressed=true]');
  if (active) {
    const offset = active.getBoundingClientRect().top - $('icons').getBoundingClientRect().top;
    if (offset < 0 || offset + active.offsetHeight > $('icons').clientHeight) $('icons').scrollTop += offset - 4;
  }
  $('clearButton').disabled = !key();
  $('resetButton').hidden = pageIndex > 3;
  $('resetButton').disabled = pageIndex > 3 ||
    JSON.stringify(key()) === JSON.stringify(defaults.pages[pageIndex].buttons[slot]);
}
function edit(field, value) {
  const item = key() || emptyKey();
  if (item[field] === value) return;
  if (field !== 'label' || !editingLabel) record();
  editingLabel = field === 'label';
  item[field] = value;
  page().buttons[slot] = item.tap || item.hold || item.label || item.color !== 'auto' || item.icon !== 'auto' ? item : null;
  renderSlot($('grid').querySelector('[aria-pressed=true]'),key(),slot);
  if (field !== 'label') drawInspector();
  else {
    $('clearButton').disabled = !key();
    $('resetButton').disabled = false;
  }
  update();
}
let editingLabel = false;
$('label').oninput = event => edit('label',event.target.value);
$('label').onblur = () => { editingLabel = false; };
for (const field of ['tap','hold']) $(field).onchange = event => edit(field,event.target.value);
for (const [field, values] of [['icon',icons],['color',colors]]) {
  for (const [id, title] of Object.entries(values)) {
    const button = elem('button');
    button.dataset.id = id;
    button.title = title;
    button.setAttribute('aria-label', title);
    if (field === 'icon') button.append(id === 'auto' ? 'A' : symbol(id));
    else button.style.setProperty('--tone',tint(id));
    button.onclick = () => edit(field,id);
    $(field + 's').append(button);
  }
}
$('clearButton').onclick = () => {
  record();
  page().buttons[slot] = null;
  render();
};
$('resetButton').onclick = () => {
  record();
  page().buttons[slot] = structuredClone(defaults.pages[pageIndex].buttons[slot]);
  render();
};

$('idle').onchange = () => {
  record();
  layout.idle = Number($('idle').value);
  update();
};
$('auto').onchange = () => {
  record();
  layout.auto = $('auto').checked;
  update();
};
function pageOptions(select, value) {
  select.replaceChildren(...layout.pages.map(p => new Option(p.title,p.id)));
  select.value = value;
}
function drawRules() {
  const names = new Map([['@youtube','Safari · 활성 유튜브 탭'], ...data.apps.map(app => [app.id,app.name])]);
  const choices = [...names].filter(([id]) => !layout.rules.some(r => r.app === id));
  $('app').replaceChildren(new Option('앱 선택',''), ...choices.map(([id,name]) => new Option(name,id)));
  pageOptions($('target'),page().id);
  const max = layout.rules.length >= 24;
  $('app').disabled = $('target').disabled = max;
  $('addRule').disabled = true;
  $('ruleCount').textContent = layout.rules.length;
  $('ruleHint').textContent = max ? '규칙은 최대 24개까지 추가할 수 있어요.' :
    layout.auto ? '자동 전환이 켜져 있어요. 완료 후 덱을 저장하세요.' : '자동 전환이 꺼져 있어요. 왼쪽에서 앱별 자동 전환을 켜세요.';
  const rows = layout.rules.map((item, i) => {
    const row = elem('div');
    row.className = 'rule';
    const name = names.get(item.app) || item.app;
    const label = elem('span',name);
    label.title = item.app;
    const target = elem('select');
    pageOptions(target,item.page);
    target.setAttribute('aria-label',name + ' 전환 페이지');
    target.onchange = () => {
      record();
      item.page = target.value;
      update();
    };
    const remove = elem('button','삭제');
    remove.setAttribute('aria-label',name + ' 규칙 삭제');
    remove.onclick = () => {
      record();
      layout.rules.splice(i,1);
      drawRules();
      update();
    };
    row.append(label,target,remove);
    return row;
  });
  $('ruleRows').replaceChildren(...rows);
}
$('app').onchange = () => { $('addRule').disabled = !$('app').value; };
$('addRule').onclick = () => {
  if (!$('app').value || layout.rules.length >= 24) return;
  record();
  layout.rules.push({app:$('app').value,page:$('target').value});
  drawRules();
  $('ruleRows').scrollTop = $('ruleRows').scrollHeight;
  update();
};
$('rules').onclick = () => {
  drawRules();
  $('ruleEditor').showModal();
};
$('endRules').onclick = $('doneRules').onclick = () => $('ruleEditor').close();

function render() {
  const catalog = actionsFor({
    apps:data.apps.filter(app => app.selected), phrases:data.phrases, playlists:data.playlists, pages:layout.pages
  });
  actions = new Map(catalog.map(action => [action.id,action]));
  $('idle').value = layout.idle;
  $('auto').checked = layout.auto;
  $('ruleCount').textContent = layout.rules.length;
  drawPages();
  drawGrid();
  drawInspector();
  update();
}
function clock() {
  const now = new Date();
  $('time').textContent = String(now.getHours()).padStart(2,'0') + ':' + String(now.getMinutes()).padStart(2,'0');
  setTimeout(clock,60010 - Date.now() % 60000);
}
clock();
sync();
