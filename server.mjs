import { createFavorites } from "./lib/favorites.mjs";
import { homedir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { accessControl } from './lib/access.mjs';
import { createDeck } from './lib/web.mjs';
import { detectWifiInterface, wifiAddress } from './lib/wifi.mjs';
import { createMedia } from './lib/media.mjs';
import { createSettings } from './lib/settings.mjs';
import { invoke } from './lib/mac.mjs';

const port = 4765;
const adminURL = 'http://127.0.0.1:' + port + '/';
const state = join(homedir(), 'Library/Application Support/MacDeck/state');
const access = accessControl(state);
const settings = createSettings(state);
let device, active, url = null;
const currentWifi = () => device ? wifiAddress(undefined, device) : null;
const media = createMedia(invoke, settings);
const listen = createDeck({ access, settings, folder:state, favorites: createFavorites(state), media, invoke, connection: () => url, currentWifi });
const admin = listen();
admin.listen(port, '127.0.0.1');
await once(admin, 'listening');
console.error('Mac Deck', adminURL);

async function rebind() {
  if (!device) device = await detectWifiInterface();
  const wifi = currentWifi();
  if (wifi?.address === active?.address) return;
  if (active) {
    url = null;
    active.server.close();
    active.server.closeAllConnections();
    active = null;
  }
  if (!wifi) return;
  const server = listen(wifi);
  active = { address: wifi.address, server };
  server.on('error', error => {
    if (active?.server === server) { active = null; url = null; }
    server.close();
    console.error('Wi-Fi', error.code);
  });
  server.listen(port, wifi.address, () => {
    if (active?.server === server) url = 'http://' + wifi.address + ':' + port + '/';
  });
}
await rebind();
setInterval(rebind, 4000);
setInterval(() => {
  if (settings.youtube()) media.monitor().catch(e => console.error('Media monitor', e.name));
}, 2200);
if (process.argv.includes('--show')) {
  execFile('/usr/bin/open', ['-a', 'Safari', adminURL], err => {
    if (err) console.error('Open the local dashboard in Safari', adminURL);
  });
}
