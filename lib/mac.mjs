import { isControl, invokeControl } from "./controls.mjs";
import { createInterface } from 'node:readline';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const helper = fileURLToPath(new URL('../build/MacDeck.app/Contents/MacOS/MacDeck', import.meta.url));
// Only these Safari controls can be requested by paired devices, after Mac opt-in.
export const youtubeButtons = new Set(['yt-toggle','yt-back','yt-forward','yt-next','yt-caption',
  'yt-fullscreen','yt-loop-a','yt-loop-b','yt-loop-off']);
export const youtubeSpeeds = new Set([0.5, 0.75, 1, 1.5, 2]);
const commands = new Set(['school', 'safari', 'youtube', 'spotify', 'finish', 'check', 'status', 'request-access',
  'sp-playing','sp-toggle','sp-pause','sp-prev','sp-next','sp-shuffle','sp-repeat','sp-back','sp-forward',
  'mac-volume','yt-subs','yt-later','yt-access','yt-pause','yt-status','yt-cleanup',
  ...youtubeButtons, ...Array.from(youtubeSpeeds, value => 'yt-speed:' + value)]);

const connected = process.argv.includes('--bridge');
const pendingReplies = new Map();
let sequence = 0;
if (connected) {
  const input = createInterface({ input: process.stdin, terminal: false });
  input.on('line', line => {
    const { id, result } = JSON.parse(line);
    pendingReplies.get(id)?.(result);
  });
  input.on('close', () => process.exit(0));
}
function bridge(command, timeout) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => {
      pendingReplies.delete(id);
      reject(new Error('MacDeck timed out'));
    }, timeout);
    pendingReplies.set(id, result => {
      pendingReplies.delete(id);
      clearTimeout(timer);
      resolve(result);
    });
    process.stdout.write(id + ' ' + command + '\n');
  });
}

export async function invoke(command) {
  if (isControl(command)) return invokeControl(command);
  if (typeof command !== 'string' || (!commands.has(command) &&
      !/^(?:sp|mac)-volume:(?:100|[1-9]?[0-9])$/.test(command) &&
      !/^sp-playlist:[a-zA-Z0-9]{22}(?::[a-zA-Z0-9]{22})?$/.test(command)))
    throw new Error('Unknown command');
  try {
    const timeout = ['check', 'status', 'sp-playing', 'mac-volume', 'yt-status', 'yt-pause', 'yt-cleanup', 'sp-pause'].includes(command) ? 7000 : 90000;
    if (connected) return await bridge(command, timeout);
    const { stdout } = await run(helper, [command], {
      timeout,
      maxBuffer: 65536,
    });
    return JSON.parse(stdout);
  } catch (e) {
    console.error('MacDeck helper', command, e.code ?? e.name);
    return { ok: false, code: 'helper', message: '맥에서 Mac Deck 실행 상태와 권한을 확인해 주세요.' };
  }
}

// Share one in-flight read across clients and the opt-in background monitor.
export function cachedRead(read, ttl) {
  let pending, value, until = 0, epoch = 0;
  return Object.assign(async () => {
    if (Date.now() < until) return value;
    const started = epoch;
    if (!pending) pending = Promise.resolve(read()).then(result => {
      if (started === epoch) { value = result; until = Date.now() + ttl; }
      return result;
    }).finally(() => { if (started === epoch) pending = null; });
    return pending;
  }, { clear() { epoch++; until = 0; pending = null; } });
}
