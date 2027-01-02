import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import react from '@vitejs/plugin-react';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('VS-19 (#192): EventExpensesSummary and ProgramExtrasSummary gate legacy inline expenses behind expensesLive while keeping historical notes read-only', async () => {
  const mocks = {
    name: 'vs19-extras-mocks',
    enforce: 'pre',
    resolveId(source) {
      if (source === '../services/eventsService.js') return '\0vs19-events';
      if (source === '../services/expensesCardService.js') return '\0vs19-exp-svc';
      if (source === './NiazCardSponsors.jsx') return '\0vs19-niaz-card';
      if (source === '@mwa/access') return '\0vs19-access';
    },
    load(id) {
      if (id === '\0vs19-events') return 'export const updateProgramExtras = async () => ({});';
      if (id === '\0vs19-exp-svc')
        return 'export const fetchEventExpensesSummary = async () => ({});';
      if (id === '\0vs19-niaz-card') return 'export const NiazCardSponsors = () => null;';
      if (id === '\0vs19-access')
        return 'export const ADMIN_MODULES = [{ id: "expenses", live: false }];';
    }
  };

  const server = await createServer({
    configFile: false,
    root,
    plugins: [mocks, react()],
    server: { middlewareMode: true },
    appType: 'custom'
  });

  try {
    const { ProgramExtrasSummary } = await server.ssrLoadModule(
      '/src/components/ProgramExtras.jsx'
    );
    const { EventExpensesSummary } = await server.ssrLoadModule(
      '/src/components/EventExpensesSummary.jsx'
    );

    const sampleSummary = {
      eventId: 'evt_youth_1',
      environment: 'uat',
      scope: 'all',
      counts: {
        totalClaims: 3,
        pendingClaims: 1,
        committedPurchaseRequests: 1,
        approvedClaims: 1,
        paidClaims: 1,
        reconciledClaims: 1
      },
      totals: {
        committedCents: 25000,
        approvedCents: 30000,
        paidCents: 45000,
        totalUtilisedCents: 100000
      },
      activeBudget: {
        id: 'bdg_1',
        financialYear: 'FY2026-27',
        allocatedAmountCents: 120000,
        totalUtilisedCents: 100000,
        remainingCents: 20000,
        utilisationPct: 83.3,
        alertLevel: 'warning'
      },
      capabilities: {
        canViewReports: true,
        canSubmit: true
      }
    };

    const eventWithLegacy = {
      id: 'evt_youth_1',
      expenses: [{ id: 'leg1', description: 'Historical Tea', amount: 45, paidBy: 'Admin' }]
    };

    // 1. UAT mode (expensesLive=false): EventExpensesSummary renders with UAT badge + deep links, AND inline Expenses Manage remains available
    const uatHtml = renderToStaticMarkup(
      React.createElement(ProgramExtrasSummary, {
        event: eventWithLegacy,
        onManage: () => {},
        canAccessExpenses: true,
        expensesLive: false,
        initialExpensesSummary: sampleSummary
      })
    );
    assert.match(uatHtml, /Expenses Management/);
    assert.match(uatHtml, />UAT</);
    assert.match(uatHtml, /\$250\.00/);
    assert.match(uatHtml, /\$300\.00/);
    assert.match(uatHtml, /\$450\.00/);
    assert.match(uatHtml, /Event Budget \(FY2026-27\)/);
    assert.match(uatHtml, /Near limit/);
    assert.match(
      uatHtml,
      /href="\/admin-login\?module=expenses&amp;tab=reports&amp;eventId=evt_youth_1"/
    );
    assert.match(
      uatHtml,
      /href="\/admin-login\?module=expenses&amp;tab=new-expense&amp;eventId=evt_youth_1"/
    );
    assert.match(uatHtml, /Historical Tea/);
    assert.doesNotMatch(uatHtml, /Legacy Inline Expense Notes/);

    // 2. Live mode (expensesLive=true): historical inline notes become read-only with NO Manage button for expenses
    const liveWithLegacyHtml = renderToStaticMarkup(
      React.createElement(ProgramExtrasSummary, {
        event: eventWithLegacy,
        onManage: () => {},
        canAccessExpenses: true,
        expensesLive: true,
        initialExpensesSummary: { ...sampleSummary, environment: 'production' }
      })
    );
    assert.match(liveWithLegacyHtml, /Legacy Inline Expense Notes \(read-only/);
    assert.match(liveWithLegacyHtml, /Historical Tea/);
    assert.doesNotMatch(liveWithLegacyHtml, />UAT</);
    // Only Reciters and Volunteers should have Manage buttons (2 total), NOT Expenses
    const manageButtons = liveWithLegacyHtml.match(/>Manage<\/button>/g) || [];
    assert.equal(manageButtons.length, 2);

    // 3. Live mode without legacy rows omits the legacy block cleanly
    const liveEmptyHtml = renderToStaticMarkup(
      React.createElement(ProgramExtrasSummary, {
        event: { id: 'evt_clean_1', expenses: [] },
        onManage: () => {},
        canAccessExpenses: true,
        expensesLive: true,
        initialExpensesSummary: { ...sampleSummary, environment: 'production' }
      })
    );
    assert.doesNotMatch(liveEmptyHtml, /Legacy Inline Expense Notes/);

    // 4. Unauthorized admin (no Expenses role) gets calm non-error note; non-expenses admin renders nothing
    const unauthHtml = renderToStaticMarkup(
      React.createElement(EventExpensesSummary, {
        eventId: 'evt_youth_1',
        canAccess: true,
        initialSummary: { unauthorized: true }
      })
    );
    assert.match(unauthHtml, /No Expenses role is assigned/);
    assert.doesNotMatch(unauthHtml, /role="alert"/);

    const hiddenHtml = renderToStaticMarkup(
      React.createElement(EventExpensesSummary, {
        eventId: 'evt_youth_1',
        canAccess: false,
        initialSummary: sampleSummary
      })
    );
    assert.equal(hiddenHtml, '');
  } finally {
    await server.close();
  }
});
