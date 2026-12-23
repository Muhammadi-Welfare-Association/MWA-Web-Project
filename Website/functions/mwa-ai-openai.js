'use strict';
// Written answers for MWA Khadim from OpenAI, with Google Gemini as the backup.
// MWA_AI_PROVIDER=openai switches it on; without it Khadim uses Google exactly as before.
// Rules, lookups and every check on the reply are the same for both.
const URL = 'https://api.openai.com/v1/responses';
const MODEL = /^gpt-[a-z0-9.-]+$/;
// The long instructions are the same for each question, so a second question soon after costs less.
const WORTH_KEEPING = 20000;
const on = (env = process.env) => env.MWA_AI_PROVIDER === 'openai';
// The reply shape is written once, in Google's style. OpenAI needs every field listed as required,
// in the order it should be written.
function toJsonSchema(schema) {
  const type = schema.type.toLowerCase(),
    out = { type };
  if (schema.description) out.description = schema.description;
  if (schema.enum) out.enum = schema.enum;
  if (type === 'array') out.items = toJsonSchema(schema.items);
  if (type === 'object') {
    const names = Object.keys(schema.properties),
      first = schema.propertyOrdering || [],
      order = [
        ...first.filter((n) => names.includes(n)),
        ...names.filter((n) => !first.includes(n))
      ];
    out.properties = Object.fromEntries(order.map((n) => [n, toJsonSchema(schema.properties[n])]));
    out.required = order;
    out.additionalProperties = false;
  }
  return out;
}
function requestBody({ system, input, schema, model }) {
  return {
    model,
    // OpenAI does not keep the conversation for later use.
    store: false,
    reasoning: { effort: 'none' },
    max_output_tokens: 2048,
    prompt_cache_options: { mode: 'explicit' },
    input: [
      {
        role: 'developer',
        content: [
          {
            type: 'input_text',
            text: system,
            ...(system.length > WORTH_KEEPING && { prompt_cache_breakpoint: { mode: 'explicit' } })
          }
        ]
      },
      ...input.history.map((m) => ({
        role: m.role === 'model' ? 'assistant' : 'user',
        content: m.text
      })),
      { role: 'user', content: input.message }
    ],
    text: {
      format: {
        type: 'json_schema',
        name: 'khadim_reply',
        strict: true,
        schema: toJsonSchema(schema)
      }
    }
  };
}
async function ask({ system, input, schema, timeoutMs, env, fetcher = fetch }) {
  const key = (env.OPENAI_API_KEY || '').trim(),
    model = env.MWA_AI_OPENAI_MODEL || 'gpt-6-luna';
  if (!key || !MODEL.test(model)) throw Error('OpenAI is not set up');
  const response = await fetcher(URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify(requestBody({ system, input, schema, model }))
  });
  if (!response.ok) throw Error('OpenAI returned ' + response.status);
  const result = await response.json(),
    parts = (result.output || [])
      .filter((item) => item.type === 'message')
      .flatMap((item) => item.content || []);
  if (result.status !== 'completed' || parts.some((p) => p.type === 'refusal'))
    throw Error('OpenAI did not finish the reply');
  const text = parts
    .filter((p) => p.type === 'output_text')
    .map((p) => p.text)
    .join('');
  if (!text) throw Error('OpenAI sent an empty reply');
  return text;
}
// Recordings stay with Google, because this OpenAI model does not accept sound.
function withBackup(google) {
  return async (options) => {
    const { env = process.env, input, timeoutMs = 18000 } = options;
    if (!on(env) || input.audio) return google(options);
    try {
      return await ask({ ...options, env, timeoutMs: Math.min(timeoutMs, 10000) });
    } catch (error) {
      if (env.MWA_AI_BACKUP === 'off') throw error;
      // The reason only: never the question, the answer or the key.
      console.warn(
        'Khadim used the Google backup:',
        /^OpenAI /.test(error.message) ? error.message : error.name
      );
      return google(options);
    }
  };
}
module.exports = { on, toJsonSchema, requestBody, ask, withBackup };
