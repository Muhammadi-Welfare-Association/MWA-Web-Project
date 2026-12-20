const test = require('node:test'),
  assert = require('node:assert/strict');
const { venueAnswer, instant } = require('./mwa-ai-venues');
const { publicReader } = require('./mwa-ai-public-reader');
const Lookups = require('./mwa-ai-lookups');
const A = require('./mwa-ai');
const NOW = new Date('2026-12-20T01:00:00Z'); // noon on Sunday in Sydney
const DAY = '2027-01-16';
const venue = (id, name, extra = {}) => ({ id, name, active: true, hireable: true, ...extra });
const VENUES = [
  venue('main', 'Main Hall', { capacity: 300, bufferHours: 1 }),
  venue('h2', 'Hall 2'),
  venue('h3', 'Hall 3'),
  venue('h4', 'Hall 4'),
  venue('office', 'Office', { hireable: false }),
  venue('all', 'Entire MWA Precinct', { coversAllVenues: true })
];
const at = (date, hour) => new Date(instant(date, hour * 60)).toISOString();
const booked = (venueId, from, to, extra = {}) => ({
  venueId,
  audience: 'family',
  startAt: at(DAY, from),
  endAt: at(DAY, to),
  ...extra
});
const ask = (extra = {}, bookings = [], now = NOW) =>
  venueAnswer(
    { venueDiary: async () => ({ venues: VENUES, bookings }) },
    {
      query: '',
      date: DAY,
      startTime: '17:00',
      endTime: '22:00',
      audience: 'family',
      eventType: 'birthday',
      ...extra
    },
    now
  );
test('missing details are listed together and nothing is read or assumed', async () => {
  const { answer } = await venueAnswer(
    { venueDiary: () => assert.fail('read before the details were known') },
    { query: 'Main Hall', date: DAY, startTime: '', endTime: '25:00', audience: '', eventType: '' },
    NOW
  );
  for (const part of [/start time/, /finish time/, /ladies only/, /type of event/])
    assert.match(answer, part);
  assert.doesNotMatch(answer, /the date/);
});
test('a free hall is confirmed as available, with the booking panel filled in', async () => {
  const { answer, links } = await ask({ query: 'main hall' });
  assert.match(answer, /Saturday.? 16 January 2027, 5:00 pm to 10:00 pm, family event/);
  assert.match(answer, /Main Hall \(up to 300 people\) is AVAILABLE at the moment/);
  assert.match(answer, /approves each booking/);
  assert.deepEqual(links[0].booking, {
    title: 'Birthday',
    audience: 'family',
    date: DAY,
    start: '17:00',
    end: '22:00',
    venueId: 'main'
  });
});
test('without a hall every suitable free one is listed, and only those', async () => {
  const { answer, links } = await ask({}, [booked('h2', 18, 19)]);
  assert.match(answer, /• Main Hall/);
  assert.match(answer, /• Hall 3/);
  assert.doesNotMatch(answer, /Hall 2|Hall 4|Office|Precinct/);
  assert.equal(links[0].booking.venueId, undefined);
  assert.match((await ask({ audience: 'ladies' })).answer, /• Hall 4/);
});
test('a taken hall gives nearest free times, including its clean-up time, and other free halls', async () => {
  // Main Hall is booked 2 pm to 6 pm and needs an hour afterwards.
  const { answer, links } = await ask({ query: 'Main Hall' }, [booked('main', 14, 18)]);
  assert.match(answer, /Main Hall is NOT AVAILABLE/);
  // Finishing at 1 pm leaves the hour before the 2 pm booking.
  assert.match(answer, /Main Hall: 8:00 am to 1:00 pm(?!, or)/);
  assert.match(answer, /Other venues free[^]*• Hall 2[^]*• Hall 3/);
  assert.equal(links[0].booking.venueId, undefined);
  assert.equal(links[0].booking.start, undefined);
  const evening = await ask({ query: 'Main Hall', endTime: '20:00' }, [booked('main', 14, 18)]);
  assert.match(evening.answer, /10:00 am to 1:00 pm, or 7:00 pm to 10:00 pm/);
});
test('ladies programmes and whole-site bookings block other halls as on the calendar', async () => {
  const ladies = await ask({ query: 'Hall 2' }, [booked('main', 17, 20, { audience: 'ladies' })]);
  assert.match(ladies.answer, /Hall 2 is NOT AVAILABLE/);
  const site = await ask({}, [booked('all', 0, 24)]);
  assert.match(site.answer, /NO venue is available/);
  assert.match(
    site.answer,
    /Nearby dates free at the same time:\n• Sunday.? 17 January 2027: Main/
  );
  const restricted = await ask({ query: 'Hall 4' });
  assert.match(restricted.answer, /Ladies only programmes/);
  assert.doesNotMatch(restricted.answer, /Hall 4: /);
});
test('six hours notice applies to the request and to every suggestion', async () => {
  const { answer } = await ask({
    query: 'Main Hall',
    date: 'today',
    startTime: '14:00',
    endTime: '16:00'
  });
  assert.match(answer, /too soon\. Bookings must start at least 6 hours/);
  assert.match(answer, /Main Hall: 6:00 pm to 8:00 pm\n/);
  assert.match((await ask({ date: '2026-12-19' })).answer, /already passed/);
});
test('weekday names, overnight events and daylight saving use Sydney time', async () => {
  assert.match((await ask({ date: 'saturday' })).answer, /Saturday.? 26 December 2026/);
  const sunday = { date: 'sunday', startTime: '09:00', endTime: '11:00' };
  assert.match((await ask(sunday)).answer, /Sunday.? 27 December 2026/);
  const night = await ask({ startTime: '18:00', endTime: '06:00' });
  assert.match(night.answer, /6:00 pm to 6:00 am the next day/);
  assert.equal(instant('2027-01-16', 1020), Date.parse('2027-01-16T06:00:00Z'));
  assert.equal(instant('2027-07-16', 1020), Date.parse('2027-07-16T07:00:00Z'));
  assert.equal(instant('2027-10-03', 150), null);
});
test('an unknown hall name is admitted and a failed check never sounds like an answer', async () => {
  assert.match((await ask({ query: 'Garden Room' })).answer, /could not match that venue/);
  const { answer } = await venueAnswer(
    { venueDiary: async () => Promise.reject(Error('down')) },
    { date: DAY, startTime: '17:00', endTime: '22:00', audience: 'family', eventType: 'x' },
    NOW
  );
  assert.match(answer, /could not check/);
  assert.doesNotMatch(answer, /available at|NOT AVAILABLE/i);
});
test('only venue, audience and times are read; names, contacts and IDs never leave', async () => {
  const selected = [];
  const row = { ...booked('main', 14, 18), title: 'SECRET', contactName: 'SECRET', id: 'SECRET' };
  const raw = (name) => {
    const chain = {
      where: () => chain,
      orderBy: () => chain,
      select: (...keys) => (selected.push(keys), chain),
      limit: () => chain,
      get: async () => {
        const docs =
          name === 'venues'
            ? [{ id: 'main', data: () => ({ name: 'Main Hall', notes: 'SECRET' }) }]
            : [{ id: 'SECRET', data: () => row }];
        return { docs, size: docs.length };
      }
    };
    return chain;
  };
  const diary = await publicReader({ collection: raw }).venueDiary(0, 1);
  assert.deepEqual(selected, [['venueId', 'audience', 'startAt', 'endAt']]);
  assert.equal(diary.bookings.length, 1);
  assert(!JSON.stringify(diary).includes('SECRET'));
});
test('a cut-off list of bookings is refused rather than reported as free', async () => {
  const chain = {};
  for (const step of ['where', 'orderBy', 'select', 'limit']) chain[step] = () => chain;
  chain.get = async () => ({ size: 501, docs: [{ id: 'main', data: () => ({}) }] });
  const venues = {
    limit: () => ({ get: async () => ({ size: 1, docs: [{ id: 'a', data: () => ({}) }] }) })
  };
  const db = { collection: (name) => (name === 'venues' ? venues : chain) };
  await assert.rejects(publicReader(db).venueDiary(0, 1), /Too many bookings/);
});
test('Gemini is told to gather details first, and can send only the known ones', () => {
  const prompt = A.prompt(A.available(), {});
  assert.match(prompt, /ask for all the missing ones together/);
  const [item] = Lookups.clean([
    { kind: 'venue', startTime: '17:00', endTime: 5, audience: 'unknown', eventType: 'a\nb' }
  ]);
  assert.deepEqual(
    [item.startTime, item.endTime, item.audience, item.eventType],
    ['17:00', '', '', 'a b']
  );
});
