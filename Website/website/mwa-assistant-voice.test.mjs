import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { loadCues } from './khadim-cues.mjs';
import {
  createVoice,
  decodePcm,
  encodeWav,
  toBase64,
  voiceSupported
} from './mwa-assistant-voice.mjs';
const { readWav } = createRequire(import.meta.url)('../functions/mwa-ai-voice.js');
test('the server accepts the recording format the microphone button makes', () => {
  const wav = encodeWav(new Float32Array(16000).fill(0.5));
  assert.equal(readWav(toBase64(wav)).length, 32044);
  assert(Math.abs(decodePcm(toBase64(wav.subarray(44)))[0] - 0.5) < 0.001);
});
test('browsers without a microphone or recorder are not offered voice', () => {
  assert.equal(voiceSupported({}), false);
});
function fakeAudio() {
  const started = [];
  class AudioContext {
    state = 'running';
    currentTime = 0;
    createBuffer(channels, length, rate) {
      return { duration: length / rate, copyToChannel() {} };
    }
    createBufferSource() {
      const source = { connect() {}, start: (at) => started.push({ at, source }), stop() {} };
      source.stop = () => (source.stopped = true);
      return source;
    }
  }
  return { scope: { AudioContext }, started };
}
const second = { data: toBase64(new Uint8Array(48000)), rate: 24000 };
test('pieces of a reply play back to back and finish once', () => {
  const { scope, started } = fakeAudio(),
    voice = createVoice(scope);
  let ended = 0;
  voice.unlock();
  const player = voice.play(() => ended++);
  player.add(second);
  player.add(second);
  assert(Math.abs(started[1].at - started[0].at - 1) < 1e-9);
  player.end();
  started[0].source.onended();
  assert.equal(ended, 0);
  started[1].source.onended();
  assert.equal(ended, 1);
});
test('Stop silences every piece, including ones that arrive afterwards', () => {
  const { scope, started } = fakeAudio(),
    voice = createVoice(scope);
  voice.unlock();
  const player = voice.play(() => assert.fail('ended'));
  player.add(second);
  voice.stopSpeaking();
  player.add(second);
  player.end();
  assert.equal(started.length, 1);
  assert.equal(started[0].source.stopped, true);
});
test('the microphone is released if Khadim is closed while permission is asked', async () => {
  let allow,
    stopped = 0;
  const { scope } = fakeAudio();
  scope.navigator = { mediaDevices: { getUserMedia: () => new Promise((r) => (allow = r)) } };
  const voice = createVoice(scope),
    started = voice.record(() => {});
  voice.cancel();
  allow({ getTracks: () => [{ stop: () => stopped++ }] });
  assert.equal(await started, false);
  assert.equal(stopped, 1);
});
test('Khadim has short words to say at once, takes turns with them, and manages without', async () => {
  const wav = encodeWav(new Float32Array(100).fill(0.5)),
    fetch = async (path) =>
      /-3/.test(path)
        ? Promise.reject(Error('offline'))
        : {
            ok: true,
            headers: new Headers({ 'content-type': 'audio/wav' }),
            arrayBuffer: async () => wav.buffer
          };
  const cues = loadCues({ fetch });
  assert.equal(cues.next('en'), null);
  await new Promise(setImmediate);
  const clip = cues.next('ur');
  assert.equal(clip.rate, 24000);
  assert.equal(decodePcm(clip.data).length, 100);
  assert.equal(cues.next('other'), null);
});
test('Khadim’s short recordings are in the format his player uses', () => {
  for (const language of ['en', 'ur'])
    for (const i of [1, 2, 3]) {
      const wav = readFileSync(
        new URL(`./public/audio/khadim/${language}-${i}.wav`, import.meta.url)
      );
      assert.equal(wav.toString('latin1', 36, 40), 'data');
      assert.equal(wav.readUInt32LE(24), 24000);
      assert(wav.length / 48000 < 3.2);
    }
});
