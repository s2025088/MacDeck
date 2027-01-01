import { cachedRead, youtubeButtons, youtubeSpeeds } from './mac.mjs';

export const buttons = new Set([
  'sp-toggle','sp-prev','sp-next','sp-shuffle','sp-repeat','sp-back','sp-forward'
]);

export function commandFor(data, settings) {
  if (buttons.has(data.action) || data.action === 'phone-toggle') return data.action;
  if (youtubeButtons.has(data.action)) return settings.youtube() ? data.action : null;
  if (data.action === 'yt-speed' && settings.youtube() && youtubeSpeeds.has(data.value))
    return 'yt-speed:' + data.value;
  if (data.action === 'sp-playlist') return settings.command(data.key);
  if ((data.action === 'sp-volume' || data.action === 'mac-volume') &&
      Number.isInteger(data.value) && data.value >= 0 && data.value <= 100)
    return data.action + ':' + data.value;
  return null;
}

// Return the most recent source when all playback stops, so the phone can resume it.
export function chooseSource(sp, yt, last, preferred) {
  if (sp.playing && yt.playing) return preferred || last || 'spotify';
  if (sp.playing) return 'spotify';
  if (yt.playing) return 'youtube';
  if (last === 'youtube' && yt.track) return last;
  if (last === 'spotify' && sp.track) return last;
  return sp.track ? 'spotify' : yt.track ? 'youtube' : null;
}

export function createMedia(invoke, settings) {
  let last = null, preferred = null, previous = {}, lastPause = null;
  let sampled = -Infinity, polling = false, revision = 0;
  const system = cachedRead(() => invoke('mac-volume'), 900);
  const sample = cachedRead(async () => {
    const reading = revision;
    sampled = Date.now();
    const [sp,video] = await Promise.all([invoke('status'), settings.youtube() ? invoke('yt-status') : {}]);
    // The Mac may have disconnected Safari while an earlier tab query was pending.
    const yt = settings.youtube() ? video : {};
    const started = sp.playing && !previous.sp ? 'spotify' : yt.playing && !previous.yt ? 'youtube' : null;
    const source = chooseSource(sp,yt,last,preferred || started);
    let warning;
    if (reading !== revision) return {sp,yt,source};
    // Throttle retries for the same source, never a quick switch back to the other one.
    if (sp.playing && yt.playing && (lastPause?.source !== source || Date.now() - lastPause.time > 1200)) {
      lastPause = { source, time: Date.now() };
      const pause = await invoke(source === 'youtube' ? 'sp-pause' : 'yt-pause');
      if (reading !== revision) return {sp,yt,source};
      if (!pause.ok) warning = pause.message;
      else if (source === 'youtube') sp.playing = false;
      else yt.playing = false;
    }
    previous = { sp:sp.playing, yt:yt.playing };
    preferred = null;
    if (source) last = source;
    return { sp,yt,source,warning };
  }, 950);

  return {
    clear() { revision++; sample.clear(); preferred = null; previous = {}; lastPause = null; },
    // After explicit Mac opt-in the newer player also wins when both web views sleep.
    async monitor() {
      if (polling || !settings.youtube() || Date.now() - sampled < 1850) return;
      polling = true;
      try {
        const check = await invoke('sp-playing');
        if (!check.ok || !settings.youtube() || Date.now() - sampled < 1850) return;
        if (check.playing && check.safari) await sample();
        else previous = {sp:check.playing, yt:false};
      } finally { polling = false; }
    },
    async status() {
      const {sp,yt,warning} = await sample();
      const youtube = settings.youtube();
      return { ...sp, playlists:settings.choices(), youtube, video:youtube ? yt : null,
               warning:warning || (youtube && yt.ok === false ? yt.message : undefined) };
    },
    async phone() {
      const [{sp,yt,source:active,warning}, volume] = await Promise.all([sample(),system()]);
      const source = settings.youtube() ? active : chooseSource(sp, {}, last);
      const player = source === 'youtube' ? yt : sp;
      return { ok:true,source,playing:!!player.playing,track:player.track || null,
               position:player.position || 0,duration:player.duration || 0,rate:player.rate || 1,
               volume:volume.ok ? volume.volume : null,
               message:warning || (!source && (sp.message || (settings.youtube() && yt.message))) || undefined };
    },
    async act(command) {
      if (command.startsWith('mac-volume:')) {
        const result = await invoke(command);
        system.clear();
        return result;
      }
      if (command === 'phone-toggle') {
        const { source } = await sample();
        command = settings.youtube() && source === 'youtube' ? 'yt-toggle' : 'sp-toggle';
      }
      const result = await invoke(command);
      if (result.ok && (command === 'sp-toggle' || command.startsWith('sp-playlist:'))) preferred = 'spotify';
      const videoStarted = result.ok && settings.youtube() && (command === 'yt-toggle' || command === 'yt-next');
      if (videoStarted && result.playing !== false) preferred = 'youtube';
      revision++;
      sample.clear();
      // If Safari confirms playback, resolve competing audio now. The next
      // tablet/phone refresh reuses this sample instead of reading both again.
      if (videoStarted && result.playing === true) await sample();
      return result;
    },
  };
}
