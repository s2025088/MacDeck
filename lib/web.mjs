import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import qr from 'qrcode-generator';
import { cachedRead } from './mac.mjs';
import { createSettings } from './settings.mjs';
import { createMedia, commandFor } from './media.mjs';
import { isLocalPeer } from './wifi.mjs';
import { createFavorites } from './favorites.mjs';
import { controlCommand } from './controls.mjs';
import { createLayout } from './layout.mjs';

const types = { html: 'text/html', mjs: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', png:'image/png', webmanifest:'application/manifest+json' };
const publicFiles = ['home.html', 'deck.mjs', 'deck.css', 'base.css', 'mark.svg', 'wave.svg',
  'spotify.css', 'spotify.mjs', 'youtube.css', 'youtube.mjs', 'controls.css', 'controls.mjs',
  'phone.html', 'phone.css','phone.mjs','phone.webmanifest','phone-icon.png',
  'catalog.mjs', 'pad.mjs', 'pad.css', 'standby.mjs', 'standby.css'];
const privateFiles = ['mac.html', 'mac.mjs', 'mac.css', 'favorites.mjs','editor.html','editor.css','editor.mjs'];
const assets = new Map();
function asset(name) {
  if (!assets.has(name)) assets.set(name, readFileSync(new URL('../public/' + name, import.meta.url)));
  return assets.get(name);
}

// Media controls use a separate allowlist in media.mjs.
export const homeActions = new Set(['school', 'safari', 'youtube', 'spotify', 'finish', 'yt-subs', 'yt-later']);
const security = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https://i.scdn.co https://i.ytimg.com; manifest-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};
async function body(req, local) {
  const limit = local && ['/mac/layout','/mac/restore'].includes(req.url) ? 256*1024 :
    local && req.url === '/mac/favorites' ? 48 * 1024 : req.url === '/mac/playlists/add' ? 1536 : 512;
  let size = 0, chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('Large request');
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString());
  if (data === null || Array.isArray(data) || typeof data !== 'object') throw new Error('JSON object required');
  return data;
}

export function createDeck({ access, invoke, connection, currentWifi, settings = createSettings(),
                             favorites = createFavorites(), media = createMedia(invoke,settings), folder }) {
  const layout = createLayout({folder,settings,favorites,invoke});
  const front = cachedRead(() => invoke(settings.youtube() ? 'sys-front-video' : 'sys-front'), 700);
  let cachedUrl, svg;
  function qrImage(url) {
    if (url !== cachedUrl) {
      const code = qr(0, 'M');
      code.addData(url);
      code.make();
      svg = code.createSvgTag({ scalable: true, cellSize: 4, margin: 16 });
      cachedUrl = url;
    }
    return svg;
  }
  let running = false, last = 0, youtubeRequest = 0;
  const check = cachedRead(() => invoke('check'), 15000);
  const capture = cachedRead(() => invoke('rec-status'), 15000);
  const controls = cachedRead(async () => {
    const [state, audio] = await Promise.all([invoke('sys-status'), invoke('mac-volume')]);
    return { ...state, volume:audio.ok ? audio.volume : null };
  }, 700);
  // Helpers for the local dashboard are separate from remote action dispatch.
  return function listener(wifi = null) {
    const local = wifi === null;
    const address = local ? '127.0.0.1' : wifi.address;
    async function handle(req, res) {
      const send = (code, data, type, extra = {}) => {
        res.writeHead(code, { ...security, 'Content-Type': type + '; charset=utf-8', ...extra });
        res.end(data);
      };
      const json = (code, data, extra) => send(code, JSON.stringify(data), 'application/json', extra);
      const fail = (code, message = '요청을 처리할 수 없어요.') => json(code, { ok: false, message });
      const peer = req.socket.remoteAddress;
      const current = local ? null : currentWifi();
      const host = address + ':' + req.socket.localPort;
      if (req.headers.host !== host || req.socket.localAddress !== address ||
          (local ? peer !== '127.0.0.1' : current?.address !== address || !isLocalPeer(peer, current)))
        return fail(403);

      const path = req.url;
      if (req.method === 'GET') {
        const name = path === '/' ? (local ? 'mac.html' : 'home.html') :
          local && (path === '/editor' || path === '/editor/') ? 'editor.html' :
          /^\/p-[a-z0-9]{6,24}$/.test(path) ? 'home.html' :
          path === '/home' || path === '/spotify' || path === '/youtube' || path === '/controls' ? 'home.html' :
          path === '/phone' || path === '/phone/' ? 'phone.html' : path.slice(1);
        if (publicFiles.includes(name) || (local && privateFiles.includes(name)))
          return send(200, asset(name), types[name.split('.').pop()]);
        if (local && path === '/mac/info') {
          const [ready,record] = await Promise.all([check(),capture()]);
          return json(200, { url: connection(), pin: access.pin(), installed: ready.installed,
                             accessibility: ready.accessibility, captureReady:record.captureReady, ok: ready.ok });
        }
        if (local && path === '/mac/qr.svg' && connection())
          return send(200, qrImage(connection()), types.svg);
        if (local && path === '/mac/phone.svg' && connection())
          return send(200, qrImage(connection() + 'phone'), types.svg);
        if (local && path === '/mac/media')
          return json(200, { ok:true, playlists:settings.choices(), youtube:settings.youtube() });
        if (local && path === '/mac/favorites') return json(200, await favorites.admin(invoke));
        if (local && path === '/mac/layout') return json(200, await layout.admin());
        if (local && path === '/mac/backup') {
          const backup = await layout.backup();
          if (!backup.ok) return fail(500,backup.message);
          const filename = 'MacDeck-' + new Date().toISOString().slice(0,10) + '.json';
          return json(200,backup,{'Content-Disposition':'attachment; filename="'+filename+'"'});
        }
        if (path === '/api/layout' || path === '/api/context') {
          if (!access.identify(req.headers.cookie)) return fail(401);
          if (path === '/api/layout') {
            const extras = await favorites.publicData(invoke);
            return json(200,{ok:true,layout:layout.publicData(), ...extras, playlists:settings.choices()});
          }
          const status = layout.auto() ? await front() : null;
          return json(200,{ok:true,revision:layout.revision(),
            target:status?.ok ? layout.target(status.app,settings.youtube() && status.youtube===true) : null});
        }
        if (path === '/api/controls' || path === '/api/favorites') {
          if (!access.identify(req.headers.cookie)) return fail(401);
          return json(200, path === '/api/controls' ? await controls() : await favorites.publicData(invoke));
        }
        if (path === '/api/status' || path === '/api/phone') {
          if (!access.identify(req.headers.cookie)) return fail(401);
          return json(200, path === '/api/phone' ? await media.phone() : await media.status());
        }
        return fail(404);
      }

      if (req.method !== 'POST') return fail(405);
      if (req.headers.origin !== 'http://' + host || req.headers['content-type'] !== 'application/json')
        return fail(403);
      let data;
      try { data = await body(req,local); } catch { return fail(400); }
      if (local && (path === '/mac/layout' || path === '/mac/restore')) {
        const restore = path === '/mac/restore';
        const reply = restore ? await layout.restore(data) : await layout.save(data);
        if (reply.ok && restore) media.clear();
        return json(reply.ok ? 200 : 400,reply);
      }
      if (local && path === '/mac/favorites') {
        const reply = await favorites.save(data,invoke);
        return json(reply.ok ? 200 : 400, reply);
      }
      if (local && path === '/mac/record-access') {
        const result = await invoke('rec-access');
        capture.clear();
        controls.clear();
        return json(200,result);
      }
      if (local && (path === '/mac/playlists/add' || path === '/mac/playlists/remove')) {
        const error = path.endsWith('/add') ? settings.add(data) : settings.remove(data.key);
        return error ? fail(400,error) : json(200,{ok:true, playlists:settings.choices()});
      }
      if (local && path === '/mac/youtube' && typeof data.enabled === 'boolean') {
        const request = ++youtubeRequest;
        if (!data.enabled) {
          // Revoke first. A closed or unresponsive tab must never keep access enabled.
          const wasEnabled = settings.youtube();
          settings.setYoutube(false);
          media.clear();
          const cleaned = !wasEnabled || (await invoke('yt-cleanup')).ok;
          return json(200, { ok:true, youtube:settings.youtube(), message:cleaned
            ? '유튜브 연결을 껐어요.'
            : '유튜브 연결을 껐어요. 구간 반복이 계속되면 Safari에서 영상을 새로고침해 주세요.' });
        }
        const result = await invoke('yt-access');
        if (request !== youtubeRequest)
          return json(409, { ok:false, youtube:settings.youtube(), message:'맥에서 연결 설정을 다시 확인해 주세요.' });
        if (result.ok) { settings.setYoutube(true); media.clear(); }
        return json(200, { ok:result.ok, message:result.message, youtube:settings.youtube() });
      }
      if (local && path === '/mac/reset') {
        access.reset();
        return json(200, { ok: true });
      }
      if (local && path === '/mac/access') {
        const result = await invoke('request-access');
        check.clear();
        controls.clear();
        return json(200, result);
      }
      if (path === '/api/pair') {
        const result = access.pair(peer, data.pin);
        if (result.status !== 200) return fail(result.status, result.message);
        return json(200, { ok: true }, { 'Set-Cookie': result.cookie });
      }
      const session = access.identify(req.headers.cookie);
      if (!session) return fail(401);
      if (path === '/api/hold') return json(200, { ok: true, id: access.startHold(session) });
      if (path !== '/api/action') return fail(404);
      const home = homeActions.has(data.action);
      const control = controlCommand(data,favorites);
      const command = home ? data.action : control || commandFor(data, settings);
      if (!command && typeof data.action === 'string' && data.action.startsWith('yt-') && !settings.youtube())
        return fail(400, '맥의 Mac Deck에서 Safari 연결하기를 먼저 눌러 주세요.');
      if (!command) return fail(400);
      if (data.action === 'finish' && !access.confirmHold(session, data.id))
        return fail(409, '끝내기는 1초 동안 눌러 주세요.');
      if (running || Date.now() - last < (home ? 450 : 120)) return fail(429, '맥이 처리 중이에요. 잠시 후 다시 눌러 주세요.');
      running = true;
      last = Date.now();
      try {
        const result = control ? await invoke(control) : await media.act(command);
        if (control || data.action === 'mac-volume') controls.clear();
        return json(200, result);
      } finally { running = false; }
    }
    const server = createServer({ requestTimeout: 12000, headersTimeout: 8000, maxHeaderSize: 8192 },
      (req, res) => handle(req, res).catch(err => {
        console.error('Request failed', err.code ?? err.name);
        if (!res.headersSent) res.writeHead(500, security);
        res.end();
      }));
    server.maxConnections = 40;
    return server;
  };
}
