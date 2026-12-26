# Attendance

An attendance web app for combining employee fingerprint punches from two sites with
employee-entered situations and overtime. It uses Firebase Authentication and Cloud
Firestore for accounts and data, and exports attendance reports to Excel.

## What the current project does

- **Employees** can sign in, record a situation or overtime period, and review their
  calculated attendance. Their delay, missed-day, excused-time, and overtime summary
  tiles open the matching time details for the selected period.
- **Managers** can review their team and submit approve/reject decisions for an opened
  attendance cycle. Managers with employee records also get the employee views.
- **Administrators** can view employee reports, including clickable time-summary details,
  import fingerprint punches from an Excel file, add holidays, start/reopen manager
  evaluations, and export reports.
- **Attendance calculations** combine punches, deduplicate punches within 60 minutes,
  calculate missed time from 09:00–17:00, treat Friday and Saturday as days off, and use
  cycles from the 25th through the 24th.
- **Device synchronization** is a separate Python script (`sync.py`) that reads device
  punches and uploads them to Firestore. It is not part of the published website.
- **Windows desktop app** wraps the attendance web interface in Electron. GitHub Actions
  builds a Windows installer; the Android app is not included in this build.

The browser app is made up of `index.html`, `app.js`, `calc.js`, and the company logos
in `assets/`. The login screen alternates between GATEWORX and GateLock; after sign-in,
the app selects a logo from the user's profile name or admin role. Firebase project
configuration is in `app.js`; the web app relies on Firebase Authentication and Firestore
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

Employees may create their own situation and overtime entries and delete their own entries.
Administrators can delete any entry. Managers can view their team's entries but cannot
delete entries created by other users. The app's Delete button will only work after rules
allowing an employee to delete their own entry have been published.

## Run locally

From this directory, run:

```sh
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

To run the Windows desktop shell during development, install Node.js 22 or later and run:

```sh
npm ci
npm start
```

Run the calculation tests with:

```sh
node test.js
```

## Publish with GitHub Pages

The workflow in `.github/workflows/pages.yml` runs the calculation tests and publishes
the browser app, both company logo assets, and its required scripts. It does not publish the Python
sync script, tests, or repository documentation. It deploys on pushes to `main`; pull
requests run the tests without deploying.

The same workflow also builds a Windows x64 installer on a Windows GitHub Actions runner.
Download it from the **attendance-windows-installer** artifact on a successful workflow
run. The installer is currently unsigned, so Windows may show a SmartScreen warning.
GitHub can build the installer, but it cannot connect from its hosted runner to fingerprint
devices on your local network. The existing `sync.py` remains a separate local sync tool;
the desktop shell does not yet provide device setup or sync controls.

In the repository's **Settings → Pages**, select **GitHub Actions** as the build and
deployment source. After that, pushes to `main` (or a manual run from the Actions tab)
publish the site. Configure any custom domain in the same Pages settings.

## Device sync and credentials

The device sync requires the separately installed `pyzk` and `firebase-admin` Python
packages, configured device details, and a local Firebase service-account file. Keep
service-account credentials and employee data out of the repository; they are not needed
by the Pages workflow.
