import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('InsightsMapping persists only minimal scan job state without full schema/mapping payloads', () => {
  const source = fs.readFileSync(new URL('./InsightsMapping.jsx', import.meta.url), 'utf8');
  assert.match(source, /export function serializeScanState\(/);
  assert.match(source, /sessionStorage\.setItem\(storageKey,\s*serializeScanState\(/);

  // Evaluate the exported pure helper directly to confirm result/fields/mapping payloads are stripped.
  const match = source.match(/export function serializeScanState\([\s\S]*?\n\}/);
  assert.ok(match, 'serializeScanState helper must be defined');
  const serializeScanState = new Function(
    match[0].replace(/^export\s+/, '') + '\nreturn serializeScanState;'
  )();
  const serialized = JSON.parse(
    serializeScanState({
      formId: 'form-1',
      revision: 'rev-2',
      copyFrom: 'form-0',
      jobs: {
        target: {
          jobId: 'job-123',
          scanned: 42,
          status: 'complete',
          result: {
            fields: [{ id: 'f1', label: 'Full Name' }],
            mapping: { entries: [{ fieldId: 'f1', role: 'respondent-name' }] }
          }
        },
        empty: { status: 'idle' }
      }
    })
  );
  assert.deepEqual(serialized, {
    formId: 'form-1',
    revision: 'rev-2',
    copyFrom: 'form-0',
    jobs: { target: { jobId: 'job-123', scanned: 42 } }
  });
});

test('AuthContext clearAdminWorkspace scrubs sessionStorage on admin sign-out', () => {
  const authContext = fs.readFileSync(
    new URL('../../Centralised Calendar/src/contexts/AuthContext.jsx', import.meta.url),
    'utf8'
  );
  const block = authContext.match(/const clearAdminWorkspace = \(\) => \{[\s\S]*?\n {2}\};/);
  assert.ok(block, 'clearAdminWorkspace must exist in AuthContext.jsx');
  assert.match(block[0], /window\.sessionStorage\?\.clear\(\)/);
});
