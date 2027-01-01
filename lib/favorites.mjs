import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { commitSettings } from './settings.mjs';

const defaults = ['com.apple.Safari', 'com.spotify.client', 'com.apple.finder', 'com.apple.Notes'];
const failure = message => ({ ok:false, message });
export const validID = id => typeof id === 'string' && id.length <= 200 &&
  /^[a-zA-Z0-9][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9][a-zA-Z0-9_-]*)*$/.test(id) &&
  id.toLowerCase() !== 'local.macdeck.actions';
export const validLine = (s, max) => typeof s === 'string' && s.length <= max * 2 && !!s.trim() &&
  !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(s) && Array.from(s).length <= max;

function validate(data) {
  const { selected, phrases } = data ?? {};
  if (!Array.isArray(selected) || selected.length > 12 || selected.some(id => !validID(id)) ||
      new Set(selected).size !== selected.length) return '앱은 중복 없이 12개까지 선택해 주세요.';
  if (!Array.isArray(phrases) || phrases.length > 12) return '문구는 12개까지 등록할 수 있어요.';
  for (const p of phrases) {
    if (!validLine(p?.label, 20)) return '문구 이름은 한 줄로 20자 이내로 입력해 주세요.';
    if (!validLine(p?.text, 500)) return '붙여넣을 문구는 한 줄로 500자 이내로 입력해 주세요.';
  }
}

function validSnapshot(data) {
  return !validate(data) && Object.keys(data).length === 2 &&
    data.phrases.every(p => Object.keys(p).length === 3 && typeof p.key === 'string' && /^[0-9a-f]{24}$/.test(p.key)) &&
    new Set(data.phrases.map(p => p.key)).size === data.phrases.length;
}

function load(file) {
  if (!file || !existsSync(file)) return { selected:defaults, phrases:[] };
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (validSnapshot(data)) return data;
  } catch { /* Unreadable or malformed settings must not enable any actions. */ }
  return { selected:[], phrases:[] };
}

export function createFavorites(folder) {
  const file = folder && join(folder, 'favorites.json');
  let state = load(file);
  let generation = 0;
  let cached, pending, expires = 0;

  function draft(value) {
    return { file, value, apply() { state = value; generation++; } };
  }

  // The native helper keeps a directory index. Coalesce live app-state reads
  // when multiple paired devices and the Mac dashboard poll together.
  async function catalog(invoke) {
    if (cached && Date.now() < expires) return cached;
    if (!pending) pending = (async () => {
      const result = await invoke('fav-apps');
      if (!result?.ok || !Array.isArray(result.apps)) throw new Error('No catalog');
      cached = result.apps.filter(a => validID(a?.id) && typeof a.name === 'string')
        .map(({id,name,running}) => ({ id, name, running:running === true }));
      expires = Date.now() + 1000;
      return cached;
    })().finally(() => { pending = null; });
    return pending;
  }

  function adminData(apps) {
    return { ok:true, apps, selected:state.selected.filter(id => apps.some(app => app.id === id)),
      phrases:state.phrases.map(({key,label,text}) => ({ key, label, text })) };
  }

  return {
    generation: () => generation,
    snapshot: () => structuredClone(state),
    prepareRestore(data, installed) {
      if (!validSnapshot(data) || data.selected.some(id => !installed.has(id))) return null;
      return draft(structuredClone(data));
    },

    async admin(invoke) {
      try { return adminData(await catalog(invoke)); }
      catch { return failure('맥에서 앱 목록을 읽지 못했어요. 잠시 후 다시 시도해 주세요.'); }
    },

    async save(data, invoke) {
      const message = validate(data);
      if (message) return failure(message);
      const selected = [...data.selected];
      const phrases = data.phrases.map(({label,text}) => ({label:label.trim(), text}));
      let apps;
      try {
        expires = 0;
        apps = await catalog(invoke);
      } catch { return failure('앱 목록을 확인하지 못해 저장하지 않았어요.'); }
      if (selected.some(id => !apps.some(app => app.id === id)))
        return failure('목록에 없는 앱이 있어요. 설치된 앱을 다시 선택해 주세요.');

      // Changed text must invalidate any old button still shown on a tablet.
      const previous = [...state.phrases];
      for (const row of phrases) {
        const i = previous.findIndex(p => p.label === row.label && p.text === row.text);
        row.key = i < 0 ? randomBytes(12).toString('hex') : previous.splice(i, 1)[0].key;
      }
      try { commitSettings(draft({ selected, phrases })); }
      catch { return failure('맥에 단축 버튼을 저장할 수 없어요. 폴더 권한을 확인해 주세요.'); }
      return adminData(apps);
    },

    async publicData(invoke) {
      let installed = [];
      try { installed = await catalog(invoke); } catch { /* Keep only the phrase buttons available. */ }
      const apps = state.selected.map(id => installed.find(a => a.id === id)).filter(Boolean);
      return { apps, phrases:state.phrases.map(({key,label}) => ({key,label})) };
    },

    command(data) {
      const { action, id, key } = data ?? {};
      if (action === 'fav-paste') {
        const phrase = state.phrases.find(p => p.key === key);
        return phrase ? 'fav-paste:' + Buffer.from(phrase.text, 'utf8').toString('base64') : null;
      }
      if ((action !== 'fav-quit' && action !== 'fav-open') || !state.selected.includes(id)) return null;
      if (action === 'fav-quit' && id.toLowerCase() === 'com.apple.finder') return null;
      expires = 0;
      return action + ':' + id;
    }
  };
}
