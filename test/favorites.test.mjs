import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createFavorites } from '../lib/favorites.mjs';

const defaults = ['com.apple.Safari', 'com.spotify.client', 'com.apple.finder', 'com.apple.Notes'];
const extra = 'example.MockEditor';
const helper = 'local.macdeck.actions';
const apps = [extra, ...defaults, helper].map((id, i) => ({
  id, name:'모의 앱 ' + i, running:i === 1, path:'never-exposed',
}));
const invoke = async command => {
  assert.equal(command, 'fav-apps');
  return { ok:true, apps };
};
const phrase = { label:'인사', text:'안녕하세요 👋 반가워요.' };
function storage(t) {
  const path = mkdtempSync(join(tmpdir(), 'macdeck-favorites-'));
  t.after(() => rmSync(path, { recursive:true, force:true }));
  return path;
}

test('default apps, public filtering, live-state caching and protected apps', async t => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const favorites = createFavorites();
  const calls = [];
  const list = command => { calls.push(command); return invoke(command); };
  const [admin, remote] = await Promise.all([favorites.admin(list), favorites.publicData(list)]);
  assert.deepEqual(admin.selected, defaults);
  assert.deepEqual(admin.apps.map(a => a.id), [extra, ...defaults]);
  assert.deepEqual(remote.apps.map(a => a.id), defaults);
  assert.deepEqual(remote.phrases, []);
  assert.deepEqual(remote.apps[0], { id:defaults[0], name:'모의 앱 1', running:true });
  assert.ok(!JSON.stringify(remote).includes(extra));
  assert.deepEqual(calls, ['fav-apps']);
  assert.equal(favorites.command({ action:'fav-quit', id:defaults[2] }), null);
  assert.equal(favorites.command({ action:'fav-open', id:defaults[2] }), 'fav-open:' + defaults[2]);
  await favorites.publicData(list);
  assert.equal(calls.length, 2);
  now += 1100;
  await favorites.publicData(list);
  assert.equal(calls.length, 3);
  for (const id of [extra, helper, 'com.apple.Safari\nother', [defaults[0]], null, '/Applications/Safari.app']) {
    for (const action of ['fav-open', 'fav-quit']) assert.equal(favorites.command({ action, id }), null);
  }
  assert.equal(favorites.command({ action:'fav-apps' }), null);
  assert.equal(favorites.command({ action:'fav-open:' + defaults[0] }), null);
});

test('only the Mac receives full phrases and stale keys cannot paste edited text', async t => {
  const folder = storage(t);
  const favorites = createFavorites(folder);
  const data = { selected:[extra, defaults[0]], phrases:[phrase] };
  const admin = await favorites.save(data, invoke);
  assert.equal(admin.ok, true);
  assert.equal(statSync(join(folder, 'favorites.json')).mode & 0o777, 0o600);
  const [{ key, text }] = admin.phrases;
  assert.match(key, /^[0-9a-f]{24}$/);
  assert.equal(text, phrase.text);
  const restart = createFavorites(folder);
  assert.deepEqual(await restart.admin(invoke), admin);
  const remote = await restart.publicData(invoke);
  assert.deepEqual(remote.apps.map(a => a.id), data.selected);
  assert.deepEqual(remote.phrases, [{ key, label:phrase.label }]);
  assert.ok(!JSON.stringify(remote).includes(text));
  assert.equal(restart.command({ action:'fav-quit', id:extra }), 'fav-quit:' + extra);
  assert.equal(restart.command({ action:'fav-open', id:defaults[1] }), null);
  const paste = k => restart.command({ action:'fav-paste', key:k, text:'ignored', value:'ignored' });
  for (const k of [undefined, null, [key], text, key + 'a', 'fav-paste:YWJj']) assert.equal(paste(k), null);
  assert.equal(paste(key), 'fav-paste:' + Buffer.from(text).toString('base64'));
  assert.equal((await restart.save(data, invoke)).phrases[0].key, key);
  const updated = await restart.save({ selected:[], phrases:[{ ...phrase, key, text:'수정한 문구' }] }, invoke);
  const edited = updated.phrases[0].key;
  assert.notEqual(edited, key);
  assert.equal(paste(key), null);
  assert.equal(restart.command({ action:'fav-open', id:extra }), null);
  await restart.save({ selected:[], phrases:[] }, invoke);
  assert.equal(paste(edited), null);
  assert.deepEqual(await createFavorites(folder).publicData(invoke), { apps:[], phrases:[] });
});

test('invalid items and a failed application scan cannot overwrite the saved buttons', async () => {
  const favorites = createFavorites();
  const good = { selected:[extra], phrases:[phrase] };
  const initial = await favorites.save(good, invoke);
  const invalid = [null, {}, { selected:null }, { selected:[extra, extra] }, { selected:[helper] },
    { selected:['not.installed'] }, { selected:[extra + ':next'] }, { selected:['bad\nidentifier'] },
    { selected:Array.from({length:13}, (_, i) => 'mock.app' + i) }, { phrases:Array(13).fill(phrase) },
    { phrases:[null] }, { phrases:[{ ...phrase, label:'x'.repeat(21) }] }, { phrases:[{ ...phrase, label:'  ' }] },
    { phrases:[{ ...phrase, label:'잘못\n입력' }] }];
  for (const text of [' ', null, [], 'x'.repeat(501), 'a\r', '\n', 'a\u0003', 'b\t', 'a\u007f', 'a\u0085',
    'a\u2028b', 'a\u2029', 'x\ud800']) invalid.push({ phrases:[{ ...phrase, text }] });
  for (const item of invalid) {
    const result = await favorites.save(item && Object.keys(item).length ? { ...good, ...item } : item, invoke);
    assert.equal(result.ok, false);
    assert.match(result.message, /[가-힣]/);
  }
  const failed = async () => ({ ok:false });
  assert.equal((await favorites.save({ selected:[], phrases:[] }, failed)).ok, false);
  assert.deepEqual(await favorites.admin(invoke), initial);
});

test('supports twelve registered apps and twelve single-line Unicode phrases at their limits', async () => {
  const favorites = createFavorites();
  const ids = Array.from({length:12}, (_, i) => 'org.example.Editor' + i);
  const catalog = async () => ({ ok:true, apps:ids.map(id => ({id, name:id, running:false})) });
  const text = '🎵'.repeat(500);
  const phrases = ids.map((_,i) => ({ label:String(i).padStart(20, '글'), text }));
  const result = await favorites.save({ selected:ids, phrases }, catalog);
  assert.equal(result.ok, true);
  assert.equal(new Set(result.phrases.map(p => p.key)).size, 12);
  assert.deepEqual(result.selected, ids);
  const command = favorites.command({ action:'fav-paste', key:result.phrases[0].key });
  assert.equal(command, 'fav-paste:' + Buffer.from(text).toString('base64'));
  assert.equal(command.slice('fav-paste:'.length).length, 2668);
});

test('malformed local data does not restore executable actions', async t => {
  const folder = storage(t);
  const key = 'a'.repeat(24);
  for (const raw of ['invalid JSON', JSON.stringify({selected:[helper], phrases:[]}),
    JSON.stringify({selected:defaults, phrases:[{ ...phrase, key, text:'line\nline' }]})]) {
    writeFileSync(join(folder, 'favorites.json'), raw);
    const fresh = createFavorites(folder);
    assert.deepEqual(await fresh.publicData(invoke), { apps:[], phrases:[] });
    assert.equal(fresh.command({action:'fav-open', id:defaults[0]}), null);
    assert.equal(fresh.command({action:'fav-paste', key}), null);
  }
});
