# MWA website and calendar

Firebase project: `project-7a4fb531-414f-4ade-88e`.

- Website: https://mwa-community-web.web.app
- Admin entry: https://mwa-community-web.web.app/admin-login
- Website CMS: https://mwa-community-web.web.app/cms
- Calendar with the same browser sign-in: https://mwa-community-web.web.app/calendar/
- Existing calendar address: https://eventscalendar.muhammadiwelfare.org.au

The website and the sibling `Centralised Calendar` folder are the local source code. Install website dependencies with `npm ci`, then `npm run build`. The build creates the website, its `/calendar/` mount and the existing standalone calendar bundle. Calendar dependencies also need to be installed in its own folder. Run `npm run dev` for the website alone. Do not use an unrestricted Firebase deploy: use the explicit hosting targets in `npm run deploy`. Install CMS dependencies with `npm --prefix functions ci`. Deploy the CMS separately with `firebase deploy --only functions:mwa-website`.

The existing calendar Authentication provider, verified admin team, password policy and booking services are reused. Sign in through the website; the calendar under `/calendar/` shares the browser session. Browsers isolate sign-in and visitor preferences between different domains, so existing calendar domains link back to the website's admin entry. Guests continue to see the public calendar. Member Login remains the prototype membership demonstration.

The six palettes live in `shared/palettes.js`; both apps import `shared/appearance.js`. Published CMS content lives in `websiteContent/main`. Publishing also updates public `calendarSettings/websiteAppearance`, which both apps watch. Visitor overrides use `mwa-appearance-v1` in browser storage. Resetting appearance resumes website defaults. Logo updates also reach the calendar. Content writes require an existing approved admin session, validate the full document, and reject stale revisions. No booking records, existing functions or Firestore rules were changed.

The exported prototype content is the initial seed, including sample prayer/programme information. These website panels remain prototype content; the linked calendar uses the existing live calendar services. The architecture document was reviewed as context; its broader finance, membership and future module roadmap has not been implemented.

Visual changes in Centralised Calendar are limited to `src/main.jsx`, `src/App.jsx`, `src/components/Header.jsx`, `src/components/AppearanceControl.jsx`, `src/website-appearance.css`, `src/assets/mwa-logo.png` and `vite.config.js`. A dated archive beside Website preserves the entire old website and a separate backup preserves the original calendar files. Restore those files and redeploy the calendar bundle to roll back its appearance. Existing booking business code and rules remain authoritative in Centralised Calendar.

Verification: the existing 48 calendar utility tests pass; five CMS validation tests pass. Production builds cover both calendar base paths. Public CMS reads and denied anonymous writes are checked separately. Real admin authentication requires the account holder's Google sign-in; no credentials or test bookings are created by this migration.

The decorative sun arc shows the current daylight progress at the MWA centre in Kemps Creek, using the calendar’s existing location and solar calculation. It refreshes each minute in Australia/Sydney time (including daylight saving) and hides the sun at night. Its sunrise/sunset labels are calculated; the separate prayer timetable remains prototype content.

The public `/calendar/` page now retains the website header. The existing calendar runs in a same-origin `/calendar-app/` frame to preserve its styles, dialogs and booking behaviour. Calendar entry points opened directly redirect to the website shell. The website header reuses the existing admin AuthProvider and changes from Admin Login to Admin Sign out for an approved admin.

The website header includes Home on every page. Approved admins see Admin Sign out and an Admin Console navigation link. The console presents 12 modules with icons; Events & Bookings Hub, Calendar Management, Tools & Automation and Website CMS are active; the remaining modules are marked Coming soon. Key Islamic Events now has its own public website page at `/islamic-events/`; its existing content, filters and admin editing stay unchanged.

CMS access waits for both Firebase sign-in restoration and the existing admin-team check. A CMS-specific login returns to `/cms`, while a normal admin login opens the console. The CMS backend intentionally keeps revoked-token checks enabled. Its runtime service account (`178942309467-compute@developer.gserviceaccount.com`) requires the single read permission `firebaseauth.users.get`; the custom role is in `infrastructure/cms-session-verifier-role.json`. Owner approval was received and the production binding was applied on 27 October 2026. This is a permanent, unconditional service-account permission, not a temporary grant to an individual admin. All approved MWA admins can edit and publish through the same CMS role check, including admins added later through the existing admin-team process. A signed-in admin who cannot be verified sees an access-check retry, rather than another sign-in link.

### Build environment and App Check rollout (Issue #58)

- **Env files:** the integrated build (website and both calendar bundles) reads one env folder, `Website/.env*`. `npm run setup-env` writes `Website/.env.local` and a copy at `Centralised Calendar/.env.local` for the standalone Calendar dev server. It preserves optional `VITE_` flags such as `VITE_MWA_AI_ENABLED` (MWA Khadim) when it regenerates the file, even with `--force`, which refreshes only the Firebase keys.
- **Build guard:** a build for the real Firebase project stops unless `VITE_MWA_AI_ENABLED` is explicitly `true` or `false` (see `.env.example`). Synthetic `demo-mwa` CI builds only warn.
- **App Check on public endpoints:** Website enquiry submit, registration submit, the public Niaz changes (`eoi`, `eoi-edit`, `consent`, `preferences`, `withdraw`), the public reciter form and reply page, the public volunteer page and private links, and donation checkout check App Check tokens. So do the Calendar `getPublicEvents`, `checkSlotConflicts` and `getVenueAvailability` callables.
  - One functions setting per area: `MWA_APPCHECK_ENQUIRIES_MODE`, `MWA_APPCHECK_REGISTRATIONS_MODE`, `MWA_APPCHECK_NIAZ_MODE`, `MWA_APPCHECK_DONATIONS_MODE`, `MWA_APPCHECK_RECITERS_MODE`, `MWA_APPCHECK_VOLUNTEERS_MODE`, `MWA_APPCHECK_CALENDAR_PUBLIC_MODE`.
  - Each is `off`, `monitor` (the default: verify and log `pass` / `missing` / `invalid`, never block) or `enforce` (reject without a valid token).
  - Logs carry only the area, endpoint, mode and outcome.
  - Switch an area to `enforce` only after its monitor logs show no legitimate `missing` / `invalid` traffic.
- **Exempt:** `icalFeed` deliberately has no App Check, because calendar subscribers cannot present tokens.
- **Browser side:** the public forms (and Khadim's enquiry and donation flows) attach a token from the shared App Check instance in `Centralised Calendar/src/firebase/firebase.js`. The token is requested only at submit time, with a 4-second cap, and the request is sent without one if App Check is unavailable.

### Branded calendar exports and booking shades

Monthly and annual PDF exports share the current published website logo, Segoe UI/system fonts, and the selected appearance palette. PDFs always use a light paper background, including when the screen is in dark mode. Classic uses clean rules; Decorative adds a restrained frame and arch details. Both support A4 and A3. Crowded monthly listings continue on additional pages. Annual exports retain the twelve-month overview and add a complete programme listing when a month cannot hold its summary. Gregorian/Hijri calculations, existing export filters and public/admin permissions are preserved.

Booking types now use six coordinated shades (Deep, Signature, Mid, Soft, Mist and Stone) from the active palette. Change a type's shade in Calendar Admin > Booking Types > Edit. The saved `paletteTone` index follows future palette and light/dark changes; legacy `colorHex` data remains stored but is no longer used for calendar colours. Existing types receive distinct default shades without a database migration. Labels and existing pending/private indicators remain visible. Contrast checks cover all six schemes in light and dark modes.

Every website build stamps the embedded calendar URL with a release identifier so visitors receive the corresponding calendar bundle. HTML/routes revalidate on each visit; hashed assets retain long-term caching.


### Shared calendar administration and audit history

Calendar Management (`/calendar-management/`) contains a date-only Gregorian/Hijri calendar and the existing monthly moon-sighting controls. Tools & Automation (`/tools-automation/`) contains Admin Team and Audit Log. The Events & Bookings admin menu now contains approvals, confirmed bookings, venues and booking types. The same approved-admin session gates both new modules; adding/removing admins remains owner-only.

All live client modules watch `calendarSettings/hijri` through `watchHijriSettings`, and use the existing shared Hijri conversion/grid helpers. The website prayer-panel date and Coming together calendar use this source too. Coming together and Today’s programme load the sanitized public event service, showing only unmasked, confirmed MWA Programs. They refresh each minute and on window focus. CMS sample programme fields remain in old backups but are hidden from the editor because event content is managed in Events & Bookings.

Directory, monthly Hijri and Key Islamic Event mutations use authenticated callables (`changeDirectory`, `changeHijriMonth`, `changeIslamicEvent`) that commit changes and their audit record in the same Firestore transaction. CMS publications commit their revision, appearance settings and audit record together. Clients cannot directly write the directories, Islamic reference events, calendar settings or audit log. Existing booking, import, programme-details, admin-team and sign-in functions retain their existing server audit trail. Historical records are assigned a module when read. Module visits, sign-out, local appearance changes and admin PDF exports also record authenticated activity; interaction records are best effort, while new administrative mutations fail if their atomic audit write fails. No historical activity that was never logged can be reconstructed.

Audit Log filters by user (partial email or exact ID), inclusive Sydney date range and module, with before/after details. The protected `getAuditEntries` endpoint scans timestamp-ordered batches so historical logs without a module field remain searchable. A request returns up to 50 matches after scanning at most 1,000 records; Load older activity continues from the last scanned record even when a batch has no matches. No compound index or live-data migration is needed. Future modules must use the shared server audit schema and transactional writes when they become live; their filter labels are already reserved.

Validation: 154 calendar/backend checks and five CMS checks passed, plus Firestore emulator permission checks, concurrent month transactions and a 70-entry pagination/filter integration check. Isolated layout reviews use synthetic accounts only; no production booking, Hijri override or admin-team membership was changed for testing. All five new deployed callables and CMS reject anonymous changes/history access. Deploy new endpoints and the CMS before hosting; publish calendar Firestore rules after the new UI.

### Calendar access and Appearance

The calendar is published only inside the website at `/calendar/`. The website header contains the single Appearance panel; the embedded calendar follows its preferences through `AppearanceSync`.

The old calendar Hosting target publishes `calendar-redirect/`, not an application bundle. It forwards visitors to `https://refreshed.muhammadiwelfare.org.au/calendar/`, preserving query strings and fragments and mapping module entry links. Existing `/v1/**` API and `/ical` subscription rewrites are retained. Keep the legacy domain connected so old bookmarks forward correctly.

Run `npm run deploy` here to build and deploy the website, embedded calendar and legacy forwarding page. `node --test calendar-entry.test.mjs` checks the forwarding routes.
