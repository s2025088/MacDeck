import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { actionsFor, colors, defaultLayout, icons } from '../public/catalog.mjs';
import { createFavorites, validID, validLine } from './favorites.mjs';
import { commitSettings, createSettings } from './settings.mjs';

const fixed = ['home', 'spotify', 'youtube', 'controls'];
const times = new Set([0, 30, 60, 120, 300, 600, 900]);
const pageID = /^p-[a-z0-9]{6,24}$/;
const token = () => randomBytes(12).toString('hex');
const fail = message => ({ ok:false, message });
const stale = () => fail('다른 창에서 설정이 변경됐어요. 편집기를 다시 열어 주세요.');
class Invalid extends Error {}
function requireValue(condition, message) {
  if (!condition) throw new Invalid(message);
}
function shape(obj, keys) {
  return !!obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
}

// The same catalogue powers the editor and the server. Raw URLs, native helper
// commands and actions referring to an unregistered item cannot enter the deck.
function validate(raw, { favorites, playlists, installed }, prune = false) {
  requireValue(shape(raw, ['pages','idle','auto','rules']) && times.has(raw.idle) &&
    typeof raw.auto === 'boolean', '대기 시간과 자동 전환 설정을 확인해 주세요.');
  requireValue(Array.isArray(raw.pages) && raw.pages.length >= 4 && raw.pages.length <= 16,
    '기본 페이지 4개와 추가 페이지 최대 12개를 사용할 수 있어요.');
  const ids = new Set();
  const pages = raw.pages.map((page, i) => {
    requireValue(shape(page, ['id','title','buttons']) && typeof page.id === 'string' && !ids.has(page.id) &&
      (i < fixed.length ? page.id === fixed[i] : pageID.test(page.id)), '페이지 순서나 식별자를 확인해 주세요.');
    ids.add(page.id);
    requireValue(validLine(page.title, 12), '페이지 이름은 한 줄로 1~12자를 입력해 주세요.');
    requireValue(Array.isArray(page.buttons) && page.buttons.length === (i < 3 ? 5 : 10),
      '페이지의 버튼 개수가 맞지 않아요.');
    return { id:page.id, title:page.title.trim(), buttons:[] };
  });
  const apps = favorites.selected.map(id => ({ id, name:id }));
  const allowed = new Set(actionsFor({ apps, pages, phrases:favorites.phrases, playlists }).map(a => a.id));
  function action(id) {
    if (id === '' || allowed.has(id)) return id;
    // Only prune references that were previously saved and later removed.
    // Submitted layouts and imported backups are always checked strictly.
    if (prune && typeof id === 'string' && /^(fav-open|fav-quit|fav-paste|sp-playlist|page):/.test(id)) return '';
    throw new Invalid('등록되지 않은 동작이 있어요. 앱, 문구, 재생목록과 페이지를 확인해 주세요.');
  }
  for (const [i, page] of pages.entries()) {
    page.buttons = raw.pages[i].buttons.map(button => {
      if (button === null) return null;
      requireValue(shape(button, ['tap','hold','color','icon','label']) &&
        typeof button.color === 'string' && Object.hasOwn(colors, button.color) &&
        typeof button.icon === 'string' && Object.hasOwn(icons, button.icon),
        '버튼 모양과 아이콘을 확인해 주세요.');
      requireValue(button.label === '' || validLine(button.label, 16), '버튼 이름은 한 줄로 16자까지 입력할 수 있어요.');
      const tap = action(button.tap), hold = action(button.hold);
      requireValue(tap !== 'finish', '끝내기는 1초 길게 누르기에만 지정할 수 있어요.');
      if (!tap && !hold) {
        requireValue(prune, '동작을 지정하거나 버튼을 비워 주세요.');
        return null;
      }
      return { tap, hold, label:button.label.trim(), color:button.color, icon:button.icon };
    });
  }
  requireValue(Array.isArray(raw.rules) && raw.rules.length <= 24, '자동 전환 규칙은 최대 24개까지 만들 수 있어요.');
  const used = new Set(), rules = [];
  for (const rule of raw.rules) {
    requireValue(shape(rule, ['app','page']) && !used.has(rule.app) &&
      (rule.app === '@youtube' || validID(rule.app)), '앱 하나에는 전환 규칙을 하나만 지정해 주세요.');
    used.add(rule.app);
    const available = rule.app === '@youtube' || !installed || installed.has(rule.app);
    if (prune && (!available || !ids.has(rule.page))) continue;
    requireValue(available && ids.has(rule.page), '자동 전환에 사용할 앱이나 페이지를 찾지 못했어요.');
    rules.push({ app:rule.app, page:rule.page });
  }
  return { pages, idle:raw.idle, auto:raw.auto, rules };
}

export function createLayout({ folder, settings = createSettings(folder), favorites = createFavorites(folder), invoke } = {}) {
  const file = folder && join(folder, 'layout.json');
  const dependency = () => favorites.generation() + ':' + settings.generation();
  let version = token(), seen = dependency(), state = defaultLayout();

  function resources(installed) {
    const selected = favorites.snapshot();
    if (installed) selected.selected = selected.selected.filter(id => installed.has(id));
    return { favorites:selected, playlists:settings.snapshot(), installed };
  }
  if (file && existsSync(file)) {
    try { state = validate(JSON.parse(readFileSync(file, 'utf8')), resources(), true); }
    catch { /* Leave the original file alone and use the built-in deck. */ }
  }
  function revision() {
    const next = dependency();
    if (seen !== next) {
      state = validate(state, resources(), true);
      version = token();
      seen = next;
    }
    return version;
  }
  function draft(value) {
    const next = token();
    return { file, value, apply() { state = value; version = next; seen = dependency(); } };
  }
  async function catalog() {
    const list = await favorites.admin(invoke);
    requireValue(list.ok, '앱 목록을 확인할 수 없어요. 잠시 후 다시 시도해 주세요.');
    return list.apps;
  }
  const installedIDs = apps => new Set(apps.map(a => a.id));
  function editor(apps) {
    const current = revision();
    const refs = resources(installedIDs(apps));
    const selected = new Set(refs.favorites.selected);
    return {
      ok:true, revision:current, layout:validate(state, refs, true),
      apps:apps.map(({id,name,running}) => ({ id, name, running, selected:selected.has(id) })),
      phrases:refs.favorites.phrases.map(({key,label}) => ({ key, label })),
      playlists:settings.choices()
    };
  }
  function errorReply(error) {
    return fail(error instanceof Invalid ? error.message : '맥에 설정을 저장하지 못했어요. 폴더 권한을 확인해 주세요.');
  }
  async function update(input, restore) {
    try {
      if (input?.revision !== revision()) return stale();
      const apps = await catalog();
      // A local edit can race an asynchronous installed-app scan.
      if (input.revision !== revision()) return stale();
      const installed = installedIDs(apps);
      if (restore) {
        const data = input.backup;
        requireValue(shape(data, ['ok','format','version','layout','favorites','playlists']) &&
          data.ok === true && data.format === 'macdeck' && data.version === 1,
          'Mac Deck 백업 파일과 버전을 확인해 주세요.');
        const fav = favorites.prepareRestore(data.favorites, installed);
        requireValue(fav, '백업의 앱이 맥에 설치되어 있는지, 문구와 키가 올바른지 확인해 주세요.');
        const media = settings.prepareRestore(data.playlists);
        requireValue(media, '백업의 Spotify 재생목록이나 시작 곡이 올바르지 않아요.');
        const next = validate(data.layout, { favorites:fav.value, playlists:media.value.playlists, installed });
        commitSettings(fav, media, draft(next));
      } else {
        commitSettings(draft(validate(input.layout, resources(installed))));
      }
      return editor(apps);
    } catch (error) { return errorReply(error); }
  }
  return {
    revision,
    auto: () => state.auto,
    async admin() {
      try { return editor(await catalog()); }
      catch (error) { return errorReply(error); }
    },
    save: input => update(input, false),
    restore: input => update(input, true),
    async backup() {
      try {
        // Back up the saved registry even if a selected app is temporarily
        // unavailable. Restore checks availability before changing any file.
        revision();
        const refs = resources();
        return { ok:true, format:'macdeck', version:1, layout:validate(state, refs, true),
          favorites:refs.favorites, playlists:refs.playlists };
      } catch (error) { return errorReply(error); }
    },
    publicData() {
      return { revision:revision(), pages:structuredClone(state.pages), idle:state.idle, auto:state.auto };
    },
    target(bundleID, isYoutube) {
      revision();
      if (!state.auto || !validID(bundleID)) return null;
      const find = app => state.rules.find(rule => rule.app === app)?.page;
      if (bundleID === 'com.apple.Safari' && isYoutube === true) return find('@youtube') ?? find(bundleID) ?? null;
      return find(bundleID) ?? null;
    }
  };
}
