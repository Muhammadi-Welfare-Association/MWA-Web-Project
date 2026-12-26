'use strict';
// #442: one form can register several children. Each child is a response of its own, holding the
// family's answers too, and all of them carry the same family reference.
const { createHash } = require('node:crypto');
const model = import('./registration-model.mjs');
/** The first child keeps the submission's own id, so a repeated submission is still recognised. */
const rowId = (responseId, child) =>
  child === 1
    ? responseId
    : createHash('sha256')
        .update(responseId + ':child:' + child)
        .digest('hex');
const familyReference = (responseId) => 'MWA-F-' + responseId.slice(0, 12).toUpperCase();
const responseReference = (id) => 'MWA-R-' + id.slice(0, 12).toUpperCase();
/** What each child's response adds to, or replaces in, the response a single form would save. */
async function rows(responseId, settings, children, createdAt) {
  const { totalFee } = await model,
    total = totalFee(settings.fee, children.length);
  return children.map((answers, index) => {
    const id = rowId(responseId, index + 1);
    return {
      id,
      answers,
      reference: responseReference(id),
      // A millisecond apart, so the newest-first list shows Child 1 before Child 2.
      createdAt: new Date(createdAt - index).toISOString(),
      family: {
        reference: familyReference(responseId),
        child: index + 1,
        children: children.length,
        fee: settings.fee,
        total,
        feeNote: settings.feeNote
      }
    };
  });
}
module.exports = { rowId, familyReference, rows };
