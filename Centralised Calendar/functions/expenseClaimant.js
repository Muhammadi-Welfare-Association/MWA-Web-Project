// Minimal Volunteer claimant session-bridge resolver for syncAdminAccess (#67).
// Mirrors responseViewer.js while enforcing verified Google Auth, #55 sessionAllowed
// guardrails, active claimant status, and atomic UID binding on first sign-in.

const { OWNER_EMAIL, normalizeEmail, sessionAllowed } = require('./adminAccess');

function expensesAccessCollection(env = process.env) {
  return String(env?.MWA_EXPENSES_ENV || '')
    .trim()
    .toLowerCase() === 'production'
    ? 'expenseAccess'
    : '_expensesUat_access';
}

function isActiveClaimant(doc) {
  if (!doc || doc.status !== 'active') return false;
  if (doc.claimantEligible === true) return true;
  return Array.isArray(doc.roles) && doc.roles.includes('volunteer');
}

async function resolveExpenseClaimant(db, uid, token, options = {}) {
  const env = options.env || process.env;
  const email = normalizeEmail(token?.email);
  if (!uid || !email || token?.email_verified !== true || email === OWNER_EMAIL) return null;

  const provider = token.firebase?.sign_in_provider || '';
  // Non-admin Volunteers MUST sign in with verified Google Auth on /expenses/.
  if (provider !== 'google.com') return null;

  const [user, admin, settings] = await Promise.all([
    db.doc('users/' + uid).get(),
    db.doc('adminAllowlist/' + email).get(),
    db.doc('calendarSettings/auth').get()
  ]);

  if (user.data()?.role === 'admin' || admin.exists) return null;

  if (
    !sessionAllowed({
      provider,
      passwordLoginDisabled: settings.exists && settings.data()?.passwordLoginDisabled === true
    })
  )
    return null;

  const col = expensesAccessCollection(env);
  const environment = col === 'expenseAccess' ? 'production' : 'uat';
  const ref = db.doc(`${col}/${email}`);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const g = snap.data();
    if (!isActiveClaimant(g) || (g.uid && g.uid !== uid)) return null;
    if (!g.uid) tx.update(ref, { uid, boundAt: new Date().toISOString() });
    return {
      uid,
      email,
      expenseClaimant: true,
      environment,
      grant: { ...g, uid }
    };
  });
}

module.exports = {
  expensesAccessCollection,
  isActiveClaimant,
  resolveExpenseClaimant
};
