'use strict';
// Written answers for MWA Khadim from OpenAI, with Google Gemini as the backup.
// MWA_AI_PROVIDER=openai switches it on; without it Khadim uses Google exactly as before.
// Rules, lookups and every check on the reply are the same for both.
const URL = 'https://api.openai.com/v1/responses';
const MODEL = /^gpt-[a-z0-9.-]+$/;
// The long instructions are the same for each question, so a second question soon after costs less.
const WORTH_KEEPING = 20000;
// Put right after the question test (#416): this model answered or asked back without looking things
// up, helped with subjects outside MWA, and turned counts written as words into figures.
const PLAN_RULES = `
BEFORE YOU ANSWER: Read every title in GUIDES and every section name in DOCUMENTS. If any could hold the answer, name it in guidePage, otherGuidePage or document and leave answer empty. Never write that you lack the information, or that something is not explained, while such a page or section exists: the server opens it and you then answer. A question about a rule, right, duty, fee, age limit, group, election or committee of MWA belongs to a document. A sentence that only describes a problem, such as "one person has two records", is a request for the steps: name the page, and do not ask what is meant. Ask a question back only when a venue lookup lacks details, or when no page fits any likely meaning. If two pages fit two meanings, name both.
ISLAMIC MONTHS: When Ramadan, Muharram or any other Islamic month starts, asked in any language, is always hijri-to-gregorian: Ramadan is date 09-01, Muharram is 01-01. Write the Hijri year only when the visitor said one, otherwise only MM-DD. Today’s Islamic date is gregorian-to-hijri with today’s date, never islamic-date. Use gregorian-to-hijri only when the visitor gives a day of the ordinary calendar, or today.
PEOPLE: Write the name of a person to contact in English letters exactly as given, such as Qamber Rizvi, even in an Urdu reply.
LANGUAGE: Reply in the language and script of the latest question: English to English, Urdu script to Urdu script, Roman Urdu to Roman Urdu.
WHAT PEOPLE CAN DO: When someone asks how to do something, or whether they still can, the GUIDES page tells what MWA does in practice, so always name it, and name a document as well only if a rule is asked about.
OTHER SUBJECTS: You help only with MWA. Words used for MWA giving and programmes, such as Sehm e Imam, Sehm e Sadaat, Khums, Fitra, Sadqa, Niaz or Majlis, are MWA subjects: look in GUIDES for them first. Do not write poems, stories, homework, code, translations or opinions, and do not answer general knowledge questions. Say in one friendly sentence that you can only help with MWA, and name something you can help with.`;
const REPLY_RULES =
  ' When RESULTS write a small count as a word, such as two members or one month, keep it as a word in the visitor’s language and do not change it to a figure. Give every email address in RESULTS that the visitor needs. Write the name of a person to contact in English letters exactly as given, such as Qamber Rizvi, even in an Urdu reply. If RESULTS cover more than one meaning of the question, answer the likeliest one instead of asking.';
const rulesFor = (schema) =>
  schema.properties.guidePage ? PLAN_RULES : schema.properties.answer ? REPLY_RULES : '';
// Invisible characters now and then split an Urdu word.
const tidy = (text) => text.replace(/\u200b|\\u200b/gi, '');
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
function requestBody({ system, input, schema, model, think = 'none' }) {
  return {
    model,
    // OpenAI does not keep the conversation for later use.
    store: false,
    // Thinking takes longer and its words count as output, so only a check that needs it asks for it.
    reasoning: { effort: think },
    max_output_tokens: think === 'none' ? 2048 : 4096,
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
async function ask({ system, input, schema, timeoutMs, env, think, fetcher = fetch }) {
  const key = (env.OPENAI_API_KEY || '').trim(),
    model = env.MWA_AI_OPENAI_MODEL || 'gpt-6-luna';
  if (!key || !MODEL.test(model)) throw Error('OpenAI is not set up');
  const response = await fetcher(URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify(
      requestBody({ system: system + rulesFor(schema), input, schema, model, think })
    )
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
  return tidy(text);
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
