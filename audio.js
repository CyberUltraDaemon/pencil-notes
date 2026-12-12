// Audio recording while taking notes. Each stroke written during a recording
// remembers when it was written, so playback can show the writing appear and a
// tap on a stroke jumps to that moment.
import { putFile, getFile } from './store.js';
import { newId } from './ink.js';

export function recordingSupported() {
  return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
}

function pickType() {
  for (const t of ['audio/mp4', 'audio/mp4;codecs=mp4a.40.2', 'audio/aac', 'audio/webm;codecs=opus', 'audio/webm']) {
    try { if (MediaRecorder.isTypeSupported(t)) return t; } catch (e) { /* older browser */ }
  }
  return '';
}

// Starts recording. Resolves to a recorder with stop() -> Promise<recording entry>.
export async function startRecording(name) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const type = pickType();
  const rec = type ? new MediaRecorder(stream, { mimeType: type }) : new MediaRecorder(stream);
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  const id = newId();
  const t0 = performance.now();
  rec.start(1000);
  return {
    id, t0, name,
    get seconds() { return (performance.now() - t0) / 1000; },
    async stop() {
      await new Promise((res) => { rec.onstop = res; rec.stop(); });
      for (const tr of stream.getTracks()) tr.stop();
      const blob = new Blob(chunks, { type: rec.mimeType || type || 'audio/mp4' });
      const duration = (performance.now() - t0) / 1000;
      const fileId = 'a' + id;
      await putFile(fileId, { name, blob, kind: 'audio', duration });
      return { id, file: fileId, name, created: Date.now(), duration: +duration.toFixed(1) };
    },
    cancel() { try { rec.stop(); } catch (e) { /* stopped */ } for (const tr of stream.getTracks()) tr.stop(); },
  };
}

// Plays a recording. Returns a player { audio, play, pause, seek, rate, close }.
export async function openPlayer(entry) {
  const rec = await getFile(entry.file);
  if (!rec || !rec.blob) throw new Error('This recording is missing.');
  const url = URL.createObjectURL(rec.blob);
  const audio = new Audio();
  audio.preload = 'auto';
  audio.src = url;
  return {
    audio, entry,
    get time() { return audio.currentTime; },
    get duration() { return isFinite(audio.duration) && audio.duration > 0 ? audio.duration : entry.duration || 0; },
    play: () => audio.play(),
    pause: () => audio.pause(),
    seek: (t) => { audio.currentTime = Math.max(0, t); },
    rate: (r) => { audio.playbackRate = r; },
    close: () => { audio.pause(); audio.removeAttribute('src'); audio.load(); URL.revokeObjectURL(url); },
    file: () => new File([rec.blob], `${entry.name}.${/webm/.test(rec.blob.type) ? 'webm' : 'm4a'}`, { type: rec.blob.type }),
  };
}
