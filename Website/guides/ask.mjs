// Asks real Gemini a guide's test questions, with the draft guide loaded only for this run.
//   TOKEN=$(gcloud auth print-access-token) node guides/ask.mjs venue-booking [all]
// Every guide is loaded, as it will be for visitors, so choosing the right page is tested too.
// Prints answers that look wrong; `all` prints every answer. No live data is read or written.
import console from 'node:console';
import { readdirSync } from 'node:fs';
import process from 'node:process';
import { createRequire } from 'node:module';
import * as G from './content.mjs';
const require = createRequire(import.meta.url),
  Khadim = require('../functions/mwa-ai.js'),
  held = require('../functions/generated/khadim-guides.json');
const [id, show] = process.argv.slice(2),
  guides = await G.readGuides();
let questions;
for (const file of readdirSync(G.here).filter((name) => name.endsWith('.questions.mjs'))) {
  const bank = (await import('./' + file)).default;
  if (file === id + '.questions.mjs') questions = bank;
  else if (bank[id]) questions = bank[id];
}
if (!questions) throw Error('There are no questions for ' + id);
const approvals = Object.fromEntries(
  guides.map((g) => [g.id, { by: 'Test', on: '', guide: G.fingerprint(g) }])
);
held.splice(0, held.length, ...G.forKhadim(guides, approvals));
const empty = () => {
  const query = { get: async () => ({ docs: [], size: 0 }) };
  for (const name of ['where', 'orderBy', 'select', 'limit']) query[name] = () => query;
  const snap = (path) => ({
    exists: path === '_mwaAiSettings/main',
    data: () => ({ enabled: true, voiceEnabled: false })
  });
  return {
    doc: (path) => ({ path, get: async () => snap(path) }),
    collection: () => query,
    runTransaction: (run) => run({ get: async (ref) => snap(ref.path), set() {} })
  };
};
const env = {
  GCLOUD_PROJECT: 'project-7a4fb531-414f-4ade-88e',
  MWA_AI_ENABLED: 'true',
  MWA_AI_MODEL: process.env.MWA_AI_MODEL || 'gemini-3.5-flash-lite',
  MWA_AI_LOCATION: 'global'
};
const waiting = questions.map((q, i) => [i + 1, ...q]),
  results = [];
async function worker() {
  for (let next = waiting.shift(); next; next = waiting.shift()) {
    const [n, message, expected] = next;
    let answer, page;
    try {
      const reply = await Khadim.handle(
        { app: {}, data: { message }, rawRequest: { ip: 'test' } },
        { db: empty(), env, token: async () => process.env.TOKEN }
      );
      answer = reply.answer;
      page = reply.links
        .filter((l) => /^guide-/.test(l.id))
        .map((l) => l.href.replace('/guides/', '').replace('.pdf#page=', '/'));
      if (/^(Here is the current MWA information|یہ MWA)/.test(answer)) answer += ' [CARD SHOWN]';
    } catch (error) {
      answer = 'ERROR ' + error.message;
      page = [];
    }
    results.push({
      n,
      message,
      answer,
      page,
      ok: expected.test(answer) && !/CARD SHOWN|ERROR/.test(answer)
    });
  }
}
await Promise.all(Array.from({ length: 6 }, worker));
results.sort((a, b) => a.n - b.n);
for (const r of results)
  if (!r.ok || show)
    console.log(
      `${r.ok ? 'ok ' : 'LOOK'} ${r.n}. ${r.message}\n   [page ${r.page}] ${r.answer.replace(/\n+/g, ' / ')}`
    );
console.log(`${results.filter((r) => r.ok).length} of ${results.length} as expected`);
