import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const directory = path.dirname(fileURLToPath(import.meta.url));
async function load(file) {
  const built = await build({
    entryPoints: [path.join(directory, file)],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    packages: 'external',
    define: { 'import.meta.env': '{}' },
    plugins: [
      {
        name: 'fixture',
        setup(b) {
          b.onResolve({ filter: /community-auth\.js$/ }, (a) => ({ path: a.path, namespace: 'f' }));
          b.onLoad({ filter: /.*/, namespace: 'f' }, () => ({
            contents: 'export const communityAuth={};export const portalApi=()=>{};'
          }));
        }
      }
    ]
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', built.outputFiles[0].text)(
    createRequire(import.meta.url),
    module,
    module.exports
  );
  return module.exports;
}
const show = (component, props) => renderToStaticMarkup(React.createElement(component, props));
test('the dashboard shows each number with its time, and says when one could not be counted', async () => {
  const { DashboardView } = await load('MembershipDashboard.jsx'),
    data = {
      asOf: '2027-08-10T01:00:00.000Z',
      actions: [
        { id: 'needs-referees', page: 'applications', count: 3 },
        { id: 'secretary-checks', page: 'applications', count: 0 },
        { id: 'community-review', page: 'review', unavailable: true }
      ],
      membership: {
        value: {
          total: 5,
          paid: 2,
          notPaid: 1,
          suspended: 1,
          noFee: 1,
          ended: 4,
          needsChecking: 0
        }
      },
      fees: {
        value: {
          since: '2027-07-01',
          receivedCents: 28000,
          paymentsNotIncluded: 1,
          owingCents: 14000,
          feesNotIncluded: 0
        }
      }
    },
    html = show(DashboardView, { data, onOpen() {} });
  assert.match(html, /Counted 10 Aug 2027, 11:00/);
  assert.match(html, /Applications that need referees<\/span><strong>3</);
  assert.match(html, /Community review items<\/span><em>Could not be counted</);
  assert.match(html, /Nothing waiting: applications waiting for the Secretary’s checks\./);
  assert.match(html, /Total members<\/dt><dd>5</);
  assert.match(html, /Fees received since 1 July 2027<\/dt><dd>\$280\.00</);
  assert.match(html, /refunded or need checking: 1\./);
  const failed = show(DashboardView, {
    data: { ...data, actions: [], membership: { unavailable: true }, fees: null },
    onOpen() {}
  });
  assert.match(failed, /No partial number is shown/);
  assert.doesNotMatch(failed, /Total members|Fees received|Needs action/);
});
test('own activity shows the type, title and date, and who to contact', async () => {
  const { default: Own, OwnActivityList } = await load('MembershipOwnActivity.jsx'),
    html = show(OwnActivityList, {
      data: {
        items: [
          { id: 'a', label: 'Registration form', title: 'Summer camp', date: '2027-03-12' },
          { id: 'b', label: 'Tutoring enquiry', title: '', date: null }
        ],
        incomplete: false
      }
    });
  assert.match(html, /<strong>Summer camp<\/strong><span>Registration form, 12 March 2027</);
  assert.match(html, /<strong>Tutoring enquiry<\/strong><span>date not recorded</);
  assert.match(
    show(OwnActivityList, { data: { items: [], incomplete: false } }),
    /no activity to show yet/
  );
  assert.equal(show(Own, { uid: 'u', enabled: false }), '');
  assert.match(show(Own, { uid: 'u', enabled: true }), /contact the Membership Secretary/);
});
test('members who were not told by email are listed, and only the Secretary can mark them', async () => {
  const { StandingNotices } = await load('MembershipFeeFollowUp.jsx'),
    items = [
      {
        noticeId: 'n',
        kind: 'ended',
        name: 'Synthetic Member',
        membershipNumber: 'SYN-1',
        mobile: '0491 570 156',
        effectiveDate: '2027-10-01',
        period: '2027-2028',
        totalCents: 14000,
        asOf: '2027-10-01',
        reason: 'no-email'
      }
    ],
    html = show(StandingNotices, { items, canUpdate: true, busy: false, onHandled() {} });
  assert.match(html, /Ended 1 Oct 2027/);
  assert.match(html, /href="tel:0491570156"/);
  assert.match(html, /No email on record/);
  assert.match(html, /Mark as done/);
  assert.doesNotMatch(show(StandingNotices, { items, canUpdate: false }), /Mark as done/);
  assert.match(show(StandingNotices, { items: [], canUpdate: true }), /Nobody is waiting/);
});
