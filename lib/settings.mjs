import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';

// Stage every file before replacing any of them. A failed restore should leave
// the previous settings in memory and on disk, including private phrase text.
export function commitSettings(...drafts) {
  const pending = [];
  try {
    for (const { file, value } of drafts) {
      if (!file) continue;
      mkdirSync(dirname(file), { recursive:true, mode:0o700 });
      const suffix = '.' + randomBytes(10).toString('hex');
      const entry = { file, temp:file + suffix + '.new', old:null, replaced:false };
      pending.push(entry);
      writeFileSync(entry.temp, JSON.stringify(value), { flag:'wx', mode:0o600 });
      if (drafts.length > 1 && existsSync(file)) {
        if (!lstatSync(file).isFile()) throw new Error('Invalid settings file');
        const previous = file + suffix + '.old';
        linkSync(file, previous);
        entry.old = previous;
      }
    }
    for (const entry of pending) {
      renameSync(entry.temp, entry.file);
      entry.replaced = true;
    }
  } catch (error) {
    let recoveryError;
    for (const entry of pending.reverse()) {
      if (!entry.replaced) continue;
      const old = entry.old;
      entry.old = null; // Keep the original recovery file if the filesystem is unavailable.
      try {
        if (old) renameSync(old, entry.file);
        else unlinkSync(entry.file);
      } catch (failure) { recoveryError = failure; }
    }
    throw recoveryError || error;
  } finally {
    for (const { temp, old, replaced } of pending) {
      for (const file of [!replaced && temp, old]) {
        if (file) try { unlinkSync(file); } catch { /* Already moved or inaccessible. */ }
      }
    }
  }
  for (const draft of drafts) draft.apply();
}

const validName = name => typeof name === 'string' && !!name.trim() && name.length <= 40 &&
  !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(name);
const validSpotifyID = id => typeof id === 'string' && /^[a-zA-Z0-9]{22}$/.test(id);
function validPlaylists(items) {
  return Array.isArray(items) && items.length <= 12 && items.every(item =>
    item && Object.keys(item).length === 4 && validName(item.name) &&
    typeof item.key === 'string' && /^[a-f0-9]{20}$/.test(item.key) &&
    validSpotifyID(item.id) && (item.start === '' || validSpotifyID(item.start))) &&
    new Set(items.map(p => p.key)).size === items.length &&
    new Set(items.map(p => p.id)).size === items.length;
}

function spotifyId(value, type) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  const id = raw.match(/^spotify:(playlist|track):([a-zA-Z0-9]{22})$/);
  if (id) return id[1] === type ? id[2] : null;
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (url.origin !== 'https://open.spotify.com' || url.username || url.password) return null;
  const path = url.pathname.match(/^\/(?:intl-[a-zA-Z-]+\/)?(playlist|track)\/([a-zA-Z0-9]{22})\/?$/);
  return path?.[1] === type ? path[2] : null;
}

// Raw links are accepted only on the Mac. Remote clients send a local key,
// never a URL, URI, native command or script.
export function createSettings(folder) {
  const path = folder && join(folder,'media.json');
  let state = { youtube:false, playlists:[] };
  let generation = 0;
  if (path && existsSync(path)) {
    try {
      const saved = JSON.parse(readFileSync(path,'utf8'));
      state = { youtube:saved.youtube === true, playlists:validPlaylists(saved.playlists) ? saved.playlists : [] };
    } catch { /* No permissions or actions from unreadable data. */ }
  }
  function draft(changes) {
    const value = { ...state, ...changes };
    return { file:path, value, apply() {
      if (value.playlists !== state.playlists) generation++;
      state = value;
    } };
  }
  const save = changes => commitSettings(draft(changes));
  return {
    generation: () => generation,
    snapshot: () => structuredClone(state.playlists),
    // Local opt-in is never imported from another Mac.
    prepareRestore: playlists => validPlaylists(playlists) ? draft({ playlists:structuredClone(playlists) }) : null,
    youtube: () => state.youtube,
    setYoutube: enabled => save({ youtube:enabled === true }),
    choices: () => state.playlists.map(({key,name})=>({key,name})),
    command(key) {
      const item = state.playlists.find(p=>p.key === key);
      return item ? 'sp-playlist:' + item.id + (item.start ? ':' + item.start : '') : null;
    },
    add({name, link, track}) {
      const id = spotifyId(link,'playlist');
      const start = track ? spotifyId(track,'track') : '';
      if (!validName(name))
        return '표시할 이름을 40자 이내로 입력해 주세요.';
      if (!id) return 'Spotify의 공유 메뉴에서 플레이리스트 링크를 복사해 주세요.';
      if (track && !start) return '시작할 곡은 Spotify 곡 링크를 넣거나 비워 주세요.';
      const existing = state.playlists.find(p=>p.id === id);
      if (!existing && state.playlists.length >= 12) return '최대 12개까지 등록할 수 있어요.';
      const entry = { key:existing?.key || randomBytes(10).toString('hex'), name:name.trim(), id, start };
      save({ playlists:existing ? state.playlists.map(p=>p.id === id ? entry : p) : [...state.playlists,entry] });
      return null;
    },
    remove(key) {
      const playlists = state.playlists.filter(p=>p.key !== key);
      if (playlists.length === state.playlists.length) return '이미 삭제된 목록이에요.';
      save({ playlists });
      return null;
    }
  };
}
