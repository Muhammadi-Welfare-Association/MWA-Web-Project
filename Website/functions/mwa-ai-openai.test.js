const test = require('node:test'),
  assert = require('node:assert/strict');
const O = require('./mwa-ai-openai');
const schema = {
  type: 'OBJECT',
  properties: {
    answer: { type: 'STRING' },
    list: {
      type: 'ARRAY',
      items: { type: 'OBJECT', properties: { year: { type: 'INTEGER' } }, required: ['year'] }
    },
    kind: { type: 'STRING', enum: ['a', 'b'] }
  },
  required: ['answer', 'list', 'kind'],
  propertyOrdering: ['kind', 'list', 'answer']
};
const env = { MWA_AI_PROVIDER: 'openai', OPENAI_API_KEY: 'test-key\n' },
  input = { message: 'Who can vote?', history: [{ role: 'model', text: 'Salaam' }] };
const reply = (body, ok = true, status = 200) => ({ ok, status, json: async () => body });
const done = (text) => ({
  status: 'completed',
  output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text }] }]
});
function quiet(t) {
  const lines = [];
  t.mock.method(console, 'warn', (...words) => lines.push(words.join(' ')));
  return lines;
}
test('the reply shape is strict, and keeps the order the model must write in', () => {
  const out = O.toJsonSchema(schema);
  assert.deepEqual(Object.keys(out.properties), ['kind', 'list', 'answer']);
  assert.deepEqual(out.required, ['kind', 'list', 'answer']);
  assert.equal(out.additionalProperties, false);
  assert.equal(out.properties.list.items.additionalProperties, false);
  assert.deepEqual(out.properties.kind, { type: 'string', enum: ['a', 'b'] });
});
test('OpenAI is told not to keep the question, and gets no visitor details', async () => {
  let sent;
  const text = await O.ask({
    system: 'rules',
    input,
    schema,
    timeoutMs: 1000,
    env,
    fetcher: async (url, options) => {
      sent = { url, ...options, body: JSON.parse(options.body) };
      return reply(done('{"answer":"x"}'));
    }
  });
  assert.equal(text, '{"answer":"x"}');
  assert.equal(sent.url, 'https://api.openai.com/v1/responses');
  assert.equal(sent.headers.Authorization, 'Bearer test-key');
  assert.equal(sent.body.store, false);
  assert.equal(sent.body.model, 'gpt-6-luna');
  assert.deepEqual(
    sent.body.input.map((m) => m.role),
    ['developer', 'assistant', 'user']
  );
  for (const field of ['user', 'metadata', 'safety_identifier', 'tools'])
    assert(!(field in sent.body), field);
});
test('Google is used exactly as before until OpenAI is switched on, and for recordings', async () => {
  const google = async () => 'google';
  assert.equal(await O.withBackup(google)({ env: {}, input }), 'google');
  assert.equal(
    await O.withBackup(google)({ env, input: { ...input, audio: Buffer.from('x') } }),
    'google'
  );
});
test('any OpenAI trouble goes to Google, and nothing private is logged', async (t) => {
  const lines = quiet(t);
  const answer = O.withBackup(async () => 'google');
  const troubles = [
    async () => reply({}, false, 429),
    async () => reply({ status: 'incomplete', output: [] }),
    async () => reply(done('')),
    async () =>
      reply({
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }]
      }),
    async () => {
      throw Error('network said: Who can vote? test-key');
    }
  ];
  for (const fetcher of troubles)
    assert.equal(await answer({ env, input, system: '', schema, fetcher }), 'google');
  assert.equal(
    await answer({ env: { MWA_AI_PROVIDER: 'openai' }, input, system: '', schema }),
    'google'
  );
  assert.equal(lines.length, 6);
  assert.doesNotMatch(lines.join('\n'), /vote|test-key/);
});
test('the question test can turn the backup off, so that OpenAI faults are seen', async () => {
  await assert.rejects(
    O.withBackup(async () => 'google')({
      env: { ...env, MWA_AI_BACKUP: 'off' },
      input,
      system: '',
      schema,
      fetcher: async () => reply({}, false, 500)
    }),
    /500/
  );
});
test('the long rules are marked for reuse, short ones are not', () => {
  const block = (system) =>
    O.requestBody({ system, input, schema, model: 'gpt-6-luna' }).input[0].content[0];
  assert(block('x'.repeat(30000)).prompt_cache_breakpoint);
  assert(!block('short').prompt_cache_breakpoint);
});
test('the real reply shape stays within OpenAI’s limits', () => {
  const documents = [{ slug: 'mwa-constitution', title: 'C', description: '', sections: ['1'] }];
  const out = O.toJsonSchema(require('./mwa-ai').planSchema(documents));
  const lists = [];
  (function walk(value) {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value.enum)) lists.push(value.enum);
    Object.values(value).forEach(walk);
  })(out);
  assert(lists.flat().length <= 1000);
  for (const list of lists)
    assert(list.length <= 250 || list.join('').length <= 15000, 'one list is too long');
  assert.deepEqual(Object.keys(out.properties).slice(0, 4), [
    'language',
    'guidePage',
    'otherGuidePage',
    'document'
  ]);
});
test('only a request that asks for it thinks first, with room for the thinking (#503)', () => {
  const body = (think) =>
    O.requestBody({
      system: 's',
      input: { history: [], message: 'm' },
      schema: { type: 'OBJECT', properties: { a: { type: 'STRING' } } },
      model: 'gpt-6-luna',
      think
    });
  assert.deepEqual(body().reasoning, { effort: 'none' });
  assert.equal(body().max_output_tokens, 2048);
  assert.deepEqual(body('low').reasoning, { effort: 'low' });
  assert.equal(body('low').max_output_tokens, 4096);
});
