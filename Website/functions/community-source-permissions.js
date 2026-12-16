// Source associations retain their native module authority during merge/recovery.
'use strict';
const M = require('./community-identity'),
  S = require('./community-source-review'),
  Store = require('./community-store');
function grants(links) {
  if (!Array.isArray(links)) M.fail(409, 'Source history needs assisted authority review.');
  const required = new Set(['membership-community', 'membership-admin']);
  for (const item of links) {
    const link = item?.data;
    if (!link || typeof link !== 'object')
      M.fail(409, 'Source history needs assisted authority review.');
    if (
      (link.sourceType === 'form-insights-respondent' || link.sourceType === undefined) &&
      link.module === 'form-insights' &&
      link.role === 'respondent'
    ) {
      required.add('form-insights-people');
      continue;
    }
    const kind =
      typeof link.sourceType === 'string' && Object.hasOwn(S.kinds, link.sourceType)
        ? S.kinds[link.sourceType]
        : null;
    if (!kind || link.module !== kind.module || link.role !== kind.role)
      M.fail(
        409,
        'An unsupported or inconsistent source association requires assisted review before merge or recovery.'
      );
    for (const permission of kind.grants) required.add(permission);
  }
  return [...required];
}
async function requireAccess(db, tx, actor, links) {
  return Store.requireAccess(db, actor, grants(links), tx);
}
module.exports = { grants, requireAccess };
