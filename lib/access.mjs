import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

const lifetime = 90 * 24 * 60 * 60;
const digest = token => createHash('sha256').update(token).digest('hex');
const newPin = () => String(randomInt(1000000)).padStart(6, '0');

// A fresh PIN is shown only to the local user. Previously paired devices keep
// their own random credential, of which only a digest is stored on disk.
export function accessControl(folder, clock = () => performance.now()) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, 'sessions.json');
  let pin = newPin();
  let sessions = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  sessions = sessions.filter(entry => entry.expires > Date.now()).slice(-12);
  const save = () => {
    writeFileSync(file + '.new', JSON.stringify(sessions), { mode: 0o600 });
    renameSync(file + '.new', file);
  };
  let failures = [];
  const held = new Map();
  return {
    pin: () => pin,
    reset() {
      pin = newPin();
      sessions = [];
      failures = [];
      held.clear();
      save();
    },
    pair(ip, attempt) {
      const now = clock();
      failures = failures.filter(item => now - item.when < 60000);
      if (failures.length >= 25 || failures.filter(item => item.ip === ip).length >= 5)
        return { status: 429, message: '입력 횟수를 초과했어요. 1분 후 다시 시도해 주세요.' };
      if (typeof attempt !== 'string' || !/^\d{6}$/.test(attempt) ||
          !timingSafeEqual(Buffer.from(pin), Buffer.from(attempt))) {
        failures.push({ ip, when: now });
        return { status: 401, message: 'PIN이 일치하지 않아요. 맥 화면을 확인해 주세요.' };
      }
      const token = randomBytes(32).toString('hex');
      sessions = sessions.filter(entry => entry.expires > Date.now()).slice(-11);
      sessions.push({ hash: digest(token), expires: Date.now() + lifetime * 1000 });
      save();
      return { status: 200, cookie: `md_home=${token}; Path=/api/; HttpOnly; SameSite=Strict; Max-Age=${lifetime}` };
    },
    identify(cookie = '') {
      const match = /(?:^|;\s*)md_home=([\da-f]{64})(?:;|$)/.exec(cookie);
      if (!match) return null;
      const hash = digest(match[1]);
      return sessions.some(item => item.hash === hash && item.expires > Date.now()) ? hash : null;
    },
    startHold(session) {
      const now = clock();
      for (const [key, value] of held) if (now - value.start > 5000) held.delete(key);
      const id = randomBytes(16).toString('hex');
      held.set(session, { start: now, id });
      return id;
    },
    confirmHold(session, id) {
      const current = held.get(session);
      if (!current || current.id !== id) return false;
      const elapsed = clock() - current.start;
      if (elapsed < 1000) return false;
      held.delete(session);
      return elapsed <= 5000;
    },
  };
}
