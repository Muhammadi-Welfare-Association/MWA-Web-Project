## Summary
<!-- Briefly describe what changed and why -->

## Linked Issues
<!-- e.g. Closes #1, Part of #11 -->
- Closes #

## Affected Areas
- [ ] `Website/` (Public Website / Shell / CMS UI)
- [ ] `Website/shared/` (Shared Palettes / Appearance / Permissions)
- [ ] `Website/functions/` (`mwa-website` Cloud Functions)
- [ ] `Centralised Calendar/` (Embedded & Standalone Calendar UI)
- [ ] `Centralised Calendar/functions/` or `firestore.rules`
- [ ] `.github/` or Documentation / Handover only

## MWA Project Verification & Governance Checklist (`AGENTS.md`)
- [ ] **Shared Handover Updated:** Updated `Project Documentation/2. Tech Docs/MWA Web Project - Codex and Code Handover.md` in this PR with current state, affected files, actual verification, and Git/deployment status.
- [ ] **Build & Bundle Syntax:** `npm --prefix Website run build` succeeds (Website + embedded Calendar + `node --check` on emitted bundles).
- [ ] **Automated Tests:** Unit, SSR render, and (where applicable) Firestore emulator tests pass.
- [ ] **Admin Team Safety (if Admin/Auth/Shared UI touched):** Verified Admin Team owner + read-only SSR render checks (`admin-team-render.test.mjs` / `AdminTeam.render.test.js`).
- [ ] **Permission Parity (if RBAC/Rules touched):** Shared permission catalogs, `firestore.rules`, backend checks, and frontend guards remain consistent.
- [ ] **Secrets & Privacy Hygiene:** Zero credentials, `.env` values, service-account keys, donor/customer records, or private PII included.

## Deployment Status
- [ ] **Code / Git only** — Production Firebase Hosting & Cloud Functions **not** deployed in this PR.
- [ ] **Preview deployed & verified** (specify URL/environment):
- [ ] **Production deployed & verified** (specify exact Firebase targets & post-deploy check):
