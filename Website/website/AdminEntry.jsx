import React, { lazy, useEffect } from 'react';
import { useAuth } from '@calendar/contexts/AuthContext.jsx';
import AdminLoginCard from './AdminLoginCard.jsx';
import AdminBackButton from '@calendar/components/AdminBackButton.jsx';
import { adminReturnTarget } from './admin-entry-route.mjs';
const modules = {
  membership: lazy(() => import('./MembershipAdmin.jsx')),
  niaz: lazy(() => import('./NiazAdmin.jsx')),
  'speakers-reciters': lazy(() => import('./RecitersAdmin.jsx')),
  volunteers: lazy(() => import('./VolunteersAdmin.jsx')),
  donations: lazy(() => import('./DonationsAdmin.jsx')),
  expenses: lazy(() => import('./ExpensesAdmin.jsx')),
  treasurer: lazy(() => import('./TreasurerDashboard.jsx')),
  'social-media': lazy(() => import('./SocialMediaAdmin.jsx')),
  'form-builder': lazy(() => import('./FormBuilder.jsx')),
  competitions: lazy(() => import('./CompetitionAdmin.jsx')),
  'form-insights': lazy(() => import('./FormInsights.jsx')),
  'insights-detail': lazy(() => import('./InsightsDetail.jsx')),
  'insights-people': lazy(() => import('./InsightsPeople.jsx')),
  'help-centre': lazy(() =>
    import('./HelpCentre.jsx').then((m) => ({ default: m.AdminHelpCentre }))
  ),
  resources: lazy(() => import('./ResourcesAdmin.jsx')),
  'test-data': lazy(() => import('./TestDataAdmin.jsx')),
  gallery: lazy(() => import('./GalleryPage.jsx').then((m) => ({ default: m.AdminGallery })))
};
const AdminConsole = lazy(() => import('./AdminConsole.jsx'));
export default function AdminEntry() {
  const session = useAuth(),
    query = new URLSearchParams(location.search);
  const returnTo = adminReturnTarget(query.get('returnTo'));
  const destination = returnTo?.includes('module=help-centre')
    ? 'Help Centre'
    : returnTo?.includes('module=test-data')
      ? 'Delete test data'
      : returnTo?.includes('module=resources')
        ? 'Resources Library'
        : returnTo?.includes('module=membership')
          ? 'Membership Management'
          : returnTo?.includes('module=competitions')
            ? 'Competition Management'
            : returnTo?.includes('module=treasurer')
              ? "Treasurer's Dashboard"
              : returnTo?.includes('module=social-media')
                ? 'Social Media Administration'
                : returnTo?.includes('module=donations')
                  ? 'Donation Administration'
                  : returnTo?.includes('module=expenses')
                    ? 'Expenses Administration (UAT Preview)'
                    : returnTo?.includes('module=niaz')
                      ? 'Niaz Administration'
                      : returnTo?.includes('module=speakers-reciters')
                        ? 'Speakers & Reciters'
                        : returnTo?.includes('module=volunteers')
                          ? 'Volunteer Administration'
                          : returnTo?.includes('module=form-builder')
                            ? 'Form Builder'
                            : returnTo?.includes('insights')
                              ? 'Form Insights'
                              : returnTo?.startsWith('/cms')
                                ? 'Website CMS'
                                : returnTo?.startsWith('/enquiries')
                                  ? 'Contact & Enquiries'
                                  : returnTo?.startsWith('/tools-automation')
                                    ? 'Tools & Automation'
                                    : returnTo?.startsWith('/calendar-management')
                                      ? 'Calendar Management'
                                      : 'Events & Bookings';
  useEffect(() => {
    window.mwaPageReady?.();
  }, []);
  useEffect(() => {
    if (!session.loading && session.isAdmin && returnTo) location.replace(returnTo);
  }, [session.loading, session.isAdmin, returnTo]);
  if (session.loading)
    return (
      <div className="admin-welcome">
        <AdminBackButton />
        <p>Checking your admin session…</p>
      </div>
    );
  if (session.isAdmin && returnTo)
    return (
      <div className="admin-welcome">
        <p>Opening your workspace…</p>
      </div>
    );
  if (session.isExpenseClaimant && !session.isAdmin)
    return (
      <section className="admin-console" aria-labelledby="expense-admin-blocked">
        <AdminBackButton />
        <div className="admin-console-intro">
          <div className="eyebrow">ACCESS RESTRICTED · 403</div>
          <h1 id="expense-admin-blocked">Admin Console access is not permitted.</h1>
          <p role="alert">
            Volunteer Expenses accounts cannot open Admin Console modules. Continue to the Expenses
            Claimant Portal instead, or sign out to switch accounts.
          </p>
          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', marginTop: '16px' }}>
            <a className="btn" href="/expenses/">
              Open Expenses Portal
            </a>
            <button className="btn alt" type="button" onClick={() => session.logout?.()}>
              Sign out
            </button>
          </div>
        </div>
      </section>
    );
  const Module = session.isResponseViewer ? modules['form-builder'] : modules[query.get('module')];
  if (session.isResponseViewer || (session.isAdmin && Module)) return <Module />;
  if (session.isAdmin) return <AdminConsole email={session.user?.email} />;
  return (
    <div className="mwa-admin-auth">
      <AdminBackButton />
      <div className="admin-auth-intro">
        <div className="eyebrow">ONE MWA · ONE ADMIN ACCOUNT</div>
        <h1>Admin login.</h1>
        <p>
          {returnTo
            ? 'Sign in to continue to ' +
              destination +
              '. Your account must have access to this module.'
            : 'Use your MWA admin account to open the modules assigned to you.'}
        </p>
      </div>
      <AdminLoginCard {...session} />
    </div>
  );
}
