'use strict';
// Reads an Islamic day or month out of a visitor's words, such as "first of Muharram" or
// "یکم محرم". Gemini sometimes hands these over as the name of an occasion (#322).
const MONTHS = [
  /^(muharr?am|muhar+um|moharr?am|muhram|محرم)$/,
  /^(safar|saf+ar|صفر)$/,
  /^(rabi ?(al|ul|us|as)? ?(awwal|awal|avval|1|i|first)|ربیع ?ال ?اول)$/,
  /^(rabi ?(al|ul|us|as)? ?(thani|sani|akhir|aakhir|2|ii|second)|ربیع ?ال ?ثانی)$/,
  /^(jumada|jamadi|jamadi ul|jumadi) ?(al|ul|us)? ?(awwal|awal|ula|1|i|first)$|^جماد[یي] ?ال ?اول$/,
  /^(jumada|jamadi|jumadi) ?(al|ul|us|ath)? ?(thani|thaniyah|sani|akhir|2|ii|second)$|^جماد[یي] ?ال ?ثانی$/,
  /^(rajab|رجب)$/,
  /^(sha+ban|shabaan|shabban|شعبان)$/,
  /^(ramadh?an|ramadaan|ramzan|ramazan|رمضان)$/,
  /^(shaww?al|شوال)$/,
  /^(dhu?l?|zu?l?|zil|dhu|zi) ?(al|ul)? ?(qi ?dah?|qa ?dah?|qada|qadah|hqada)$|^ذ[یوي] ?ال ?قعدہ?$/,
  /^(dhu?l?|zu?l?|zil|dhu|zi) ?(al|ul)? ?(hi?jj?ah?|haj+)$|^ذ[یوي] ?ال ?حجہ?$/
];
const NEW_YEAR =
  /^((islamic|hijri|muslim|arabic) new year|new (islamic|hijri|muslim) year|(نیا )?اسلامی نیا سال|نیا (اسلامی|ہجری) سال)$/;
const ORDINALS =
  'first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth'.split(
    ' '
  );
const FIRST =
  /^(pehli|pahli|pehla|yakum|یکم|پہلی|پہلا|start|starts|starting|beginning|begins|begin)$/;
const FILLER =
  /^(the|of|day|date|month|when|is|does|in|ah|hijri|islamic|calendar|ka|ki|ko|کی|کا|کو|ماہ|مہینہ|تاریخ|ہجری)$/;
const words = (text) =>
  String(text)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f\u064b-\u0652]/g, '')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .toLowerCase()
    .replace(/['’‘ʿʾ`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ');
// {month, day, year} with year 0 when none was said, or null when the words name something else.
function hijriDay(text) {
  const all = words(text),
    year = Number(all.find((w) => /^1[2-6]\d\d$/.test(w)) || 0),
    rest = all.filter((w) => !/^1[2-6]\d\d$/.test(w));
  if (NEW_YEAR.test(rest.filter((w) => !/^(the|start|of|date)$/.test(w)).join(' ')))
    return { month: 1, day: 1, year };
  // The longest run of words that names a month, so "rabi al awwal" is not cut short.
  for (let size = Math.min(4, rest.length); size; size--)
    for (let at = 0; at + size <= rest.length; at++) {
      const month = MONTHS.findIndex((m) => m.test(rest.slice(at, at + size).join(' '))) + 1;
      if (!month) continue;
      let day = 0;
      for (const word of [...rest.slice(0, at), ...rest.slice(at + size)]) {
        const said = /^(\d{1,2})(st|nd|rd|th)?$/.exec(word),
          number = said ? Number(said[1]) : FIRST.test(word) ? 1 : ORDINALS.indexOf(word) + 1;
        if (number && (!day || day === number)) day = number;
        else if (!FILLER.test(word)) return null;
      }
      return day > 30 ? null : { month, day: day || 1, year };
    }
  return null;
}
const readable = (date) =>
  new Intl.DateTimeFormat('en-AU', {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  }).format(new Date(date + 'T12:00:00Z'));
module.exports = { hijriDay, readable };
