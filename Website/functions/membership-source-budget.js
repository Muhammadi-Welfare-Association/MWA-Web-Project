'use strict';
function valid(value) {
  if (!value) return false;
  const total = value.sourceTotalCents,
    allocated = value.allocatedCents,
    returned = value.returnedExcessCents ?? 0;
  return (
    [total, allocated, returned].every((n) => Number.isSafeInteger(n) && n >= 0) &&
    Number.isSafeInteger(allocated + returned) &&
    allocated + returned <= total
  );
}
module.exports = { valid };
