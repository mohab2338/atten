# Attendance

An attendance web app for combining employee fingerprint punches from two sites with
employee-entered situations and overtime. It uses Firebase Authentication and Cloud
Firestore for accounts and data, and exports attendance reports to Excel.

## What the current project does

- **Employees** can sign in, record a situation or overtime period, and review their
  calculated attendance.
- **Managers** can review their team and submit approve/reject decisions for an opened
  attendance cycle. Managers with employee records also get the employee views.
- **Administrators** can view employee reports, import fingerprint punches from an Excel
  file, add holidays, start/reopen manager evaluations, and export reports.
- **Attendance calculations** combine punches, deduplicate punches within 60 minutes,
  calculate missed time from 09:00–17:00, treat Friday and Saturday as days off, and use
  cycles from the 25th through the 24th.
- **Device synchronization** is a separate Python script (`sync.py`) that reads device
  punches and uploads them to Firestore. It is not part of the published website.

The browser app is made up of `index.html`, `app.js`, and `calc.js`. Firebase project
configuration is in `app.js`; the web app relies on Firebase Authentication and Firestore
security rules being configured in the Firebase project. The Excel library and Firebase
browser SDK are loaded from their respective CDNs.

## Run locally

From this directory, run:

```sh
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

Run the calculation tests with:

```sh
node test.js
```

## Publish with GitHub Pages

The workflow in `.github/workflows/pages.yml` runs the calculation tests and publishes
only `index.html`, `app.js`, and `calc.js`. It does not publish the Python sync script,
tests, or repository documentation. It deploys on pushes to `main`; pull requests run the
tests without deploying.

In the repository's **Settings → Pages**, select **GitHub Actions** as the build and
deployment source. After that, pushes to `main` (or a manual run from the Actions tab)
publish the site. Configure any custom domain in the same Pages settings.

## Device sync and credentials

The device sync requires the separately installed `pyzk` and `firebase-admin` Python
packages, configured device details, and a local Firebase service-account file. Keep
service-account credentials and employee data out of the repository; they are not needed
by the Pages workflow.
