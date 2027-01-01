import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createFavorites } from '../lib/favorites.mjs';
import { createLayout } from '../lib/layout.mjs';
import { createSettings } from '../lib/settings.mjs';
import { defaultLayout } from '../public/catalog.mjs';

const spotify = 'com.spotify.client', safari = 'com.apple.Safari', editor = 'example.MockEditor';
const installed = [safari, spotify, 'com.apple.finder', 'com.apple.Notes', editor];
const custom = 'p-abc123';
const text = '백업에만 포함되는 모의 문구';
const list = { name:'공부', link:'spotify:playlist:' + 'A1'.repeat(11), track:'spotify:track:' + 'B2'.repeat(11) };
const button = (tap, hold = '') => ({ tap, hold, label:'', color:'mint', icon:'auto' });
const page = () => ({ id:custom, title:'집중', buttons:Array(10).fill(null) });
function storage(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'macdeck-layout-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  return dir;
}

function fixture(folder) {
  const favorites = createFavorites(folder), settings = createSettings(folder);
  const invoke = async command => {
    assert.equal(command, 'fav-apps');
    return { ok:true, apps:installed.map(id => ({ id, name:'모의 앱', running:id === spotify })) };
  };
  const deck = createLayout({folder, settings, favorites, invoke});
  return { favorites, settings, invoke, deck };
}

async function populate({ favorites, settings, invoke, deck }) {
  const saved = await favorites.save({selected:[editor], phrases:[{label:'인사', text}]}, invoke);
  const phrase = saved.phrases[0].key;
  assert.equal(settings.add(list), null);
  const playlist = settings.choices()[0].key;
  const data = await deck.admin();
  const extra = page();
  extra.buttons[0] = button('fav-open:' + editor, 'fav-paste:' + phrase);
  extra.buttons[1] = button('sp-playlist:' + playlist, 'page:spotify');
  extra.buttons[2] = button('yt-speed:1.5', 'fav-quit:' + editor);
  data.layout.pages.push(extra);
  data.layout.pages[0].buttons[0].hold = 'page:' + custom;
  data.layout.rules.push({app:safari, page:custom});
  data.layout.idle = 600;
  const reply = await deck.save(data);
  assert.equal(reply.ok, true, reply.message);
  return { phrase, playlist, reply };
}

test('built-in pages and active app rules work in memory and hide private configuration', async () => {
  const { deck } = fixture();
  const first = await deck.admin();
  assert.deepEqual(first.layout, defaultLayout());
  assert.equal(first.apps.find(a => a.id === editor).selected, false);
  assert.equal(first.apps.find(a => a.id === spotify).selected, true);
  assert.equal(deck.auto(), true);
  assert.equal(deck.target(spotify, false), 'spotify');
  assert.equal(deck.target(safari, true), 'youtube');
  assert.equal(deck.target(safari, false), null);
  assert.equal(deck.target('@youtube', true), null);
  assert.equal(deck.target(editor, true), null);
  const view = deck.publicData();
  assert.deepEqual(Object.keys(view).sort(), ['auto','idle','pages','revision']);
  view.pages[0].buttons[0].tap = 'mutated';
  assert.equal(deck.publicData().pages[0].buttons[0].tap, 'school');
  first.layout.pages.push(page());
  first.layout.rules.push({app:editor,page:custom}, {app:safari,page:'home'});
  const saved = await deck.save(first);
  assert.equal(saved.ok, true);
  assert.equal(deck.target(editor, false), custom);
  assert.equal(deck.target(safari, false), 'home');
  assert.equal(deck.target(safari, true), 'youtube');
  saved.layout.auto = false;
  assert.equal((await deck.save(saved)).ok, true);
  assert.equal(deck.auto(), false);
  assert.equal(deck.target(spotify, true), null);
  assert.equal(deck.target(safari, true), null);
  assert.equal((await deck.save(first)).ok, false);
});

test('layout accepts 12 additional pages and rejects malformed or unregistered actions', async () => {
  const { deck } = fixture();
  const first = await deck.admin();
  const mutate = [
    d => { d.idle = '120'; }, d => { d.auto = 1; }, d => { d.rules = Array(25).fill(d.rules[0]); },
    d => d.rules.push({app:'not.installed',page:'home'}), d => d.rules.push({app:safari,page:custom}),
    d => d.rules.push({app:spotify,page:'home'}), d => d.pages.reverse(),
    d => d.pages[0].buttons.pop(), d => d.pages[3].buttons.push(null),
    d => { d.pages[0].title = 'z'.repeat(13); }, d => { d.pages[0].title = '\u2028'; },
    d => d.pages.push({...page(),id:'../new'}), d => d.pages.push(page(),page()),
    d => { d.pages[0].buttons[1].tap = 'finish'; }, d => { d.pages[0].buttons[0].hold = 'sys-front'; },
    d => { d.pages[0].buttons[0].tap = 'fav-quit:com.apple.finder'; },
    d => { d.pages[0].buttons[0].tap = 'fav-open:' + editor; },
    d => { d.pages[0].buttons[0].tap = 'sp-playlist:' + '1'.repeat(20); },
    d => { d.pages[0].buttons[0].tap = 'fav-paste:' + '2'.repeat(24); },
    d => { d.pages[0].buttons[0].tap = 'yt-speed:1.2'; },
    d => { d.pages[0].buttons[0].tap = 'page:' + custom; },
    d => { d.pages[0].buttons[0].color = '__proto__'; },
    d => { d.pages[0].buttons[0].icon = 'constructor'; },
    d => { d.pages[0].buttons[0].label = 'z'.repeat(17); },
    d => { d.pages[0].buttons[0].url = 'https://example.invalid/'; },
    d => { d.pages[0].buttons[0].hold = ['spotify']; },
  ];
  for (const edit of mutate) {
    const candidate = structuredClone(first);
    edit(candidate.layout);
    assert.equal((await deck.save(candidate)).ok, false, String(edit));
    assert.equal(deck.revision(), first.revision);
  }
  for (let i = 0; i < 12; i++) first.layout.pages.push({ ...page(), id:'p-sample' + i });
  const saved = await deck.save(first);
  assert.equal(saved.ok, true);
  saved.layout.pages.push(page());
  assert.equal((await deck.save(saved)).ok, false);
  assert.equal(deck.publicData().pages.length, 16);
});

test('registry edits invalidate old revisions and clear only the removed actions', async () => {
  const f = fixture();
  const { playlist, reply } = await populate(f);
  const { deck, settings, favorites, invoke } = f;
  const original = deck.revision();
  settings.setYoutube(true);
  assert.equal(deck.revision(), original);
  settings.remove(playlist);
  const afterList = deck.publicData();
  assert.notEqual(afterList.revision, original);
  assert.deepEqual(afterList.pages[4].buttons[1], button('', 'page:spotify'));
  assert.equal((await deck.save(reply)).ok, false);
  await favorites.save({ selected:[], phrases:[] }, invoke);
  const afterApp = deck.publicData();
  assert.notEqual(afterApp.revision, afterList.revision);
  assert.equal(afterApp.pages[4].buttons[0], null);
  assert.deepEqual(afterApp.pages[4].buttons[2], button('yt-speed:1.5'));
  assert.equal((await deck.save(await deck.admin())).ok, true);
});

test('backup restores keys and layout across restarts, leaving local privacy settings and sessions untouched', async t => {
  const folder = storage(t), f = fixture(folder);
  const { phrase, playlist, reply } = await populate(f);
  const { deck, settings, favorites, invoke } = f;
  fs.writeFileSync(join(folder, 'sessions.json'), 'local-only');
  settings.setYoutube(true);
  assert.equal(JSON.stringify(reply).includes(text), false);
  assert.equal(JSON.stringify(deck.publicData()).includes(text), false);
  const backup = JSON.parse(JSON.stringify(await deck.backup()));
  assert.deepEqual(Object.keys(backup).sort(), ['favorites','format','layout','ok','playlists','version']);
  assert.equal(backup.favorites.phrases[0].text, text);
  assert.equal(backup.favorites.phrases[0].key, phrase);
  assert.equal(backup.playlists[0].key, playlist);
  assert.equal(backup.favorites.apps, undefined);
  assert.equal(backup.youtube, undefined);
  settings.setYoutube(false);
  settings.remove(playlist);
  await favorites.save({selected:[],phrases:[]}, invoke);
  const reset = await deck.save({layout:defaultLayout(), revision:deck.revision()});
  assert.equal((await deck.restore({backup, revision:reply.revision})).ok, false);
  const restored = await deck.restore({backup, revision:reset.revision});
  assert.equal(restored.ok, true, restored.message);
  assert.deepEqual(restored.layout, reply.layout);
  assert.equal(settings.youtube(), false);
  assert.equal(fs.readFileSync(join(folder, 'sessions.json'), 'utf8'), 'local-only');
  for (const file of ['layout.json','favorites.json','media.json']) {
    assert.equal(fs.statSync(join(folder, file)).mode & 0o777, 0o600);
  }
  const fresh = fixture(folder);
  assert.deepEqual(await fresh.deck.backup(), backup);
  assert.equal(fresh.favorites.command({action:'fav-paste',key:phrase}), 'fav-paste:' + Buffer.from(text).toString('base64'));
  assert.equal(fresh.settings.command(playlist), 'sp-playlist:' + 'A1'.repeat(11) + ':' + 'B2'.repeat(11));
  fresh.settings.setYoutube(true);
  const result = await fresh.deck.restore({backup,revision:fresh.deck.revision()});
  assert.equal(result.ok, true);
  assert.equal(fresh.settings.youtube(), true);
});

test('tampered backups fail validation without partially applying any registered data', async () => {
  const f = fixture();
  await populate(f);
  const {deck} = f, backup = await deck.backup(), revision = deck.revision();
  for (const edit of [
    b => { b.version = 2; }, b => { b.format = 'other'; }, b => { b.pin = '123456'; },
    b => { b.favorites.youtube = true; }, b => { b.favorites.selected = ['missing.app']; },
    b => { b.favorites.phrases[0].key = 'bad'; }, b => { b.favorites.phrases[0].text = 'bad\n'; },
    b => b.favorites.phrases.push({...b.favorites.phrases[0]}),
    b => { b.playlists[0].key = 'bad'; }, b => { b.playlists[0].start = 'bad'; },
    b => { b.playlists[0].id = 'bad'; }, b => b.playlists.push({...b.playlists[0]}),
    b => { b.layout.pages[1].buttons[2].tap = 'yt-access'; },
    b => { b.layout.rules = [{app:'missing.app',page:'home'}]; },
    b => { b.layout.pages[0].buttons[0].tap = 'finish'; },
    b => { b.layout.pages[0].buttons[0].script = 'unregistered'; },
  ]) {
    const input = structuredClone(backup);
    input.layout.idle = 0;
    edit(input);
    const result = await deck.restore({backup:input, revision});
    assert.equal(result.ok, false, String(edit));
    assert.equal(deck.revision(), revision);
    assert.deepEqual(await deck.backup(), backup);
  }
});

test('a failed final file replacement rolls back earlier files and live state', async t => {
  const folder = storage(t), f = fixture(folder);
  await populate(f);
  const {deck} = f, original = await deck.backup(), revision = deck.revision();
  const changed = structuredClone(original);
  changed.layout.auto = false;
  changed.playlists[0].name = '수정';
  changed.favorites.phrases[0].text = '수정';
  const rename = fs.renameSync;
  const replacement = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === join(folder, 'layout.json') && from.endsWith('.new')) throw new Error('simulated failure');
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    assert.equal((await deck.restore({backup:changed, revision})).ok, false);
  } finally {
    replacement.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(deck.revision(), revision);
  assert.deepEqual(await deck.backup(), original);
  assert.deepEqual(await fixture(folder).deck.backup(), original);
  assert.deepEqual(fs.readdirSync(folder).sort(), ['favorites.json','layout.json','media.json']);
});

test('edits made during app discovery invalidate an in-flight layout save', async () => {
  const settings = createSettings();
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const deck = createLayout({ settings, invoke:() => waiting });
  const revision = deck.revision();
  const save = deck.save({ layout:{ ...defaultLayout(), idle:0 }, revision });
  settings.add(list);
  release({ ok:true, apps:installed.map(id => ({id, name:id})) });
  assert.equal((await save).ok, false);
  assert.equal(deck.publicData().idle, 120);
  assert.notEqual(deck.revision(), revision);
});

test('backup works offline and restore rejects unavailable apps without changing the current deck', async () => {
  const f = fixture();
  await populate(f);
  const offline = createLayout({ settings:f.settings, favorites:f.favorites });
  const backup = await offline.backup();
  assert.equal(backup.ok, true);
  assert.deepEqual(backup.favorites.selected, [editor]);
  const dest = createLayout({ invoke:async () => ({ ok:true, apps:[] }) });
  const before = dest.publicData();
  assert.equal((await dest.restore({ backup, revision:dest.revision() })).ok, false);
  assert.deepEqual(dest.publicData(), before);
});
