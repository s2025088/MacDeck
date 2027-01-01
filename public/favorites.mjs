const $ = id => document.getElementById(id);
const dialog = $('favorites');
const limit = 12;
let apps, selected, phrases, original;
let page = 'apps', phase = 'loading', generation = 0;

// Both lists are saved together. The local editor never sends a phrase key or an app path.
function draft() {
  return { selected, phrases };
}

function status(text = '', error = false) {
  $('favStatus').textContent = text;
  $('favStatus').classList.toggle('error', error);
}

function dirty() {
  return phase === 'ready' && JSON.stringify(draft()) !== original;
}

function update() {
  const loading = phase === 'loading', failed = phase === 'failed', saving = phase === 'saving';
  const ready = !loading && !failed;
  $('favLoading').hidden = ready;
  $('favLoading').textContent = failed ? '목록을 불러오지 못했어요.' : '목록을 불러오는 중…';
  $('appsPanel').hidden = !ready || page !== 'apps';
  $('phrasesPanel').hidden = !ready || page !== 'phrases';
  $('favApps').setAttribute('aria-pressed', String(page === 'apps'));
  $('favPhrases').setAttribute('aria-pressed', String(page === 'phrases'));
  $('appTotal').textContent = ready ? selected.length + '/' + limit : '';
  $('phraseTotal').textContent = ready ? phrases.length + '/' + limit : '';
  $('addPhrase').disabled = !ready || phrases.length >= limit;
  $('favClose').disabled = saving;
  $('appsPanel').inert = $('phrasesPanel').inert = saving;
  $('favSave').disabled = !failed && !dirty();
  $('favSave').textContent = failed ? '다시 시도' : saving ? '저장 중…' : '저장하기';
}

function selectPage(next) {
  page = next;
  update();
}

function empty(text) {
  const p = document.createElement('p');
  p.className = 'fav-empty';
  p.textContent = text;
  return p;
}

function drawSelection() {
  const rows = selected.map(id => {
    const button = document.createElement('button');
    const name = apps.get(id)?.name || id;
    button.title = id;
    button.setAttribute('aria-label', name + ' 선택 해제');
    const label = document.createElement('span');
    label.textContent = name;
    button.append(label, '×');
    button.onclick = () => {
      selected = selected.filter(value => value !== id);
      drawSelection();
      status();
      $('appSearch').focus();
    };
    return button;
  });
  $('selectedApps').replaceChildren(...(rows.length ? rows : [empty('등록할 앱을 선택하세요.')]));
  for (const input of $('availableApps').querySelectorAll('input')) {
    input.checked = selected.includes(input.value);
    input.disabled = !input.checked && selected.length >= limit;
  }
  update();
}

function drawApps() {
  const term = $('appSearch').value.trim().toLowerCase();
  const rows = [];
  for (const { id, name, running } of apps.values()) {
    if (!(name + ' ' + id).toLowerCase().includes(term)) continue;
    const label = document.createElement('label');
    label.title = id;
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.value = id;
    check.onchange = () => {
      if (check.checked) selected.push(id);
      else selected = selected.filter(value => value !== id);
      status();
      drawSelection();
    };
    const text = document.createElement('span');
    text.textContent = name;
    label.append(check, text);
    if (running) {
      const indicator = document.createElement('small');
      indicator.textContent = '실행 중';
      label.append(indicator);
    }
    rows.push(label);
  }
  $('availableApps').replaceChildren(...(rows.length ? rows : [empty('일치하는 앱이 없어요.')]));
  $('availableApps').scrollTop = 0;
  drawSelection();
}

function drawPhrases() {
  const rows = phrases.map((item, index) => {
    const row = $('phraseTemplate').content.firstElementChild.cloneNode(true);
    const [label, text] = row.querySelectorAll('input');
    label.setAttribute('aria-label', (index + 1) + '번 버튼 이름');
    label.value = item.label;
    text.setAttribute('aria-label', (index + 1) + '번 붙여넣을 문구');
    text.value = item.text;
    row.oninput = () => {
      item.label = label.value;
      item.text = text.value;
      status();
      update();
    };
    const del = row.querySelector('button');
    del.setAttribute('aria-label', (index + 1) + '번 문구 삭제');
    del.onclick = () => {
      phrases.splice(index, 1);
      drawPhrases();
      status();
      ($('phraseRows').children[Math.min(index, phrases.length - 1)]?.querySelector('input') || $('addPhrase')).focus();
    };
    return row;
  });
  $('phraseRows').replaceChildren(...(rows.length ? rows : [empty('문구 추가를 눌러 첫 문구를 등록해 보세요.')]));
  update();
}

async function sync(save = false) {
  const id = ++generation;
  phase = save ? 'saving' : 'loading';
  update();
  status();
  try {
    const response = await fetch('/mac/favorites', {
      signal:AbortSignal.timeout(15000), cache:'no-store',
      ...(save && { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(draft()) })
    });
    const data = await response.json();
    if (id !== generation) return;
    if (!response.ok || !data.ok) {
      phase = save ? 'ready' : 'failed';
      status(data.message || '목록을 확인해 주세요.', true);
      return;
    }
    apps = new Map(data.apps.map(item => [item.id, item]));
    selected = data.selected;
    phrases = data.phrases.map(({ label, text }) => ({ label, text }));
    original = JSON.stringify(draft());
    $('appCount').textContent = selected.length + '개';
    $('phraseCount').textContent = phrases.length + '개';
    phase = 'ready';
    drawApps();
    drawPhrases();
    if (save) status('탭의 맥 조작 페이지에 저장했어요.');
    else if (page === 'apps') $('appSearch').focus();
  } catch {
    if (id !== generation) return;
    phase = save ? 'ready' : 'failed';
    status('맥 서버와 연결을 확인하고 다시 시도해 주세요.', true);
  } finally {
    if (id === generation) update();
  }
}

function openEditor(next) {
  page = next;
  $('appSearch').value = '';
  dialog.showModal();
  sync();
}
function closeEditor() {
  if (phase === 'saving') return;
  if (dirty() && !confirm('저장하지 않은 변경 사항을 버리고 닫을까요?')) return;
  generation++;
  dialog.close();
}

$('openApps').onclick = () => openEditor('apps');
$('openPhrases').onclick = () => openEditor('phrases');
$('favApps').onclick = () => selectPage('apps');
$('favPhrases').onclick = () => selectPage('phrases');
$('appSearch').oninput = drawApps;
$('addPhrase').onclick = () => {
  if (phrases.length >= limit) return;
  phrases.push({ label:'', text:'' });
  drawPhrases();
  status();
  $('phraseRows').lastElementChild.querySelector('input').focus();
};
$('favClose').onclick = closeEditor;
dialog.oncancel = event => {
  event.preventDefault();
  closeEditor();
};
$('favSave').onclick = () => {
  if (phase === 'failed') return sync();
  const invalid = [...$('phraseRows').querySelectorAll('input')].find(input => !input.value.trim());
  if (invalid) {
    selectPage('phrases');
    invalid.focus();
    status('버튼 이름과 문구를 모두 입력하거나 빈 줄을 삭제해 주세요.', true);
    return;
  }
  sync(true);
};
