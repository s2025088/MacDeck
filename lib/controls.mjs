import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const controls = new Set(['sys-dark', 'sys-focus', 'sys-mute', 'sys-left', 'sys-right',
  'sys-screenshot', 'sys-record', 'sys-stop-record', 'sys-lock', 'sys-sleep',
  'rec-start', 'rec-stop']);

export function controlCommand(data, favorites) {
  if (controls.has(data.action)) return data.action;
  if (data.action === 'sys-output' && typeof data.id === 'string' &&
      /^[1-9][0-9]{0,9}$/.test(data.id) && Number(data.id) <= 0xffffffff)
    return 'sys-output:' + data.id;
  return favorites.command(data);
}

const executable = fileURLToPath(new URL('../build/DeckControls', import.meta.url));
const internal = new Set(['sys-front', 'sys-front-video', 'sys-status', 'fav-apps', 'rec-status', 'rec-access']);
export function isControl(command) {
  return typeof command === 'string' && (controls.has(command) || internal.has(command) ||
    /^sys-output:[1-9][0-9]{0,9}$/.test(command) ||
    /^fav-(?:open|quit):[a-zA-Z0-9._-]{1,200}$/.test(command) ||
    /^fav-paste:[a-zA-Z0-9+/]{1,2668}={0,2}$/.test(command));
}

// Keep the helper alive while the controls are displayed or recording is
// active. No command, app name or phrase goes on a process command line.
let worker, serial = 0;
function launch() {
  const child = spawn(executable, [], {stdio:['pipe','pipe','inherit']});
  const pending = new Map();
  const ref = {child, pending, recording:false};
  function idle() {
    clearTimeout(ref.timer);
    if (pending.size || worker !== ref) return;
    if (ref.recording) {
      // The user may stop recording from the menu bar after leaving the deck.
      ref.timer = setTimeout(() => {
        if (worker === ref) void invokeControl('rec-status');
      }, 60000).unref();
      return;
    }
    ref.timer = setTimeout(() => {
      if (worker === ref) worker = null;
      child.stdin.end();
    }, 90000).unref();
  }
  const closed = () => {
    if (worker === ref) worker = null;
    clearTimeout(ref.timer);
    for (const resolve of [...pending.values()]) resolve();
  };
  child.on('error', closed);
  child.stdin.on('error', closed);
  child.once('exit', closed);
  const input = createInterface({input:child.stdout, terminal:false});
  input.on('line', line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (typeof message.result?.recording === 'boolean') ref.recording = message.result.recording;
    pending.get(message.id)?.(message.result);
    idle();
  });
  ref.idle = idle;
  return ref;
}

export function invokeControl(command) {
  if (!isControl(command)) throw new Error('Unknown control');
  const ref = worker ||= launch();
  clearTimeout(ref.timer);
  const slow = command === 'sys-dark' || command === 'rec-access';
  const id = ++serial;
  const failure = {ok:false, code:'control', message:'맥 조작 도우미가 응답하지 않아요. 맥 화면에서 권한 요청을 확인해 주세요.'};
  if (ref.pending.size >= 12) return Promise.resolve(failure);
  return new Promise(resolve => {
    function reply(result) {
      clearTimeout(timeout);
      ref.pending.delete(id);
      resolve(result || failure);
      ref.idle();
    }
    const timeout = setTimeout(() => reply(), slow ? 90000 : 12000);
    ref.pending.set(id,reply);
    ref.child.stdin.write(id + ' ' + (Date.now()+3500) + ' ' + command + '\n');
  });
}
