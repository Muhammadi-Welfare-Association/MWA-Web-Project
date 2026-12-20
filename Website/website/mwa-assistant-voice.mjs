// Microphone and playback for MWA Khadim (#287). Sound stays in page memory: it is never saved here.
// Web Audio plays the reply, so no media source needs adding to the site's security policy.
export const MAX_SECONDS = 20;
// After a tap, rather than a hold, listening ends by itself after this much quiet.
const PAUSE_MS = 1500;
const RATE = 16000;
export function voiceSupported(scope = globalThis) {
  return Boolean(
    scope.navigator?.mediaDevices?.getUserMedia &&
    scope.MediaRecorder &&
    scope.AudioContext &&
    scope.OfflineAudioContext
  );
}
export function toBase64(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}
// 16 kHz mono 16-bit WAV, the only format the server accepts.
export function encodeWav(samples) {
  const bytes = new Uint8Array(44 + samples.length * 2),
    view = new DataView(bytes.buffer);
  const word = (at, text) => [...text].forEach((c, i) => (bytes[at + i] = c.charCodeAt(0)));
  word(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  word(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  word(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) =>
    view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, s)) * 32767), true)
  );
  return bytes;
}
export function decodePcm(base64) {
  const text = atob(base64),
    view = new DataView(Uint8Array.from(text, (c) => c.charCodeAt(0)).buffer),
    samples = new Float32Array(view.byteLength >> 1);
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
  return samples;
}
const loudEnough = (samples) => samples.some((s) => Math.abs(s) > 0.01);
export function createVoice(scope = globalThis) {
  let context = null,
    playing = null,
    recording = null,
    turn = 0;
  // Phones only allow sound that starts from a tap, so this runs inside the visitor's click.
  function unlock() {
    context ||= new scope.AudioContext();
    if (context.state !== 'running') context.resume().catch(() => {});
  }
  function stopSpeaking() {
    const stopped = playing;
    playing = null;
    for (const source of stopped?.sources || []) {
      source.onended = null;
      source.stop();
    }
  }
  function cancel() {
    turn++;
    const current = recording;
    recording = null;
    current?.release();
  }
  return {
    unlock,
    stopSpeaking,
    cancel,
    async record(onDone, held = () => false) {
      cancel();
      stopSpeaking();
      unlock();
      const mine = turn,
        stream = await scope.navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
        });
      const stopTracks = () => stream.getTracks().forEach((track) => track.stop());
      // Closed or cleared while the browser was asking for permission.
      if (mine !== turn) {
        stopTracks();
        return false;
      }
      try {
        const recorder = new scope.MediaRecorder(stream),
          chunks = [];
        recorder.ondataavailable = (event) => chunks.push(event.data);
        const ended = new Promise((resolve) => (recorder.onstop = resolve));
        recorder.start();
        const timer = setTimeout(onDone, MAX_SECONDS * 1000),
          input = context.createMediaStreamSource(stream),
          meter = context.createAnalyser(),
          level = new Float32Array(meter.fftSize);
        input.connect(meter);
        let heardAt = 0;
        const watch = setInterval(() => {
          meter.getFloatTimeDomainData(level);
          if (held() || level.some((s) => Math.abs(s) > 0.04)) heardAt = Date.now();
          else if (heardAt && Date.now() - heardAt > PAUSE_MS) {
            clearInterval(watch);
            onDone();
          }
        }, 100);
        recording = {
          chunks,
          ended,
          release() {
            clearTimeout(timer);
            clearInterval(watch);
            input.disconnect();
            if (recorder.state !== 'inactive') recorder.stop();
            stopTracks();
          }
        };
        return true;
      } catch (error) {
        stopTracks();
        throw error;
      }
    },
    // Returns the recording as base64 WAV, or null when nothing was said.
    async finish() {
      const current = recording;
      recording = null;
      if (!current) return null;
      current.release();
      await current.ended;
      const data = await new Blob(current.chunks).arrayBuffer();
      if (!data.byteLength) return null;
      const audio = await context.decodeAudioData(data),
        length = Math.floor(Math.min(audio.duration, MAX_SECONDS) * RATE);
      if (length < RATE * 0.3) return null;
      const offline = new scope.OfflineAudioContext(1, length, RATE),
        input = offline.createBufferSource();
      input.buffer = audio;
      input.connect(offline.destination);
      input.start();
      const samples = (await offline.startRendering()).getChannelData(0);
      return loudEnough(samples) ? toBase64(encodeWav(samples)) : null;
    },
    // Plays pieces of one reply back to back as they arrive.
    play(onEnd) {
      stopSpeaking();
      const mine = { sources: new Set(), next: 0, complete: false };
      playing = mine;
      const finished = () => {
        if (playing !== mine || !mine.complete || mine.sources.size) return;
        playing = null;
        onEnd();
      };
      return {
        add({ data, rate }) {
          if (playing !== mine) return;
          const samples = decodePcm(data),
            buffer = context.createBuffer(1, samples.length, rate),
            source = context.createBufferSource();
          buffer.copyToChannel(samples, 0);
          source.buffer = buffer;
          source.connect(context.destination);
          mine.sources.add(source);
          source.onended = () => {
            mine.sources.delete(source);
            finished();
          };
          mine.next = Math.max(mine.next, context.currentTime + 0.05);
          source.start(mine.next);
          mine.next += buffer.duration;
        },
        end() {
          mine.complete = true;
          finished();
        }
      };
    }
  };
}
