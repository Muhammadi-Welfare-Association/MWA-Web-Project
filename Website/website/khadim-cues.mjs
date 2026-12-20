// Khadim's own short "let me check", recorded in his voice and played the moment a question is sent.
import { toBase64 } from './mwa-assistant-voice.mjs';
const COUNT = 3;
const HEADER = 44;
// Returns sound pieces as the server sends them: base64 of 24 kHz 16-bit mono samples.
export function loadCues(scope = globalThis) {
  const held = { en: [], ur: [] },
    turn = { en: 0, ur: 0 };
  for (const language of Object.keys(held))
    for (let i = 1; i <= COUNT; i++)
      scope
        .fetch(`/audio/khadim/${language}-${i}.wav`)
        .then(async (response) => {
          if (!response.ok || !/audio/.test(response.headers.get('content-type') || '')) return;
          const bytes = new Uint8Array(await response.arrayBuffer());
          held[language].push({ data: toBase64(bytes.subarray(HEADER)), rate: 24000 });
        })
        // Without a recording he simply starts with the answer.
        .catch(() => {});
  return {
    next(language) {
      const clips = held[language] || [];
      return clips.length ? clips[turn[language]++ % clips.length] : null;
    }
  };
}
