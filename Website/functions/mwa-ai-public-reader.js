// Read-only capability facade for assistant fact tools. No arbitrary collection,
// document, field, unbounded query or mutation API is available to these tools.
const { FIELDS: PROGRAMME } = require('./mwa-ai-programme-details');
const fields = {
  events: [
    'title',
    'startAt',
    'startPrayer',
    'status',
    'departmentName',
    'visibility',
    'masked',
    ...PROGRAMME
  ],
  keyIslamicEvents: ['name', 'month', 'day', 'category', 'enabled'],
  registrationListings: ['title', 'description', 'expiryDate', 'expiresAt']
};
// The only range filters each collection accepts.
const ranges = {
  events: ['startAt', ['>=', '<']],
  registrationListings: ['expiresAt', ['>']]
};
const MAX_VENUES = 101,
  MAX_BOOKINGS = 501;
const deny = () => {
  throw Error('MWA Khadim supports public information only');
};
function publicReader(db) {
  return Object.freeze({
    // The same projection as the public /api/membership-info route: benefits and fees only.
    async membershipInfo() {
      const { benefits, fees } = await require('./membership-public').info(db);
      return { benefits, fees };
    },
    // When venues are taken, as the public calendar shows. Only these fields are ever read.
    async venueDiary(from, to) {
      const snap = await db.collection('venues').limit(MAX_VENUES).get();
      if (snap.size >= MAX_VENUES) throw Error('Too many venues to check');
      const venues = snap.docs.map((doc) => {
        const v = doc.data();
        return {
          id: doc.id,
          name: v.name,
          capacity: v.capacity,
          coversAllVenues: v.coversAllVenues,
          bufferHours: v.bufferHours,
          bufferMinutes: v.bufferMinutes,
          active: v.active !== false,
          hireable: v.hireable !== false
        };
      });
      // The calendar's own conflict query, venue by venue. A cut-off list is never trusted.
      const diaries = await Promise.all(
        venues.map((v) =>
          db
            .collection('events')
            .where('venueId', '==', v.id)
            .where('status', 'in', ['pending', 'confirmed'])
            .where('startAt', '<', new Date(to).toISOString())
            .where('endAt', '>', new Date(from).toISOString())
            .orderBy('startAt')
            .orderBy('endAt')
            .select('venueId', 'audience', 'startAt', 'endAt')
            .limit(MAX_BOOKINGS)
            .get()
        )
      );
      if (diaries.some((diary) => diary.size >= MAX_BOOKINGS))
        throw Error('Too many bookings to check');
      return {
        venues,
        bookings: diaries.flatMap((diary) =>
          diary.docs.map((doc) => {
            const { venueId, audience, startAt, endAt } = doc.data();
            return { venueId, audience, startAt, endAt };
          })
        )
      };
    },
    doc(path) {
      if (path !== 'calendarSettings/hijri') return deny();
      return Object.freeze({
        async get() {
          const snap = await db.doc(path).get();
          return {
            exists: snap.exists,
            data: () => ({ overrides: snap.exists ? snap.data().overrides || [] : [] })
          };
        }
      });
    },
    collection(name) {
      if (!Object.hasOwn(fields, name)) return deny();
      let query = db.collection(name),
        selected = false,
        bounded = false;
      const limits = new Set();
      const chain = {
        where(field, op, value) {
          if (
            ranges[name]?.[0] !== field ||
            !ranges[name][1].includes(op) ||
            typeof value !== 'string' ||
            !Number.isFinite(Date.parse(value))
          )
            return deny();
          limits.add(op);
          query = query.where(field, op, value);
          return chain;
        },
        orderBy(field) {
          if (ranges[name]?.[0] !== field) return deny();
          query = query.orderBy(field);
          return chain;
        },
        select(...names) {
          if (!names.length || names.some((field) => !fields[name].includes(field))) return deny();
          selected = true;
          query = query.select(...fields[name]);
          return chain;
        },
        limit(n) {
          if (!Number.isInteger(n) || n < 1 || n > 501) return deny();
          bounded = true;
          query = query.limit(n);
          return chain;
        },
        async get() {
          if (
            !selected ||
            !bounded ||
            (ranges[name] && ranges[name][1].some((op) => !limits.has(op)))
          )
            return deny();
          const snap = await query.get();
          const docs = snap.docs
            .map((doc) => doc.data())
            .filter((row) =>
              name === 'events'
                ? row.status === 'confirmed' &&
                  !row.masked &&
                  row.visibility !== 'private' &&
                  String(row.departmentName || '')
                    .trim()
                    .toLowerCase() === 'mwa programs'
                : row.enabled !== false
            )
            .map((row) => ({
              data: () =>
                Object.fromEntries(
                  fields[name]
                    .filter((key) => Object.hasOwn(row, key))
                    .map((key) => [key, row[key]])
                )
            }));
          return { docs, size: snap.size };
        }
      };
      return Object.freeze(chain);
    }
  });
}
module.exports = { publicReader };
