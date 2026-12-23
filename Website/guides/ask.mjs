// Asks real Gemini a guide's test questions, with the draft guide loaded only for this run.
//   TOKEN=$(gcloud auth print-access-token) node guides/ask.mjs venue-booking [all]
// MWA_AI_PROVIDER=openai with OPENAI_API_KEY asks OpenAI instead, without the Google backup (#416).
// SAVE=<file> also keeps the answers, times and usage, to compare the two.
// Every guide is loaded, as it will be for visitors, so choosing the right page is tested too.
// Prints answers that look wrong; `all` prints every answer. No live data is read or written.
import console from 'node:console';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { URL } from 'node:url';
import { createRequire } from 'node:module';
import * as G from './content.mjs';
const require = createRequire(import.meta.url),
  Khadim = require('../functions/mwa-ai.js'),
  Text = require('../functions/resource-text.js'),
  starters = require('../functions/resource-starters/index.json'),
  held = require('../functions/generated/khadim-guides.json');
const [id, show] = process.argv.slice(2),
  guides = await G.readGuides();
let questions;
for (const file of readdirSync(G.here).filter((name) => name.endsWith('.questions.mjs'))) {
  const bank = (await import('./' + file)).default;
  if (bank[id]) questions = bank[id];
  else if (file === id + '.questions.mjs' && Array.isArray(bank)) questions = bank;
}
if (!questions) throw Error('There are no questions for ' + id);
const approvals = Object.fromEntries(
  guides.map((g) => [g.id, { by: 'Test', on: '', guide: G.fingerprint(g) }])
);
held.splice(0, held.length, ...G.forKhadim(guides, approvals));
// The prepared documents, as if an officer had approved them (#411). NO_DOCUMENTS=1 leaves them out.
const library = (process.env.NO_DOCUMENTS ? [] : starters).map(
  ({ title, description, text }, i) => {
    const words = readFileSync(
      new URL('../functions/resource-starters/' + text, import.meta.url),
      'utf8'
    );
    return {
      id: 'starter-' + i,
      words,
      data: {
        title,
        description,
        slug: title.toLowerCase().replace(/ /g, '-'),
        state: 'visible',
        current: { version: 1 },
        khadim: { version: 1, sections: Text.sections(words).map((s) => s.title) }
      }
    };
  }
);
const stored = (path) => {
  const found = library.find((d) => path.startsWith('resourceLibrary') && path.includes(d.id));
  return (
    found && (path.startsWith('resourceLibraryTexts/') ? { approved: found.words } : found.data)
  );
};
const empty = () => {
  const query = { get: async () => ({ docs: [], size: 0 }) };
  for (const name of ['where', 'orderBy', 'select', 'limit']) query[name] = () => query;
  const snap = (path) => ({
    exists: path === '_mwaAiSettings/main' || !!stored(path),
    data: () => stored(path) || { enabled: true, voiceEnabled: false }
  });
  return {
    doc: (path) => ({ path, get: async () => snap(path) }),
    collection: (name) =>
      name === 'resourceLibrary'
        ? {
            limit: () => ({
              get: async () => ({ docs: library.map((d) => ({ id: d.id, data: () => d.data })) })
            })
          }
        : query,
    runTransaction: (run) => run({ get: async (ref) => snap(ref.path), set() {} })
  };
};
const env = {
  GCLOUD_PROJECT: 'project-7a4fb531-414f-4ade-88e',
  MWA_AI_ENABLED: 'true',
  MWA_AI_MODEL: process.env.MWA_AI_MODEL || 'gemini-3.5-flash-lite',
  MWA_AI_LOCATION: 'global',
  MWA_AI_PROVIDER: process.env.MWA_AI_PROVIDER,
  MWA_AI_OPENAI_MODEL: process.env.MWA_AI_OPENAI_MODEL,
  OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  MWA_AI_BACKUP: 'off'
};
// Counts what each company charges for.
const usage = { calls: 0, input: 0, cached: 0, written: 0, output: 0 },
  send = globalThis.fetch;
globalThis.fetch = async (...args) => {
  const response = await send(...args),
    read = response.json.bind(response);
  response.json = async () => {
    const body = await read(),
      g = body.usageMetadata,
      o = body.usage;
    usage.calls += 1;
    usage.input += g?.promptTokenCount || o?.input_tokens || 0;
    usage.cached += g?.cachedContentTokenCount || o?.input_tokens_details?.cached_tokens || 0;
    usage.written += o?.input_tokens_details?.cache_write_tokens || 0;
    usage.output +=
      (g?.candidatesTokenCount || 0) + (g?.thoughtsTokenCount || 0) + (o?.output_tokens || 0);
    return body;
  };
  return response;
};
const waiting = questions.map((q, i) => [i + 1, ...q]),
  results = [];
async function worker() {
  for (let next = waiting.shift(); next; next = waiting.shift()) {
    const [n, message, expected] = next;
    const started = Date.now();
    let answer, page;
    try {
      const reply = await Khadim.handle(
        { app: {}, data: { message }, rawRequest: { ip: 'test' } },
        { db: empty(), env, token: async () => process.env.TOKEN }
      );
      answer = reply.answer;
      page = reply.links
        .filter((l) => /^(guide|doc)-/.test(l.id))
        .map((l) => l.href.replace(/^\/(guides|documents)\//, '').replace('.pdf#page=', '/'));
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
      seconds: (Date.now() - started) / 1000,
      ok: expected.test(answer) && !/CARD SHOWN|ERROR/.test(answer)
    });
  }
}
await Promise.all(Array.from({ length: Number(process.env.AT_ONCE) || 6 }, worker));
results.sort((a, b) => a.n - b.n);
for (const r of results)
  if (!r.ok || show)
    console.log(
      `${r.ok ? 'ok ' : 'LOOK'} ${r.n}. ${r.message}\n   [page ${r.page}] ${r.answer.replace(/\n+/g, ' / ')}`
    );
console.log(`${results.filter((r) => r.ok).length} of ${results.length} as expected`);
const times = results.map((r) => r.seconds).sort((a, b) => a - b),
  at = (share) => times[Math.min(times.length - 1, Math.floor(times.length * share))].toFixed(1);
console.log(`half within ${at(0.5)}s, nine in ten within ${at(0.9)}s; ${JSON.stringify(usage)}`);
if (process.env.SAVE)
  writeFileSync(process.env.SAVE, JSON.stringify({ id, usage, results }, null, 1));
