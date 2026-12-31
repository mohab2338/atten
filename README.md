# Attendance

An attendance web app for combining employee fingerprint punches from two sites with
employee-entered excuses/permissions and overtime. It uses Firebase Authentication and Cloud
Firestore for accounts and data, and exports attendance reports to Excel.

## What the current project does

- **Employees** can sign in, record an excuse/permission or overtime period, and review their
  calculated attendance. Their attendance table lists each stored punch, daily delay or
  missed status, excuse and overtime times/descriptions, work-from-home allowance usage,
  and credited totals. Their delay, missed-day, excused-time, and overtime summary tiles
  open matching details.
- **Managers** can review their team and submit approve/reject decisions for an opened
  attendance cycle. The team summary remains available, and managers can select an
  employee to see the same attendance ledger and work-from-home allowance details as
  that employee. Managers with employee records also get the employee views.
- **Administrators** can select an employee and date range to view the same attendance
  ledger as employees, including each retained punch and clickable time-summary details.
  They can also import fingerprint punches from an Excel file, add holidays, start/reopen
  manager evaluations, and export reports. In admin reports, admins can long-press/select
  days to exclude or restore calculated delay, missed-day, and
  incomplete-punch penalties. These adjustments never delete the original punches or
  employee-entered excuses/overtime. A work-from-home tab manages a fixed allowance
  total per employee; each allowance day offsets one eligible missed day, assigned from
  retained attendance records, and the covered dates appear in employee and manager
  ledgers. Allowances do not reset monthly. A fifth report
  tile compares expected workdays with distinct days on which attendance punches exist.
- **Attendance calculations** combine punches, deduplicate punches within 60 minutes,
  count delay minutes only after 09:15 and early-leaving minutes only before 16:30,
  treat Friday and Saturday as days off, and use cycles from the 25th through the 24th.
  Excuse/permission entries immediately excuse only the overlapping delay minutes. Verified
  overtime minutes are pooled across the 25th–24th cycle and then offset the remaining
  delay minute-for-minute; excess overtime does not earn a separate credit or carry to
  another cycle. Excuses take priority over overtime offsets. Manager
  rejection of an excuse or overtime request restores the related delay, and admin
  penalty exclusions can remove it. Cycle overtime is applied to the earliest remaining
  delay minutes first.
  The admin report calculates salary deductions for all employees: each started
  15-minute block of net delay equals a quarter day. The first scheduled day with exactly
  one punch in each 25th–24th cycle is forgiven; later one-punch days add half a day
  each. A day with no punches is a full missed day unless an excuse covers the full
  penalty window, the manager approves the attendance, or an admin excludes that day.
  Overtime never cancels a missed day. Each remaining missed day is a separate one-day
  deduction. The deduction table shows delay, forgotten-punch, and missed-day deductions
  separately and includes all three in its total. Manager approval of an incomplete-punch
  request or an admin penalty exclusion waives its half-day deduction.
  The admin-assigned work-from-home allowance offsets missed-day deductions one-for-one;
  it never offsets delay or forgotten-punch deductions.
- **Manager evaluations** notify managers in the app when the administrator starts a
  review. Each employee's review starts with all attendance/excuse and overtime items
  selected. Managers can clear or adjust the selection, apply approve or reject to the
  selected items, and decide any remaining items individually before submitting that
  employee's review. Employees can see the decisions in their daily attendance table.
  Initial reviews close at 5:00 PM
  local time on the start date if started before 5 PM, otherwise at 5:00 PM the following
  day. Reopened reviews also close at the next upcoming 5:00 PM. Admins may close
  reviews manually at any time. An open app closes and records expired reviews, while
  Firestore rules block late manager submissions even if the app is offline; if nobody is
  signed in at the deadline, the status is recorded as closed on the next app visit.
  Publish the updated `firestore.rules` when deploying these changes.

- **Device synchronization** is a separate Python script (`sync.py`) that reads device
  punches and uploads them to Firestore. It is not part of the published website.
- **Windows desktop app** wraps the attendance web interface in Electron and includes a
  separate administrator-only fingerprint-device page. It can save device connections
  on the local computer, test connections, discover device users, provision Firebase
  employee accounts with an administrator-selected service-account file, and fetch
  punch records for a chosen date period. Its administrator-only Email reports page
  sends attendance summaries to employee addresses with their manager copied. It sends
  directly from the desktop app through Google Workspace SMTP over TLS. Email recipients
  and the sender's App Password are local to the Windows user profile; the password is
  encrypted with Electron secure storage and is not sent to Firestore or included in
  the installer. GitHub Actions builds a Windows installer; the Android app is not
  included in this build.
- **Mobile web punches** are available to employee and employee-manager profiles from
  the `My time` view in popular mobile browsers with Geolocation API support, including
  Safari and Chrome. The browser checks distance from the Louran site (100 m radius);
  reported GPS accuracy is shown for information but does not prevent a punch. The app
  then records using Egypt local time derived from the device clock. Punch-in is before
  12:30 PM; 12:30 PM and later records punch-out. As with GPS, device time can be
  manipulated. The employee
  cannot select the site. To avoid requiring Firebase Functions or a billing-plan
  upgrade, the browser writes punches directly to Firestore and the rules limit creation
  to the signed-in employee and validate required fields and reported bounds.
  The **Check my location** control reports the phone's GPS accuracy and distance to the
  nearest site without recording a punch.
  **Firestore rules cannot verify the phone's actual GPS coordinates or enforce the
  distance calculation. A technically motivated user can bypass the browser check and
  submit fabricated location values. This is a convenience-level control, not
  tamper-resistant proof of presence.**

### Deploying mobile punch rules

After installing Firebase CLI and signing in to the project owner account, deploy the
updated rules (this does not deploy or require Cloud Functions):

```sh
npm install -g firebase-tools
firebase login
firebase deploy --only firestore:rules
```

The website is then published through the existing GitHub Pages workflow.

The browser app is made up of `index.html`, `app.js`, `calc.js`, `geofence.js`, and the company logos
in `assets/`. The login screen alternates the Gateworx and GateLock logos. The browser tab
and desktop application use Gateworx; the desktop window and installer use a simplified
Gateworx symbol icon for clearer rendering at small sizes. The signed-in navigation logo
uses the user's `brand` field (`gateworx` or `gatelock`). Firebase project configuration is in `app.js`;
the web app relies on Firebase Authentication and Firestore
security rules being configured in the Firebase project. The Excel library and Firebase
browser SDK are loaded from their respective CDNs. Its responsive layout fills available
desktop space, adapts controls and summary cards for phones, and keeps wide tables
independently scrollable on smaller screens. the interface uses a full-width white workspace, a uniform black navigation bar with
the signed-in user's company logo, and teal accents.

## Firestore security rules

The app's Firestore rules are kept in [`firestore.rules`](./firestore.rules). To apply them,
open **Firebase Console → Firestore Database → Rules**, replace the rules with the contents
of that file, and publish. Review the rules against any project-specific changes before
replacing rules already in use.

Employees may create their own excuse/permission and overtime entries and delete their own entries.
Administrators can delete any entry. Managers can view their team's entries but cannot
delete entries created by other users. The app's Delete button will only work after rules
allowing an employee to delete their own entry have been published.

The rules also allow each employee and their manager to read that employee's
`attendanceAdjustments` and `workFromHomeAllowances`; only administrators can create,
edit, or remove those records. Publish this file in Firebase Console before using the
report controls or work-from-home allowance tab.

## User brand migration

The migration script sets `brand` on every document in the `users` collection. It assigns
Gateworx to administrators and the existing Gateworx name list, assigns GateLock to the
Elrouby user, and defaults other users to GateLock. It prints a preview and does not write
anything unless `--apply` is specified. The migration updates only the `brand` field and
can safely be rerun.

Use a dedicated virtual environment so the install does not modify your system Python
(this is required on Arch Linux and other PEP 668-managed Python installations):

```sh
python -m venv .venv-brand-migration
.venv-brand-migration/bin/python -m pip install firebase-admin==7.8.0
```

On Windows PowerShell, use `.venv-brand-migration\Scripts\python.exe` instead of
`.venv-brand-migration/bin/python`. Run the preview with that virtual environment's
Python and pass the path to the service-account JSON file:

```sh
.venv-brand-migration/bin/python scripts/migrate_user_brands.py --service-account "C:\path\to\serviceAccount.json"
```

Review the project ID and displayed assignments, then apply:

```sh
.venv-brand-migration/bin/python scripts/migrate_user_brands.py --service-account "C:\path\to\serviceAccount.json" --apply
```

On Windows, replace the Python executable in both commands with
`.venv-brand-migration\Scripts\python.exe`.

The script refuses to run against a service account for a different Firebase project.
It does not copy or modify the credential file. New employee accounts created through
the desktop app save the selected brand; other account-creation methods should set the
`brand` field to `gateworx` or `gatelock`.

## Run locally

From this directory, run:

```sh
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

To run the Windows desktop shell during development, install Node.js 22 or later and
Python 3.11. Create an isolated Python environment and install the device-service
requirements:

```sh
python -m venv .venv
.venv/bin/python -m pip install -r requirements-device.txt
npm ci
```

On Windows, activate `.venv\Scripts\activate` before `npm start`. On Linux or macOS, run:

```sh
ATTENDANCE_PYTHON=.venv/bin/python npm start
```

The first administrator setup in **Fingerprint devices** asks you to select a Firebase
service-account JSON file. The desktop app stores only its local path in its user data
directory; the file is not copied into the installer, sent to GitHub, or included in the
repository. Device communication keys are encrypted using the operating system's
Electron secure storage. Devices must be reachable from the Windows computer over the
local network and use a ZK-compatible protocol supported by `pyzk`.

To enable **Email reports**, the Workspace administrator must permit SMTP access for the
chosen sender account. Enable 2-Step Verification for that account and allow App Passwords
in the Workspace security policy. From the sender's Google Account security settings,
create an App Password for the desktop app; enter the sender address and App Password in
**Email reports**. The App Password is encrypted locally and is never shown again. Enter
each employee's recipient email and their manager's email in the matching **Manager CC**
field, choose a report date range, and use **Send report**. The recipient and manager CC
must both be valid before sending. The sender address must be the authenticated Workspace
account or a Workspace-authorized “Send mail as” alias. If Workspace does not offer App Passwords for the
account or blocks SMTP, an administrator must change that policy or a different mail
authentication method would need to be implemented; do not use the account's normal
Google password.

**Sync users** discovers users on the selected device and compares their device IDs with
existing Firestore `employeeId` values. For unmatched device users, choose **Create
account**, then provide their department, select an existing manager, and enter a temporary
password. This creates a Firebase Authentication login using the device ID as the default
username and a matching employee profile containing the username, manager, department,
brand, employee ID, role, and first-sign-in password-change flag. The selected manager
must already have a Firestore profile with the `manager` role. It does not silently create
accounts or invent passwords. **Fetch and sync records** offers today, the last 7 days,
the last 30 days, or a custom date range, then uploads records that match existing
employee IDs. Punches use a stable employee-and-time document ID, so importing or syncing
the same employee's punch again overwrites it rather than creating a duplicate. Punches
are retained for up to four months: reports hide older punches, and an administrator
session removes expired and duplicate punch documents from Firestore. Data cleanup uses
regular Firestore writes and does not require a scheduled cloud function. Cleanup runs
when an administrator opens the app; if no administrator signs in for an extended
period, expired documents may remain stored until the next admin session. Cleanup is
subject to the project's normal Firestore usage quotas.

Run the calculation tests with:

```sh
node test.js
```

## Publish with GitHub Pages

The workflow in `.github/workflows/pages.yml` runs the calculation tests and publishes
the browser app, both company logo assets, and its required scripts. It does not publish the Python
sync script, tests, or repository documentation. It deploys on pushes to `main`; pull
requests run the tests without deploying.

The same workflow also bundles the local Python device service and builds a Windows x64
installer on a Windows GitHub Actions runner. Download it from the
**attendance-windows-installer** artifact on a successful workflow run. The installer is
currently unsigned, so Windows may show a SmartScreen warning. GitHub can build the app,
but the installed desktop app—not the hosted runner—connects to fingerprint devices on
your local network.

In the repository's **Settings → Pages**, select **GitHub Actions** as the build and
deployment source. After that, pushes to `main` (or a manual run from the Actions tab)
publish the site. Configure any custom domain in the same Pages settings.

## Device sync and credentials

The device sync requires the separately installed `pyzk` and `firebase-admin` Python
packages, configured device details, and a local Firebase service-account file. Keep
service-account credentials and employee data out of the repository; they are not needed
by the Pages workflow.
