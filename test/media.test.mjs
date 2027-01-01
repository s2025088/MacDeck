import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chooseSource, createMedia } from '../lib/media.mjs';
import { createSettings } from '../lib/settings.mjs';

const playlist = 'aB1234567890cD12345678';
const track = 'eF0123456789gH01234567';

test('playlist settings accept only the intended Spotify item type and ID', () => {
  const settings = createSettings();
  const good = { name: '공부', link: 'spotify:playlist:' + playlist };
  for (const link of [null, {}, [good.link], playlist, good.link + 'x', good.link.slice(0, -1),
    good.link.slice(0, -1) + '_', 'spotify:track:' + track, 'spotify:album:' + playlist,
    'http://open.spotify.com/playlist/' + playlist, 'https://open.spotify.com:404/playlist/' + playlist,
    'https://name@open.spotify.com/playlist/' + playlist, 'https://open.spotify.com.invalid/playlist/' + playlist,
    'https://open.spotify.com/track/' + track, 'https://open.spotify.com/playlist/' + playlist + '/extra']) {
    assert.ok(settings.add({ ...good, link }));
  }
  for (const start of [playlist, good.link, 'spotify:track:' + track + 'x', 'https://example.invalid/track/' + track]) {
    assert.ok(settings.add({ ...good, track: start }));
  }
  for (const name of [null, '   ', 'line\nbreak', 'a'.repeat(41)]) assert.ok(settings.add({ ...good, name }));
  assert.deepEqual(settings.choices(), []);
});

test('saved choices keep their keys across edits, restarts and YouTube opt-in changes', t => {
  const folder = mkdtempSync(join(tmpdir(), 'macdeck-media-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const first = createSettings(folder);
  assert.equal(first.youtube(), false);
  assert.equal(first.add({ name: ' 공부 ', link: 'spotify:playlist:' + playlist }), null);
  const [{ key }] = first.choices();
  assert.deepEqual(first.choices(), [{ key, name: '공부' }]);
  assert.equal(first.command(key), 'sp-playlist:' + playlist);
  first.setYoutube(true);
  assert.equal(first.add({ name: '집중', link: 'https://open.spotify.com/intl-ko/playlist/' + playlist + '/?si=test',
    track: 'https://open.spotify.com/track/' + track + '?si=test' }), null);
  assert.equal(statSync(join(folder, 'media.json')).mode & 0o777, 0o600);
  const second = createSettings(folder);
  assert.equal(second.youtube(), true);
  assert.deepEqual(second.choices(), [{ key, name: '집중' }]);
  assert.equal(second.command(key), 'sp-playlist:' + playlist + ':' + track);
  assert.equal(second.remove(key), null);
  assert.ok(second.remove(key));
  assert.equal(createSettings(folder).command(key), null);
});

function fixture(t) {
  let now = 10_000;
  t.mock.method(Date, 'now', () => now);
  const settings = createSettings();
  settings.setYoutube(true);
  const calls = [];
  const sp = { ok: true, playing: false, volume: 18, track: { title: '음악' }, position: 10, duration: 100 };
  const yt = { ok: true, playing: false, track: { title: '영상' }, position: 20, duration: 200, rate: 1.5 };
  const output = { ok: true, volume: 62 };
  const media = createMedia(async command => {
    calls.push(command);
    if (command === 'status') return { ...sp };
    if (command === 'yt-status') return { ...yt };
    if (command === 'mac-volume') return { ...output };
    if (command.startsWith('mac-volume:')) output.volume = Number(command.split(':')[1]);
    else if (command.startsWith('sp-volume:')) sp.volume = Number(command.split(':')[1]);
    else if (command === 'sp-pause') sp.playing = false;
    else if (command === 'yt-pause') yt.playing = false;
    else if (command === 'sp-toggle') sp.playing = !sp.playing;
    else if (command === 'yt-toggle') yt.playing = !yt.playing;
    else if (command.startsWith('sp-playlist:')) sp.playing = true;
    else assert.fail('unexpected command ' + command);
    return { ok: true };
  }, settings);
  return { sp, yt, calls, media, output, advance: ms => { now += ms; } };
}

test('source selection handles empty, paused, and simultaneous sessions', () => {
  const paused = { track: {} }, active = { ...paused, playing: true };
  assert.equal(chooseSource({}, {}, 'youtube'), null);
  assert.equal(chooseSource(paused, paused, 'youtube'), 'youtube');
  assert.equal(chooseSource(paused, {}, 'youtube'), 'spotify');
  assert.equal(chooseSource(active, paused, 'youtube', 'youtube'), 'spotify');
  assert.equal(chooseSource(active, active, 'youtube'), 'youtube');
  assert.equal(chooseSource(active, active, 'youtube', 'spotify'), 'spotify');
});

test('the newly playing source pauses the other one in either direction', async t => {
  const { media, sp, yt, calls, advance } = fixture(t);
  sp.playing = true;
  assert.equal((await media.phone()).source, 'spotify');
  yt.playing = true;
  advance(3000);
  const [phone, deck] = await Promise.all([media.phone(), media.status()]);
  assert.equal(phone.source, 'youtube');
  assert.equal(phone.track.title, '영상');
  assert.equal(phone.rate, 1.5);
  assert.equal(phone.position, 20);
  assert.equal(phone.duration, 200);
  assert.equal(deck.playing, false);
  assert.equal(deck.track.title, '음악');
  assert.equal(sp.playing, false);
  assert.equal(yt.playing, true);
  advance(3000);
  await media.act('sp-playlist:' + playlist);
  assert.equal((await media.phone()).source, 'spotify');
  assert.equal(yt.playing, false);
  assert.equal(sp.playing, true);
  assert.deepEqual(calls.filter(command => command.endsWith('-pause')), ['sp-pause', 'yt-pause']);
});

test('phone pause and resume follow the last active player even when both have metadata', async t => {
  const { media, sp, yt, calls, advance } = fixture(t);
  yt.playing = true;
  for (const [player, command] of [[yt, 'yt-toggle'], [sp, 'sp-toggle']]) {
    await media.act('phone-toggle');
    assert.equal(calls.at(-1), command);
    assert.equal(player.playing, false);
    await media.act('phone-toggle');
    assert.equal(calls.at(-1), command);
    assert.equal(player.playing, true);
    await media.phone();
    advance(3000);
    yt.playing = false;
    sp.playing = true;
  }
});

test('phone reads system volume separately from Spotify and shares cached playback status', async t => {
  const { media, output, calls, advance } = fixture(t);
  const [phone, deck] = await Promise.all([media.phone(), media.status()]);
  assert.equal(phone.volume, 62);
  assert.equal(deck.volume, 18);
  assert.deepEqual(calls, ['status', 'yt-status', 'mac-volume']);
  await media.act('sp-volume:0');
  assert.equal((await media.status()).volume, 0);
  assert.equal((await media.phone()).volume, 62);
  await media.act('mac-volume:100');
  assert.equal((await media.phone()).volume, 100);
  assert.equal((await media.status()).volume, 0);
  output.ok = false;
  advance(1000);
  assert.equal((await media.phone()).volume, null);
});

test('background monitor is opt-in, stays quiet while Spotify is idle and works without a phone', async t => {
  let now = 10000;
  t.mock.method(Date,'now',()=>now);
  const calls = [], settings = createSettings();
  let sp = false, yt = true;
  const media = createMedia(async command => {
    calls.push(command);
    if (command === 'sp-playing') return {ok:true,playing:sp,safari:true};
    if (command === 'yt-status') return {ok:true,playing:yt};
    if (command === 'status') return {ok:true,playing:sp};
    if (command === 'yt-pause') yt = false;
    if (command === 'sp-pause') sp = false;
    return {ok:true};
  },settings);
  await media.monitor();
  assert.deepEqual(calls,[]);
  settings.setYoutube(true);
  await media.monitor();
  assert.deepEqual(calls,['sp-playing']);
  sp = true;
  await media.monitor();
  assert.equal(yt,false);
  assert.equal(sp,true);
  yt = true;
  now += 2200;
  await media.monitor();
  assert.equal(yt,true);
  assert.equal(sp,false);
  settings.setYoutube(false);
  sp = true;
  now += 2200;
  await media.monitor();
  assert.ok(yt && sp);
});

test('confirmed YouTube playback wins immediately and a quick switch to Spotify is respected', async t => {
  t.mock.method(Date, 'now', () => 10_000);
  const settings = createSettings();
  settings.setYoutube(true);
  const calls = [];
  let sp = true, yt = false;
  const media = createMedia(async command => {
    calls.push(command);
    if (command === 'status') return { ok: true, playing: sp };
    if (command === 'yt-status') return { ok: true, playing: yt };
    if (command === 'yt-next') {
      yt = true;
      return { ok: true, playing: true };
    }
    if (command === 'sp-toggle') sp = !sp;
    if (command === 'sp-pause') sp = false;
    if (command === 'yt-pause') yt = false;
    return { ok: true };
  }, settings);
  await media.status();
  await media.act('yt-next');
  assert.equal(sp, false);
  assert.equal(yt, true);
  await media.act('sp-toggle');
  const state = await media.status();
  assert.equal(state.playing, true);
  assert.equal(state.video.playing, false);
  assert.deepEqual(calls.filter(c => c.endsWith('-pause')), ['sp-pause', 'yt-pause']);
});

test('revocation while a read is pending suppresses video on the tablet and phone', async () => {
  const settings = createSettings();
  settings.setYoutube(true);
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const media = createMedia(async command => {
    if (command === 'yt-status') return pending;
    if (command === 'mac-volume') return { ok: true, volume: 20 };
    assert.equal(command, 'status');
    return { ok: true, playing: false };
  }, settings);
  const tablet = media.status(), phone = media.phone();
  settings.setYoutube(false);
  media.clear();
  release({ ok: true, playing: true, track: { title: '모의 영상' } });
  assert.equal((await tablet).video, null);
  const state = await phone;
  assert.equal(state.source, null);
  assert.equal(state.track, null);
});
