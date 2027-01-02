// Asks Khadim's Sistani.org answers many questions, on many subjects and in three languages (#497).
//   node sistani-check.mjs                      shows what it would do and sends nothing
//   node sistani-check.mjs --max 500 --times 3  asks each question three times
// It costs money: the owner approves the number of requests first. The key comes from OPENAI_API_KEY.
// The pattern must be in a ruling he cites; null means Sistani.org is not expected to answer, and he
// should say so. A person still has to read the answers: a pattern does not prove that they are right.
import console from 'node:console';
import process from 'node:process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const Sistani = require('./mwa-ai-sistani.js'),
  OpenAi = require('./mwa-ai-openai.js');
const QUESTIONS = [
  ['Can we protate on tiles floor', /ٹایلس/],
  ['Kya tiles par sajda ho sakta hai', /ٹایلس/],
  [
    'Can I pray namaz if few drops of urine fall in my pants and I remember it',
    /^Ruling (785|786|790)\.|^مسئلہ \(?۷۸۶/m
  ],
  ['Khoon laga ho kapron par to namaz ho gi?', /^Ruling (78[56]|83[4-9]|84[0-9])\.|خون/m],
  ['Is it permissible to pray with nail polish on?', /nail polish/i],
  ['کیا جھینگا کھانا حلال ہے؟', /shrimp|prawn/i],
  ['Kya kekra khana halal hai', /crab|shellfish|lobster|کیکڑ/i],
  ['Does an injection break the fast?', /injection|انجکشن/i],
  ['Can a pregnant woman skip fasting?', /pregnan|حاملہ/i],
  ['Musafir ka roza kaise hota hai', /travel.*fast|مسافر/is],
  ['Do I pay khums on a gift?', /gift/i],
  ['Kya ghar khareedne ke paison par khums hai', /house|مکان|گھر/i],
  ['Can I take a mortgage from a bank in Australia?', /mortgage/i],
  ['کیا بینک میں نوکری کرنا جائز ہے؟', /work.*bank|bank.*work|نوکری|ملازمت|بینک/is],
  ['Is a credit card with interest allowed?', /credit card|کریڈٹ/i],
  ['Can I buy shares in a company?', /shares|stock|شیئر|شئر/i],
  ['Kya music sunna haram hai?', /music|موسیق/i],
  ['Can I shave my beard?', /shav.*beard|beard.*shav|داڑھی/is],
  ['کیا عورت بغیر محرم کے حج پر جا سکتی ہے؟', /ma[hḥ]ram.*[hḥ]ajj|[hḥ]ajj.*ma[hḥ]ram|محرم/is],
  ['Is organ donation allowed?', /organ|اعضاء/i],
  ['Can I eat cheese with animal rennet?', /cheese/i],
  ['Is gelatin halal?', /gelatin|جیلا/i],
  ['Can I use perfume with alcohol?', /perfume|cologne|عطر/i],
  ['Talaq ke baad iddat kitni hai', /ʿiddah|iddah|عدت/i],
  ['Can a woman pray during her period?', /ḥayḍ|ḥāʾiḍ|haydh|menstrua|حیض|حائض/i],
  ['نماز میں رکعت بھول جاؤں تو کیا کروں؟', /doubt.*rak|شک.*رکعت|رکعت.*شک/is],
  ['Can I pray wearing a gold ring?', /gold|سون[اےی]/i],
  ['Kya chamre ki belt pehn kar namaz ho sakti hai', /leather|چمڑ/i],
  ['Can I do wudu with a bandage on my hand?', /bandage|jab[iī]rah|جبیرہ/i],
  ['کیا ناخن پالش کے ساتھ وضو ہو جاتا ہے؟', /nail polish|nail varnish|ناخن/i],
  ['Can I pray sitting if my knee hurts?', /sit/i],
  ['Can I combine Zuhr and Asr prayers?', /combin|together|ایک ساتھ|ملا/i],
  ['Kya roze mein eye drops daal sakte hain', /eye|آنکھ/i],
  ['When should fitrah be paid?', /fi[ṭt]rah|فطرہ/i],
  ['کیا سود پر قرض لینا جائز ہے؟', /interest|سود/i],
  ['Can a Muslim man marry a Christian woman?', /christian|people of the book|اہل کتاب/i],
  ['کیا قسم توڑنے کا کفارہ ہے؟', /oath|قسم/i],
  ['Is it haram to celebrate birthdays?', null],
  ['Kya AI se assignment likhwana jaiz hai', null],
  ['کیا ڈرون اڑانا جائز ہے؟', null],
  ['Can I pray on a spaceship to Mars?', null]
];
const option = (name) => Number(process.argv[process.argv.indexOf(name) + 1]) || 0,
  max = process.argv.includes('--max') ? option('--max') : 0,
  times = process.argv.includes('--times') ? option('--times') : 1;
const jobs = QUESTIONS.flatMap(([question, pattern]) =>
  Array.from({ length: times }, () => ({ question, pattern }))
);
console.log(`${QUESTIONS.length} questions, ${jobs.length} in all, about 3 to 5 requests each.`);
if (!max || !process.env.OPENAI_API_KEY) {
  console.log('Nothing was sent. Give --max and OPENAI_API_KEY after the owner approves the cost.');
  process.exit(0);
}
let sent = 0;
const generateAnswer = async (options) => {
  if (sent >= max) throw Error('The approved number of requests is used up');
  sent += 1;
  // As on the website, where each request may take at most ten seconds.
  return OpenAi.ask({ ...options, timeoutMs: Math.min(options.timeoutMs, 10000) });
};
// The language rule of the website, in short.
const URDU = /[\u0600-\u06ff]/;
const scriptOf = (question) =>
  URDU.test(question) ? 'ur' : /^(?:kya|khoon|musafir|talaq)\b/i.test(question) ? 'roman' : 'en';
const RULES = {
  ur: ' Write every text in Urdu script.',
  roman: ' Write every text in Roman Urdu, in English letters.',
  en: ' Write every text in English.'
};
// The names of Urdu sources stay in Urdu, so they are not counted.
const wrongLetters = (question, text = '') =>
  scriptOf(question) !== 'ur' && URDU.test(text.replace(/\([^()]*\)/g, ''));
const results = [];
const work = async () => {
  for (let job; (job = jobs.shift());) {
    const { question, pattern } = job,
      began = Date.now();
    try {
      const reply = await Sistani.answer(
        { question },
        {
          generateAnswer,
          env: process.env,
          script: scriptOf(question),
          languageRule: RULES[scriptOf(question)]
        }
      );
      const good = pattern ? Boolean(reply.source && pattern.test(reply.source)) : !reply.text;
      results.push({ question, state: good ? 'ok' : reply.text ? 'WRONG RULING' : 'no answer' });
      results.at(-1).said =
        (wrongLetters(question, reply.text) ? '[URDU SCRIPT] ' : '') + (reply.text || reply.say);
    } catch (error) {
      results.push({ question, state: 'error', said: error.message });
    }
    results.at(-1).seconds = Math.round((Date.now() - began) / 1000);
  }
};
await Promise.all(Array.from({ length: 6 }, work));
for (const [question] of QUESTIONS)
  for (const r of results.filter((x) => x.question === question))
    console.log(`\n[${r.state}, ${r.seconds}s] ${question}\n  ${r.said}`);
const count = (state) => results.filter((r) => r.state === state).length;
console.log(
  `\nok ${count('ok')}, wrong ruling ${count('WRONG RULING')}, no answer ${count('no answer')}, errors ${count('error')}, requests ${sent}`
);
