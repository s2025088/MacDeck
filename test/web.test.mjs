import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { accessControl } from '../lib/access.mjs';
import { createSettings } from '../lib/settings.mjs';
import { createDeck } from '../lib/web.mjs';

const wifi = { address: '192.168.5.2', netmask: '255.255.255.0' };

async function fixture(t, respond) {
  const folder = mkdtempSync(join(tmpdir(), 'macdeck-test-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const now = Date.now();
  let elapsed = 0;
  t.mock.method(Date, 'now', () => now + elapsed);
  const access = accessControl(folder, () => elapsed);
  const calls = [];
  const net = { wifi };
  const deck = createDeck({
    access, settings: createSettings(folder),
    currentWifi: () => net.wifi,
    connection: () => net.wifi ? `http://${net.wifi.address}:${port}/` : null,
    invoke: async (...args) => {
      calls.push(args);
      if (respond) return respond(...args);
      return { ok: true, installed: true, accessibility: false };
    },
  });
  const server = deck(null).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { port } = server.address();
  const host = '127.0.0.1:' + port;

  function send(path, { data, cookie, headers = {} } = {}) {
    const post = data !== undefined;
    return new Promise((resolve, reject) => {
      const req = request({
        hostname: '127.0.0.1', port, path, agent: false, method: post ? 'POST' : 'GET',
        headers: {
          ...(post && { origin: 'http://' + host, 'content-type': 'application/json' }),
          ...(cookie && { cookie }), ...headers,
        },
      }, res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', part => { text += part; });
        res.once('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
        res.once('error', reject);
      });
      req.once('error', reject);
      req.end(typeof data === 'string' ? data : JSON.stringify(data));
    });
  }
  async function pair() {
    const result = await send('/api/pair', { data: { pin: access.pin() } });
    assert.equal(result.status, 200);
    const [cookie] = result.headers['set-cookie'];
    assert.match(cookie, /; Path=\/api\/; HttpOnly; SameSite=Strict;/);
    return cookie.split(';')[0];
  }

  // Exercise the actual LAN request handler without opening a port on the network.
  const lan = deck(wifi);
  function remote(path, { cookie, data, post = data !== undefined, peer = '192.168.5.55' } = {}) {
    const host = wifi.address + ':' + port;
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(data ?? {}))]), {
      socket: { localAddress: wifi.address, localPort: port, remoteAddress: peer },
      method: post ? 'POST' : 'GET', url: path,
      headers: { host, origin: 'http://' + host, 'content-type': 'application/json', cookie },
    });
    return new Promise(resolve => lan.emit('request', req, {
      writeHead(status) { this.status = status; },
      end() { resolve(this.status); },
    }));
  }
  return { send, pair, remote, calls, access, folder, port, net, advance: ms => { elapsed += ms; } };
}

test('local dashboard publishes current address, PIN and QR only to the Mac', async t => {
  const { send, pair, remote, calls, access, port, net } = await fixture(t);
  const info = await send('/mac/info');
  assert.equal(info.status, 200);
  assert.equal(info.headers['cache-control'], 'no-store');
  assert.match(access.pin(), /^\d{6}$/);
  assert.deepEqual(JSON.parse(info.text), {
    ok: true, url: `http://${wifi.address}:${port}/`, pin: access.pin(), installed: true, accessibility: false,
  });
  const qr = await send('/mac/qr.svg');
  assert.equal(qr.status, 200);
  assert.match(qr.headers['content-type'], /^image\/svg\+xml/);
  assert.match(qr.text, /<svg/);
  const cookie = await pair();
  for (const path of ['/mac/info', '/mac/qr.svg', '/mac.html', '/mac.mjs', '/mac.css']) {
    assert.equal(await remote(path, { cookie }), 404, path);
  }
  for (const path of ['/mac/reset', '/mac/access']) {
    assert.equal(await remote(path, { cookie, post: true }), 404, path);
  }
  assert.deepEqual(calls, [["check"], ["rec-status"]]);
  assert.equal(await remote('/api/status', { cookie }), 200);
  assert.equal(await remote('/api/status', { cookie, peer: '192.168.6.55' }), 403);
  net.wifi = { ...wifi, address: '192.168.5.10' };
  assert.notEqual((await send('/mac/qr.svg')).text, qr.text);
  assert.equal(await remote('/api/status', { cookie }), 403);
  net.wifi = null;
  assert.equal(JSON.parse((await send('/mac/info')).text).url, null);
  assert.equal((await send('/mac/qr.svg')).status, 404);
});

test('PIN and actions require the canonical host, same origin and a small JSON object', async t => {
  const { send, access, calls } = await fixture(t);
  assert.equal((await send('/mac/info', { headers: { host: 'foreign.test' } })).status, 403);
  const data = { pin: access.pin() };
  for (const headers of [{ origin: 'null' }, { origin: 'http://foreign.test' }, { origin: '' },
    { host: 'foreign.test', origin: 'http://foreign.test' }, { 'content-type': 'text/plain' }]) {
    assert.equal((await send('/api/pair', { data, headers })).status, 403);
  }
  for (const invalid of ['{', null, [], { ...data, padding: 'x'.repeat(513) }]) {
    assert.equal((await send('/api/pair', { data: invalid })).status, 400);
  }
  for (const cookie of [undefined, 'md_home=' + 'a'.repeat(64)]) {
    assert.equal((await send('/api/status', { cookie })).status, 401);
    assert.equal((await send('/api/hold', { cookie, data: {} })).status, 401);
    assert.equal((await send('/api/action', { cookie, data: { action: 'school' } })).status, 401);
  }
  assert.deepEqual(calls, []);
});

test('per-device and global PIN failure limits expire after one minute', async t => {
  const { send, pair, advance, access } = await fixture(t);
  const bad = { pin: access.pin() === '000000' ? '000001' : '000000' };
  for (let i = 0; i < 5; i++) assert.equal((await send('/api/pair', { data: bad })).status, 401);
  assert.equal((await send('/api/pair', { data: { pin: access.pin() } })).status, 429);
  for (let i = 0; i < 20; i++) assert.equal(access.pair('192.168.5.' + (10 + i), bad.pin).status, 401);
  advance(59_999);
  assert.equal(access.pair('192.168.5.66', access.pin()).status, 429);
  advance(1);
  assert.ok(await pair());
});

test('sessions persist by digest, expire and are revoked by local reset', async t => {
  const { send, pair, folder, access, advance } = await fixture(t);
  const cookie = await pair();
  const path = join(folder, 'sessions.json');
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.ok(!readFileSync(path, 'utf8').includes(cookie.split('=')[1]));
  assert.ok(accessControl(folder).identify(cookie));
  assert.equal((await send('/api/status', { cookie })).status, 200);
  const held = access.startHold(access.identify(cookie));
  const session = access.identify(cookie);
  assert.equal((await send('/mac/reset', { data: {} })).status, 200);
  advance(1000);
  assert.equal(access.confirmHold(session, held), false);
  assert.equal(accessControl(folder).identify(cookie), null);
  assert.equal((await send('/api/status', { cookie })).status, 401);
  const fresh = await pair();
  advance(91 * 86400_000);
  assert.equal(accessControl(folder).identify(fresh), null);
  assert.equal((await send('/api/status', { cookie: fresh })).status, 401);
});

test('only predefined home actions reach the stub and extra input is ignored', async t => {
  const { send, pair, calls, advance } = await fixture(t);
  const cookie = await pair();
  const act = action => send('/api/action', { cookie, data: { action, args: ['ignored'] } });
  for (const forbidden of ['request-access', 'status', 'check', 'toString', 'custom', null, ['school']]) {
    assert.equal((await act(forbidden)).status, 400);
  }
  const allowed = ['school', 'safari', 'youtube', 'spotify'];
  for (const action of allowed) {
    assert.equal((await act(action)).status, 200);
    assert.equal((await act(action)).status, 429);
    advance(450);
  }
  assert.deepEqual(calls, allowed.map(name => [name]));
});

test('finish requires a one-second hold by this session, expires and cannot be replayed', async t => {
  const { send, pair, calls, advance } = await fixture(t);
  const cookie = await pair(), other = await pair();
  const start = async () => JSON.parse((await send('/api/hold', { cookie, data: {} })).text).id;
  const finish = async (id, who = cookie) =>
    (await send('/api/action', { cookie: who, data: { action: 'finish', id } })).status;
  assert.equal(await finish(), 409);
  const stale = await start();
  advance(5001);
  assert.equal(await finish(stale), 409);
  const superseded = await start();
  const id = await start();
  advance(999);
  assert.equal(await finish(id), 409);
  advance(1);
  assert.equal(await finish(superseded), 409);
  assert.equal(await finish(id, other), 409);
  assert.deepEqual(calls, []);
  assert.equal(await finish(id), 200);
  advance(1000);
  assert.equal(await finish(id), 409);
  assert.deepEqual(calls, [['finish']]);
});

test('phone and media controls require a paired client and fixed action names', async t => {
  const { remote, calls, pair, advance } = await fixture(t);
  assert.equal(await remote('/api/phone'), 401);
  for (const action of ['sp-toggle', 'mac-volume', 'phone-toggle']) {
    assert.equal(await remote('/api/action', { data: { action, value: 33 } }), 401);
  }
  const cookie = await pair();
  const act = data => remote('/api/action', { cookie, data });
  for (const action of ['sp-pause', 'yt-toggle', 'yt-access', 'yt-status', 'yt-pause',
    'sp-volume:50', 'mac-volume:50', 'sp-playlist:' + 'X'.repeat(22)]) {
    assert.equal(await act({ action }), 400);
  }
  for (const action of ['mac-volume', 'sp-volume']) {
    for (const value of [undefined, -1, 101, 0.5, true, '10', null, [20]]) {
      assert.equal(await act({ action, value }), 400);
    }
  }
  assert.deepEqual(calls, []);
  const allowed = ['sp-toggle', 'sp-prev', 'sp-next', 'sp-shuffle', 'sp-repeat', 'sp-back', 'sp-forward'];
  for (const action of allowed) {
    assert.equal(await act({ action, args: ['ignored'] }), 200);
    assert.equal(await act({ action }), 429);
    advance(120);
  }
  const expected = allowed.map(command => [command]);
  for (const action of ['mac-volume', 'sp-volume']) {
    for (const value of [0, 37, 100]) {
      assert.equal(await act({ action, value }), 200);
      expected.push([action + ':' + value]);
      advance(120);
    }
  }
  assert.deepEqual(calls, expected);
  assert.equal(await remote('/api/phone', { cookie }), 200);
  assert.equal(await act({ action: 'phone-toggle' }), 200);
  assert.deepEqual(calls.slice(-3), [['status'], ['mac-volume'], ['sp-toggle']]);
});

test('only Mac registers playlists and remote playback uses an opaque saved key', async t => {
  const { send, pair, remote, folder, calls, advance } = await fixture(t);
  const cookie = await pair();
  const id = 'a1'.repeat(11), start = 'B2'.repeat(11);
  const entry = { name: '집중', link: 'https://open.spotify.com/playlist/' + id + '?si=sample',
    track: 'spotify:track:' + start };
  for (const path of ['/mac/media', '/mac/phone.svg']) assert.equal(await remote(path, { cookie }), 404);
  assert.equal(await remote('/mac/playlists/add', { cookie, data: entry }), 404);
  assert.deepEqual(JSON.parse((await send('/mac/media')).text).playlists, []);
  const add = data => send('/mac/playlists/add', { data });
  assert.equal((await add({ ...entry, link: 'https://example.invalid/playlist/' + id })).status, 400);
  const saved = await add(entry);
  assert.equal(saved.status, 200);
  const { playlists } = JSON.parse(saved.text);
  const [{ key }] = playlists;
  assert.deepEqual(playlists, [{ name: entry.name, key }]);
  assert.match(key, /^[0-9a-f]{20}$/);
  assert.equal(createSettings(folder).command(key), 'sp-playlist:' + id + ':' + start);
  const play = key => remote('/api/action', { cookie, data: { action: 'sp-playlist', key } });
  for (const invalid of [undefined, id, entry.link, entry.track, [key], key + 'x']) {
    assert.equal(await play(invalid), 400);
  }
  assert.equal(await remote('/mac/playlists/remove', { cookie, data: { key } }), 404);
  assert.deepEqual(calls, []);
  assert.equal(await play(key), 200);
  assert.deepEqual(calls, [['sp-playlist:' + id + ':' + start]]);
  const status = await send('/api/status', { cookie });
  assert.deepEqual(JSON.parse(status.text).playlists, playlists);
  assert.ok(!status.text.includes(id) && !status.text.includes(start));
  advance(120);
  assert.equal((await send('/mac/playlists/remove', { data: { key } })).status, 200);
  assert.equal(await play(key), 400);
  assert.deepEqual(createSettings(folder).choices(), []);
});

test('YouTube access is local, explicit and persisted only after successful permission', async t => {
  let allowed = false;
  const { send, pair, remote, calls, folder } = await fixture(t, command => {
    if (command === 'yt-access') return { ok: allowed, message: allowed ? '허용' : '거부' };
    if (command === 'yt-status') return { ok: true, playing: true, track: { title: '모의 영상' } };
    if (command === 'mac-volume') return { ok: true, volume: 66 };
    return { ok: true, playing: false, track: null };
  });
  const cookie = await pair();
  const phone = async () => JSON.parse((await send('/api/phone', { cookie })).text);
  const enable = async enabled => JSON.parse((await send('/mac/youtube', { data: { enabled } })).text);
  assert.equal(await remote('/mac/youtube', { cookie, data: { enabled: true } }), 404);
  assert.equal((await send('/mac/youtube', { data: { enabled: 'true' } })).status, 401);
  assert.equal((await phone()).source, null);
  assert.deepEqual(calls, [['status'], ['mac-volume']]);
  assert.equal((await enable(true)).ok, false);
  assert.equal(createSettings(folder).youtube(), false);
  allowed = true;
  assert.equal((await enable(true)).youtube, true);
  assert.equal(createSettings(folder).youtube(), true);
  const state = await phone();
  assert.equal(state.source, 'youtube');
  assert.equal(state.volume, 66);
  assert.equal(state.track.title, '모의 영상');
  assert.equal(await remote('/api/action', { cookie, data: { action: 'phone-toggle' } }), 200);
  assert.deepEqual(calls.slice(-3), [['status'], ['yt-status'], ['yt-toggle']]);
  assert.equal((await enable(false)).youtube, false);
  assert.equal(createSettings(folder).youtube(), false);
  const count = calls.length;
  assert.equal((await phone()).source, null);
  assert.deepEqual(calls.slice(count), [['status']]);
});

test('YouTube page and the two fixed links need no Safari control, player actions need opt-in', async t => {
  const { send, pair, remote, calls, advance } = await fixture(t);
  assert.equal(await remote('/youtube'), 200);
  assert.equal((await send('/youtube')).text, (await send('/home')).text);
  for (const [path, type] of [['/youtube.css', 'text/css'], ['/youtube.mjs', 'text/javascript']]) {
    assert.equal(await remote(path), 200);
    assert.equal((await send(path)).headers['content-type'], type + '; charset=utf-8');
  }
  const actions = ['yt-toggle','yt-back','yt-forward','yt-next','yt-caption','yt-fullscreen',
    'yt-loop-a','yt-loop-b','yt-loop-off'];
  for (const action of [...actions, 'yt-subs', 'yt-later', 'yt-speed']) {
    assert.equal(await remote('/api/action', { data: { action, value: 1 } }), 401);
  }
  const cookie = await pair();
  const act = data => remote('/api/action', { cookie, data });
  for (const action of [...actions, 'yt-speed']) assert.equal(await act({ action, value: 1 }), 400);
  const denied = await send('/api/action', { cookie, data: { action: 'yt-next' } });
  assert.match(JSON.parse(denied.text).message, /맥.*연결/);
  assert.deepEqual(calls, []);
  for (const action of ['yt-subs', 'yt-later']) {
    assert.equal(await act({ action, url: 'https://example.invalid/' }), 200);
    advance(450);
  }
  assert.deepEqual(calls, [['yt-subs'], ['yt-later']]);
  assert.equal((await send('/mac/youtube', { data: { enabled: true } })).status, 200);
  for (const action of ['yt-access', 'yt-cleanup', 'yt-status', 'yt-pause', 'yt-speed:1.5',
    'yt-speed:2', 'yt-back:10', 'yt-loop-a:40', ['yt-toggle']]) {
    assert.equal(await act({ action }), 400);
  }
  for (const value of [undefined, null, true, '1', '0.75', [2], {}, 0, -1, 1.25, 2.5]) {
    assert.equal(await act({ action: 'yt-speed', value }), 400);
  }
  assert.deepEqual(calls, [['yt-subs'], ['yt-later'], ['yt-access']]);
  for (const action of actions) {
    assert.equal(await act({ action, args: ['ignored'] }), 200);
    advance(120);
  }
  const speeds = [0.5, 0.75, 1, 1.5, 2];
  for (const value of speeds) {
    assert.equal(await act({ action: 'yt-speed', value }), 200);
    advance(120);
  }
  assert.deepEqual(calls.slice(3), [...actions, ...speeds.map(v => 'yt-speed:' + v)].map(c => [c]));
});

test('video status keeps Spotify independent and Mac disconnect clears loops even on cleanup failure', async t => {
  const video = { ok: true, playing: true, track: { title: '모의 영상' }, rate: 0.75, position: 3,
    duration: 30, captionAvailable: true, captions: true, fullscreen: false, loopA: 0, loopB: 5 };
  const { send, pair, calls, folder } = await fixture(t, command => {
    if (command === 'yt-status') return { ...video };
    if (command === 'yt-cleanup') return { ok: false, message: 'Safari 응답 지연' };
    if (command === 'status') return { ok: true, playing: false, track: { title: '모의 음악' } };
    return { ok: true };
  });
  const cookie = await pair();
  const status = async () => JSON.parse((await send('/api/status', { cookie })).text);
  const connect = async enabled => JSON.parse((await send('/mac/youtube', { data: { enabled } })).text);
  assert.equal((await status()).video, null);
  assert.deepEqual(calls, [['status']]);
  await connect(true);
  const active = await status();
  assert.equal(active.youtube, true);
  assert.deepEqual(active.video, video);
  assert.equal(active.track.title, '모의 음악');
  assert.equal(active.playing, false);
  const disconnected = await connect(false);
  assert.equal(disconnected.youtube, false);
  assert.match(disconnected.message, /새로고침/);
  assert.equal(createSettings(folder).youtube(), false);
  await connect(false);
  assert.equal((await status()).video, null);
  assert.deepEqual(calls, [['status'], ['yt-access'], ['status'], ['yt-status'], ['yt-cleanup'], ['status']]);
});

test('disconnect during a pending local permission prompt cannot re-enable Safari later', async t => {
  let start, finish;
  const began = new Promise(resolve => { start = resolve; });
  const prompt = new Promise(resolve => { finish = resolve; });
  const { send, calls, folder } = await fixture(t, command => {
    assert.equal(command, 'yt-access');
    start();
    return prompt;
  });
  const enable = send('/mac/youtube', { data: { enabled: true } });
  await began;
  const disable = await send('/mac/youtube', { data: { enabled: false } });
  finish({ ok: true });
  assert.equal(disable.status, 200);
  assert.equal((await enable).status, 409);
  assert.equal(createSettings(folder).youtube(), false);
  assert.deepEqual(calls, [['yt-access']]);
});

test('the Mac controls page is public, its live state requires a PIN and permission requests stay on the Mac', async t => {
  const {send,remote,pair,calls}=await fixture(t,cmd=>{
    if(cmd==='mac-volume')return {ok:true,volume:43};
    if(cmd==='sys-status')return {ok:true,muted:true,accessibility:false,outputs:[],dark:true,recording:false};
    return {ok:true,captureReady:false};
  });
  for (const path of ['/controls','/controls.mjs','/controls.css']) assert.equal(await remote(path),200);
  assert.match((await send('/controls')).text,/id="controlsPage"/);
  for (const path of ['/api/controls','/api/favorites']) assert.equal(await remote(path),401);
  const cookie=await pair();
  for (const path of ['/mac/favorites','/favorites.mjs']) assert.equal(await remote(path,{cookie}),404);
  for (const path of ['/mac/favorites','/mac/record-access'])
    assert.equal(await remote(path,{cookie,data:{}}),404);
  assert.deepEqual(calls,[]);
  assert.equal((await send('/mac/record-access',{data:{}})).status,200);
  const status=JSON.parse((await send('/api/controls',{cookie})).text);
  assert.equal(status.volume,43);
  assert.equal(status.muted,true);
  assert.equal(status.dark,true);
  assert.equal(status.recording,false);
  assert.equal(await remote('/api/controls',{cookie}),200);
  assert.deepEqual(calls,[['rec-access'],['sys-status'],['mac-volume']]);
});

test('only fixed controls and well-formed device IDs pass through to the helper',async t=>{
  const {remote,pair,calls,advance}=await fixture(t);
  const cookie=await pair();
  const act=data=>remote('/api/action',{cookie,data});
  const keys=['sys-left','sys-right','sys-mute','sys-dark','sys-focus','sys-lock','sys-sleep',
    'sys-screenshot','sys-record','sys-stop-record','rec-start','rec-stop'];
  for(const action of keys) assert.equal(await remote('/api/action',{data:{action}}),401);
  for(const action of ['rec-access','rec-status','sys-status','sys-run','sys-output:5','fav-apps','fav-paste:YWJj',
      'fav-quit:com.apple.Safari','fav-open:com.apple.Safari','sys-lock\nsys-sleep',['sys-lock']])
    assert.equal(await act({action}),400);
  for (const id of [undefined,null,0,true,'0','4294967296','-1','1\n','22 ','18:37','1.5','001',['2']])
    assert.equal(await act({action:'sys-output',id}),400);
  assert.deepEqual(calls,[]);
  for(const action of keys) {
    assert.equal(await act({action}),200);
    assert.equal(await act({action}),429);
    advance(120);
  }
  assert.equal(await act({action:'sys-output',id:'77'}),200);
  assert.deepEqual(calls,[...keys.map(c=>[c]),['sys-output:77']]);
});

test('only locally selected apps and phrase keys are usable, phrase contents never leave the Mac',async t=>{
  const apps=[{id:'com.apple.Safari',name:'Safari',running:true},{id:'com.apple.Notes',name:'메모',running:false}];
  const {send,remote,pair,calls,advance}=await fixture(t,cmd=>cmd==='fav-apps'?{ok:true,apps}:{ok:true});
  const cookie=await pair();
  const act=data=>remote('/api/action',{cookie,data});
  const secret='여기는 맥에만 보이는 문장';
  const config={selected:['com.apple.Notes'],phrases:[{label:'인사',text:secret},{label:'긴 문장',text:'가'.repeat(500)}]};
  const save=data=>send('/mac/favorites',{data});
  assert.equal((await save({selected:['unknown'],phrases:[]})).status,400);
  assert.equal((await save(config)).status,200);
  const local=JSON.parse((await send('/mac/favorites')).text);
  assert.equal(local.phrases[0].text,secret);
  const {text}=await send('/api/favorites',{cookie});
  assert.ok(!text.includes(secret)&&!text.includes('Safari'));
  const visible=JSON.parse(text);
  const {key}=visible.phrases[0];
  assert.deepEqual(visible.apps,[apps[1]]);
  assert.deepEqual(visible.phrases[0],{key,label:'인사'});
  assert.equal(await act({action:'fav-open',id:'com.apple.Safari'}),400);
  assert.equal(await act({action:'fav-quit',id:['com.apple.Notes']}),400);
  assert.equal(await act({action:'fav-paste',text:'fake'}),400);
  assert.equal(await act({action:'fav-open',id:'com.apple.Notes'}),200);
  advance(150);
  assert.equal(await act({action:'fav-quit',id:'com.apple.Notes'}),200);
  advance(150);
  assert.equal(await act({action:'fav-paste',key,text:'fake'}),200);
  assert.deepEqual(calls.slice(-3),[['fav-open:com.apple.Notes'],['fav-quit:com.apple.Notes'],
    ['fav-paste:'+Buffer.from(secret).toString('base64')]]);
  assert.equal((await save({selected:[],phrases:[]})).status,200);
  advance(150);
  assert.equal(await act({action:'fav-paste',key}),400);
  assert.equal(await act({action:'fav-open',id:'com.apple.Notes'}),400);
});

test('Mac-only editor stores pages, exposes only permitted keys, and restores backups without revoking pairing',async t=>{
  const apps=[{id:'com.apple.Notes',name:'메모'},{id:'com.spotify.client',name:'Spotify'},{id:'com.example.local',name:'개인앱'}];
  const {send,remote,pair,calls}=await fixture(t,op=>op==='fav-apps'?{ok:true,apps}:{ok:true});
  for(const path of ['/editor','/editor.html','/editor.css','/editor.mjs','/mac/layout','/mac/backup']) {
    assert.equal(await remote(path),404,path);
    assert.equal((await send(path)).status,200,path);
  }
  for(const path of ['/api/layout','/api/context']) assert.equal(await remote(path),401);
  for(const path of ['/pad.css','/pad.mjs','/catalog.mjs','/standby.css','/standby.mjs']) assert.equal(await remote(path),200);
  const cookie=await pair();
  const api=async path=>JSON.parse((await send('/api/'+path,{cookie})).text);
  const local=async path=>JSON.parse((await send('/mac/'+path)).text);
  const phrase='태블릿에 보내지 않을 문장';
  const saveSettings=await send('/mac/favorites',{data:{selected:['com.apple.Notes'],phrases:[{label:'인사',text:phrase}]}});
  assert.equal(saveSettings.status,200);
  const {revision,layout,phrases}=await local('layout');
  const backup=await send('/mac/backup');
  assert.match(backup.headers['content-disposition'],/attachment; filename="MacDeck-.*.json"/);
  assert.equal(JSON.parse(backup.text).favorites.phrases[0].text,phrase);
  const b={label:'메모',tap:'fav-open:com.apple.Notes',hold:'fav-paste:'+phrases[0].key,icon:'text',color:'mint'};
  layout.pages.push({id:'p-sample',title:'수업 준비',buttons:[b,...Array(9).fill(null)]});
  layout.pages[0].buttons[0].hold='page:p-sample';
  const payload={revision,layout};
  assert.notEqual(await remote('/mac/layout',{cookie,data:payload}),200);
  assert.notEqual(await remote('/mac/restore',{cookie,data:{backup:JSON.parse(backup.text),revision}}),200);
  assert.equal((await send('/mac/layout',{data:payload,headers:{origin:'http://foreign.test'}})).status,403);
  const result=await send('/mac/layout',{data:payload});
  assert.equal(result.status,200);
  assert.equal((await send('/mac/layout',{data:payload})).status,400);
  const data=await api('layout');
  assert.equal(data.layout.pages.at(-1).buttons[0].tap,b.tap);
  assert.equal(data.layout.pages.at(-1).buttons[0].hold,b.hold);
  assert.equal(data.layout.rules,undefined);
  assert.ok(!JSON.stringify(data).includes(phrase));
  assert.ok(!JSON.stringify(data).includes('com.example.local'));
  assert.equal((await remote('/p-sample',{cookie})),200);
  assert.equal((await api('context')).revision,data.layout.revision);
  const reply=await send('/mac/restore',{data:{backup:JSON.parse(backup.text),revision:data.layout.revision}});
  assert.equal(reply.status,200);
  assert.equal((await api('layout')).layout.pages.length,4);
  assert.ok(calls.every(([c])=>['fav-apps','sys-front'].includes(c)));
});

test('app context follows opt-in and never exposes the front app or accepts internal commands',async t=>{
  let app='com.spotify.client';
  const {pair,calls,send,remote,advance}=await fixture(t,op=>{
    if (op==='fav-apps')return {ok:true,apps:[{id:'com.spotify.client',name:'Spotify'}]};
    if (op.startsWith('sys-front'))return {ok:true,app,youtube:true};
    return {ok:true};
  });
  const cookie=await pair();
  for(const action of ['sys-front','sys-front-video','page:home','idle','sys-record:1']) {
    assert.equal(await remote('/api/action',{cookie,data:{action}}),400);
  }
  const read=async()=>JSON.parse((await send('/api/context',{cookie})).text);
  const first=await read();
  assert.equal(first.target,'spotify');
  assert.deepEqual(Object.keys(first).sort(),['ok','revision','target']);
  assert.deepEqual(calls,[['sys-front']]);
  app='com.apple.Safari';
  advance(1000);
  assert.equal((await read()).target,null);
  await send('/mac/youtube',{data:{enabled:true}});
  advance(1000);
  assert.equal((await read()).target,'youtube');
  assert.deepEqual(calls.at(-1),['sys-front-video']);
  const {revision,layout}=JSON.parse((await send('/mac/layout')).text);
  layout.auto=false;
  assert.equal((await send('/mac/layout',{data:{revision,layout}})).status,200);
  const count=calls.length;
  advance(1500);
  assert.equal((await read()).target,null);
  assert.equal(calls.length,count);
});
