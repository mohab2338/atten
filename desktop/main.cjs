const { app, BrowserWindow, dialog, ipcMain, safeStorage } = require('electron');
const nodemailer = require('nodemailer');
const { salaryDeductionBreakdown } = require('../calc.js');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png'
};

let server;
let appOrigin;

const settingsPath = () => path.join(app.getPath('userData'), 'device-settings.json');
function readSettings() {
  try {
    const settings = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
    settings.devices ||= [];
    return settings;
  } catch (error) {
    if (error.code === 'ENOENT') return { devices: [], serviceAccountPath: '' };
    throw error;
  }
}
function writeSettings(settings) {
  const target = settingsPath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(settings, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, target);
}
function publicDevices(settings) {
  return settings.devices.map(device => ({
    id: device.id,
    name: device.name,
    site: device.site,
    ip: device.ip,
    port: device.port,
    hasCommKey: Boolean(device.commKeyEncrypted)
  }));
}
const emailAddressPattern = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const validEmailAddress = value => typeof value === 'string' && value.length <= 254 && emailAddressPattern.test(value);
const mailPreferences = settings => settings.emailReports || { sender: '', employees: {}, smtpPasswordEncrypted: '' };
function publicMailPreferences(preferences) {
  return {
    sender: preferences.sender || '',
    passwordConfigured: Boolean(preferences.smtpPasswordEncrypted),
    employees: preferences.employees || {}
  };
}
function validateMailPreferences(input) {
  const sender = String(input.sender ?? '').trim();
  if (!validEmailAddress(sender)) throw new Error('Enter a valid Workspace sender email address.');
  if (!input.employees || typeof input.employees !== 'object' || Array.isArray(input.employees)
    || Object.keys(input.employees).length > 1000) throw new Error('The employee email configuration is invalid.');
  const employees = {};
  Object.entries(input.employees).forEach(([uid, config]) => {
    if (!uid || uid.length > 128 || !config || typeof config !== 'object' || Array.isArray(config)) {
      throw new Error('An employee email configuration is invalid.');
    }
    const to = String(config.to ?? '').trim();
    const cc = String(config.cc ?? '').trim();
    if ((to && !validEmailAddress(to)) || (cc && !validEmailAddress(cc))) {
      throw new Error('Enter a valid recipient and manager CC email address for each configured employee.');
    }
    employees[uid] = { to, cc };
  });
  return { sender, employees };
}
function encryptMailPassword(value) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure local storage is unavailable; the App Password was not saved.');
  const password = String(value).replace(/\s/g, '');
  if (password.length < 8 || password.length > 128) throw new Error('Enter a valid Google Workspace App Password.');
  return safeStorage.encryptString(password).toString('base64');
}
function dateString(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value)
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}
function escapedHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}
function formatMinutes(value) {
  const minutes = Math.max(0, Math.round(value));
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}
function validateEmailReport(input) {
  if (!input || typeof input !== 'object' || !/^[\w-]{1,128}$/.test(String(input.employeeUid ?? ''))) {
    throw new Error('Select a valid employee to send a report.');
  }
  if (!dateString(input.from) || !dateString(input.to) || input.from > input.to) {
    throw new Error('The attendance report date range is invalid.');
  }
  const employeeName = String(input.employeeName ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  const employeeId = String(input.employeeId ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!employeeName || employeeName.length > 120 || !employeeId || employeeId.length > 128) {
    throw new Error('The employee name or ID is invalid.');
  }
  if (!Array.isArray(input.rows) || input.rows.length > 130) throw new Error('The attendance report has an invalid number of rows.');
  const rows = input.rows.map(row => {
    if (!row || !dateString(row.date) || row.date < input.from || row.date > input.to
      || typeof row.expectedWorkday !== 'boolean' || !Array.isArray(row.punches)
      || !Array.isArray(row.situations) || !Array.isArray(row.overtimeEntries)) {
      throw new Error('The attendance report contains an invalid daily record.');
    }
    ['delayMinutes', 'missedDays', 'forgottenPunchDeduction', 'excusedMinutes',
      'overtimeMinutes', 'overtimeOffsetMinutes'].forEach(key => {
      if (!Number.isFinite(row[key]) || row[key] < 0 || row[key] > 1440) {
        throw new Error('The attendance report contains an invalid calculated value.');
      }
    });
    if (!Number.isInteger(row.missedDays) || row.missedDays > 1
      || ![0, 0.5].includes(row.forgottenPunchDeduction)) {
      throw new Error('The attendance report contains an invalid missed-day or incomplete-punch deduction.');
    }
    const validateEntries = entries => entries.map(entry => {
      if (!entry || typeof entry.from !== 'string' || typeof entry.to !== 'string'
        || entry.from.length > 20 || entry.to.length > 20 || String(entry.note ?? '').length > 1000) {
        throw new Error('The attendance report contains an invalid time entry.');
      }
      return { from: entry.from, to: entry.to, note: String(entry.note ?? '') };
    });
    const punches = row.punches.map(punch => {
      if (!punch || typeof punch.time !== 'string' || punch.time.length > 20 || String(punch.site ?? '').length > 80) {
        throw new Error('The attendance report contains an invalid punch.');
      }
      return { time: punch.time, site: String(punch.site ?? '') };
    });
    return {
      date: row.date, weekday: String(row.weekday ?? '').slice(0, 20),
      expectedWorkday: row.expectedWorkday, punches,
      delayMinutes: row.delayMinutes, missedDays: row.missedDays,
      forgottenPunch: Boolean(row.forgottenPunch),
      forgottenPunchAllowance: Boolean(row.forgottenPunchAllowance),
      forgottenPunchDeduction: row.forgottenPunchDeduction,
      excludedPenalty: Boolean(row.excludedPenalty),
      excusedMinutes: row.excusedMinutes, overtimeMinutes: row.overtimeMinutes,
      overtimeOffsetMinutes: row.overtimeOffsetMinutes,
      workFromHomeApplied: Boolean(row.workFromHomeApplied),
      situations: validateEntries(row.situations),
      overtimeEntries: validateEntries(row.overtimeEntries),
      attendanceDecision: String(row.attendanceDecision ?? '').slice(0, 20),
      overtimeDecision: String(row.overtimeDecision ?? '').slice(0, 20),
      evaluationStatus: String(row.evaluationStatus ?? '').slice(0, 20)
    };
  });
  const deductions = salaryDeductionBreakdown(rows.map(row => ({
    delay: row.delayMinutes,
    forgottenPunchDeduction: row.forgottenPunchDeduction,
    missed: row.missedDays
  })));
  const summary = {
    expectedWorkdays: rows.filter(row => row.expectedWorkday).length,
    daysWithPunchRecords: rows.filter(row => row.punches.length > 0).length,
    delayDeductionDays: deductions.delayDays,
    forgottenPunchDeductionDays: deductions.forgottenPunchDays,
    missedDays: deductions.missedDays,
    missedDayDeductionDays: deductions.missedDays,
    totalDeductionDays: deductions.totalDays
  };
  return { employeeUid: input.employeeUid, employeeName, employeeId, from: input.from, to: input.to, rows, summary };
}
function attendanceEmailHtml(report) {
  const decision = value => value === 'approve' ? 'Approved' : value === 'reject' ? 'Rejected' : 'Not reviewed';
  const cell = content => `<td style="padding:8px;border:1px solid #dce5e5;vertical-align:top">${content}</td>`;
  const details = entries => entries.length
    ? entries.map(entry => `${escapedHtml(entry.from)}–${escapedHtml(entry.to)}${entry.note ? ` — ${escapedHtml(entry.note)}` : ''}`).join('<br>')
    : '—';
  const rows = report.rows.map(row => {
    const punches = row.punches.length
      ? row.punches.map(punch => `${escapedHtml(punch.time)}${punch.site ? ` (${escapedHtml(punch.site)})` : ''}`).join(', ')
      : 'No punches';
    const punchStatus = row.excludedPenalty ? 'Penalty excluded by admin'
      : row.forgottenPunch ? row.forgottenPunchAllowance ? 'Forgotten punch · monthly allowance'
        : `Forgotten punch · ${row.forgottenPunchDeduction} day deduction`
        : row.missedDays ? `${row.missedDays} missed day(s)` : '—';
    return `<tr>${[
      escapedHtml(row.date), escapedHtml(row.weekday), punches, formatMinutes(row.delayMinutes),
      punchStatus, row.workFromHomeApplied ? 'Work-from-home allowance used · 1 day' : '—',
      details(row.situations), formatMinutes(row.excusedMinutes),
      details(row.overtimeEntries), formatMinutes(row.overtimeMinutes),
      formatMinutes(row.overtimeOffsetMinutes),
      `Attendance: ${decision(row.attendanceDecision)}<br>Overtime used in cycle: ${formatMinutes(row.overtimeMinutes)} (${decision(row.overtimeDecision)})`
    ].map(cell).join('')}</tr>`;
  }).join('');
  return `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#253746">
    <h2>Attendance report — ${escapedHtml(report.employeeName)}</h2>
    <p>Employee ID: <strong>${escapedHtml(report.employeeId)}</strong><br>Period: ${escapedHtml(report.from)} – ${escapedHtml(report.to)}</p>
    <p>Expected workdays: <strong>${report.summary.expectedWorkdays}</strong> · Days with punch records: <strong>${report.summary.daysWithPunchRecords}</strong><br>
      Delay deduction: ${report.summary.delayDeductionDays.toFixed(2)} days · Forgotten-punch deduction: ${report.summary.forgottenPunchDeductionDays.toFixed(2)} days · Missed-day deduction: ${report.summary.missedDayDeductionDays.toFixed(2)} days · <strong>Total deduction: ${report.summary.totalDeductionDays.toFixed(2)} days</strong></p>
    <table style="border-collapse:collapse;width:100%;font-size:13px">
      <thead><tr style="background:#edf5f4">${['Date', 'Weekday', 'Device punches', 'Net delay', 'Missed / incomplete', 'Work-from-home allowance', 'Excuse / permission', 'Excused', 'Overtime entries', 'Overtime used in cycle', 'Cycle overtime offset applied to this day', 'Manager decisions']
    .map(title => `<th style="padding:9px;border:1px solid #dce5e5;text-align:left">${title}</th>`).join('')}</tr></thead>
      <tbody>${rows || '<tr><td colspan="12" style="padding:12px">No attendance records were available for this period.</td></tr>'}</tbody>
    </table>
  </body></html>`;
}
function attendanceEmailText(report) {
  const decision = value => value === 'approve' ? 'Approved' : value === 'reject' ? 'Rejected' : 'Not reviewed';
  const entryText = entries => entries.length
    ? entries.map(entry => `${entry.from}-${entry.to}${entry.note ? ` — ${entry.note}` : ''}`).join('; ')
    : '—';
  const rows = report.rows.map(row => [
    `${row.date} (${row.weekday})`,
    `Punches: ${row.punches.length ? row.punches.map(punch => `${punch.time}${punch.site ? ` (${punch.site})` : ''}`).join(', ') : 'none'}`,
    `Delay: ${formatMinutes(row.delayMinutes)}`,
    `Missed days: ${row.missedDays}`,
    `Forgotten punch: ${row.forgottenPunch ? row.forgottenPunchAllowance ? 'monthly allowance used' : `${row.forgottenPunchDeduction} day deduction` : 'no'}`,
    `Penalty excluded: ${row.excludedPenalty ? 'yes' : 'no'}`,
    `Work-from-home allowance used: ${row.workFromHomeApplied ? 'yes' : 'no'}`,
    `Excuses/permissions: ${entryText(row.situations)}`,
    `Excused: ${formatMinutes(row.excusedMinutes)}`,
    `Overtime entries: ${entryText(row.overtimeEntries)}`,
    `Overtime used in cycle: ${formatMinutes(row.overtimeMinutes)}`,
    `Cycle overtime offset applied to this day: ${formatMinutes(row.overtimeOffsetMinutes)}`,
    `Manager decisions: attendance ${decision(row.attendanceDecision)}, overtime ${decision(row.overtimeDecision)}`
  ].join('\n')).join('\n\n');
  return `Attendance report for ${report.employeeName} (ID ${report.employeeId})\nPeriod: ${report.from} through ${report.to}\nExpected workdays: ${report.summary.expectedWorkdays}; days with punch records: ${report.summary.daysWithPunchRecords}\nDelay deduction: ${report.summary.delayDeductionDays.toFixed(2)} day(s); forgotten-punch deduction: ${report.summary.forgottenPunchDeductionDays.toFixed(2)} day(s); missed-day deduction: ${report.summary.missedDayDeductionDays.toFixed(2)} day(s); total deduction: ${report.summary.totalDeductionDays.toFixed(2)} day(s)\n\n${rows || 'No attendance records were available for this period.'}`;
}
function encryptCommKey(value) {
  if (!value || value === '0') return '';
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure local storage is unavailable; the device communication key was not saved.');
  return safeStorage.encryptString(value).toString('base64');
}
function decryptCommKey(device) {
  if (!device.commKeyEncrypted) return '0';
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure local storage is unavailable; the saved device key cannot be read.');
  return safeStorage.decryptString(Buffer.from(device.commKeyEncrypted, 'base64'));
}
function validateDevice(input) {
  const name = String(input.name ?? '').trim();
  const site = String(input.site ?? '').trim();
  const ip = String(input.ip ?? '').trim();
  const port = Number(input.port);
  const commKey = input.commKey === undefined ? undefined : String(input.commKey).trim();
  if (!name || name.length > 80) throw new Error('Enter a device name (up to 80 characters).');
  if (!/^[\w-]{1,30}$/.test(site)) throw new Error('Site must use letters, numbers, underscores, or hyphens.');
  if (net.isIP(ip) !== 4) throw new Error('Enter a valid IPv4 address for the fingerprint device.');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Enter a valid device port from 1 to 65535.');
  if (commKey !== undefined && !/^\d{1,10}$/.test(commKey)) throw new Error('The communication key must contain digits only.');
  return { name, site, ip, port, commKey };
}
function ensureTrustedRenderer(event) {
  if (!event.senderFrame || new URL(event.senderFrame.url).origin !== appOrigin) {
    throw new Error('This desktop action is not permitted from this page.');
  }
}
function serviceAccount(settings) {
  if (!settings.serviceAccountPath) throw new Error('Select the Firebase service-account JSON file in Device Sync settings first.');
  if (!fs.existsSync(settings.serviceAccountPath)) throw new Error('The saved Firebase service-account file is unavailable. Select it again in Device Sync settings.');
  return settings.serviceAccountPath;
}
function runBridge(input) {
  const binary = app.isPackaged ? path.join(process.resourcesPath, 'device-bridge.exe') : '';
  const venvPython = process.platform === 'win32'
    ? path.join(__dirname, '..', '.venv', 'Scripts', 'python.exe')
    : path.join(__dirname, '..', '.venv', 'bin', 'python');
  const python = process.env.ATTENDANCE_PYTHON || (fs.existsSync(venvPython) ? venvPython : '');
  const command = app.isPackaged ? binary : python || (process.platform === 'win32' ? 'py' : 'python3');
  const script = path.join(__dirname, 'device_bridge.py');
  const args = app.isPackaged ? [] : command === 'py' ? ['-3', script] : [script];
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve(result);
    };
    const timeout = setTimeout(() => {
      child.kill();
      finish(new Error('The device operation timed out. Check that the device is reachable and try again.'));
    }, 120000);
    child.stdout.setEncoding('utf8').on('data', chunk => {
      stdout += chunk;
      if (stdout.length > 15_000_000) child.kill();
    });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk.slice(0, 4000); });
    child.once('error', error => finish(new Error(`Unable to start the device service: ${error.message}`)));
    child.once('close', code => {
      let response;
      try {
        response = JSON.parse(stdout);
      } catch {
        finish(new Error(stderr.trim() || `Device service exited unexpectedly (code ${code}).`));
        return;
      }
      if (code !== 0 || !response.ok) finish(new Error(response.error || stderr.trim() || 'The device operation failed.'));
      else finish(null, response);
    });
    child.stdin.end(JSON.stringify(input));
  });
}
async function adminBridgeRequest(event, payload, settings) {
  ensureTrustedRenderer(event);
  if (typeof payload.adminToken !== 'string' || !payload.adminToken) throw new Error('Sign in as an administrator to manage fingerprint devices.');
  return runBridge({
    ...payload,
    serviceAccountPath: serviceAccount(settings)
  });
}

function registerDesktopHandlers() {
  ipcMain.handle('email:get-settings', async (event, payload) => {
    const settings = readSettings();
    await adminBridgeRequest(event, { op: 'verify-admin', adminToken: payload?.adminToken }, settings);
    return publicMailPreferences(mailPreferences(settings));
  });
  ipcMain.handle('email:save-settings', async (event, payload) => {
    const settings = readSettings();
    await adminBridgeRequest(event, { op: 'verify-admin', adminToken: payload?.adminToken }, settings);
    const clean = validateMailPreferences(payload);
    const previous = mailPreferences(settings);
    const appPassword = String(payload.appPassword ?? '').trim();
    settings.emailReports = {
      ...clean,
      smtpPasswordEncrypted: appPassword ? encryptMailPassword(appPassword) : previous.smtpPasswordEncrypted || ''
    };
    writeSettings(settings);
    return publicMailPreferences(settings.emailReports);
  });
  ipcMain.handle('email:clear-password', async (event, payload) => {
    const settings = readSettings();
    await adminBridgeRequest(event, { op: 'verify-admin', adminToken: payload?.adminToken }, settings);
    const preferences = mailPreferences(settings);
    preferences.smtpPasswordEncrypted = '';
    settings.emailReports = preferences;
    writeSettings(settings);
    return publicMailPreferences(preferences);
  });
  ipcMain.handle('email:send-report', async (event, payload) => {
    const settings = readSettings();
    await adminBridgeRequest(event, { op: 'verify-admin', adminToken: payload?.adminToken }, settings);
    const report = validateEmailReport(payload);
    const preferences = mailPreferences(settings);
    const employee = preferences.employees?.[report.employeeUid];
    if (!validEmailAddress(preferences.sender)) throw new Error('Save a valid Workspace sender address before sending.');
    if (!employee || !validEmailAddress(employee.to) || !validEmailAddress(employee.cc)) {
      throw new Error('Set a valid employee recipient and manager CC address before sending this report.');
    }
    if (!preferences.smtpPasswordEncrypted) throw new Error('Save a Google Workspace App Password before sending reports.');
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure local storage is unavailable; the saved App Password cannot be read.');
    const password = safeStorage.decryptString(Buffer.from(preferences.smtpPasswordEncrypted, 'base64'));
    const transporter = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 587,
      secure: false,
      requireTLS: true,
      auth: { user: preferences.sender, pass: password },
      tls: { minVersion: 'TLSv1.2' },
      connectionTimeout: 15000,
      greetingTimeout: 10000,
      socketTimeout: 30000
    });
    try {
      const result = await transporter.sendMail({
        from: preferences.sender,
        to: employee.to,
        cc: employee.cc,
        subject: `Attendance report for ${report.employeeName} (${report.from} – ${report.to})`,
        text: attendanceEmailText(report),
        html: attendanceEmailHtml(report)
      });
      const accepted = new Set((result.accepted || []).map(address => String(address).toLowerCase()));
      const missing = [employee.to, employee.cc].filter(address => !accepted.has(address.toLowerCase()));
      if (missing.length) throw new Error(`The mail server did not accept delivery to: ${missing.join(', ')}.`);
      return { recipient: employee.to };
    } finally {
      transporter.close();
    }
  });
  ipcMain.handle('devices:get-settings', event => {
    ensureTrustedRenderer(event);
    const settings = readSettings();
    return {
      devices: publicDevices(settings),
      credentialConfigured: Boolean(settings.serviceAccountPath && fs.existsSync(settings.serviceAccountPath)),
      credentialFileName: settings.serviceAccountPath ? path.basename(settings.serviceAccountPath) : ''
    };
  });
  ipcMain.handle('devices:select-service-account', async event => {
    ensureTrustedRenderer(event);
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Firebase service-account JSON', extensions: ['json'] }]
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const credentialPath = result.filePaths[0];
    let credential;
    try {
      credential = JSON.parse(fs.readFileSync(credentialPath, 'utf8'));
    } catch {
      throw new Error('The selected file is not valid JSON.');
    }
    if (!credential.project_id || !credential.client_email || !credential.private_key) {
      throw new Error('The selected JSON does not look like a Firebase service-account key.');
    }
    const settings = readSettings();
    settings.serviceAccountPath = credentialPath;
    writeSettings(settings);
    return { credentialConfigured: true, credentialFileName: path.basename(credentialPath) };
  });
  ipcMain.handle('devices:save-device', async (event, payload) => {
    const settings = readSettings();
    await adminBridgeRequest(event, { op: 'verify-admin', adminToken: payload.adminToken }, settings);
    const { name, site, ip, port, commKey } = validateDevice(payload);
    const index = settings.devices.findIndex(device => device.id === payload.id);
    const previous = index >= 0 ? settings.devices[index] : null;
    if (settings.devices.some(device => device.site === site && device.id !== previous?.id)) {
      throw new Error('Each device must have a unique site code so punch records remain uniquely identified.');
    }
    const device = {
      id: previous?.id || crypto.randomUUID(),
      name, site, ip, port,
      commKeyEncrypted: commKey === undefined ? previous?.commKeyEncrypted || '' : encryptCommKey(commKey)
    };
    if (index >= 0) settings.devices[index] = device;
    else settings.devices.push(device);
    writeSettings(settings);
    return publicDevices(settings);
  });
  ipcMain.handle('devices:delete-device', async (event, payload) => {
    const settings = readSettings();
    await adminBridgeRequest(event, { op: 'verify-admin', adminToken: payload.adminToken }, settings);
    settings.devices = settings.devices.filter(device => device.id !== payload.id);
    writeSettings(settings);
    return publicDevices(settings);
  });
  ipcMain.handle('devices:run-operation', async (event, payload) => {
    const settings = readSettings();
    const device = settings.devices.find(item => item.id === payload.deviceId);
    if (!device) throw new Error('Select a saved device first.');
    const allowedOps = new Set(['test-device', 'scan-users', 'fetch-records', 'create-employee']);
    if (!allowedOps.has(payload.op)) throw new Error('Unsupported device operation.');
    const input = {
      ...payload,
      ip: device.ip,
      port: device.port,
      commKey: decryptCommKey(device)
    };
    return adminBridgeRequest(event, input, settings);
  });
}

function startLocalServer() {
  const root = app.getAppPath();
  server = http.createServer((request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
    } catch {
      response.writeHead(400).end();
      return;
    }
    if (pathname === '/') pathname = '/index.html';

    const filePath = path.resolve(root, `.${pathname}`);
    if (!filePath.startsWith(`${root}${path.sep}`)) {
      response.writeHead(403).end();
      return;
    }

    fs.readFile(filePath, (error, content) => {
      if (error) {
        response.writeHead(error.code === 'ENOENT' ? 404 : 500).end();
        return;
      }
      response.writeHead(200, {
        'Content-Type': contentTypes[path.extname(filePath)] || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; script-src 'self' https://cdn.sheetjs.com https://www.gstatic.com https://apis.google.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' https://*.googleapis.com https://*.firebaseio.com wss://*.firebaseio.com; frame-src https://attendance-2a8f8.firebaseapp.com https://accounts.google.com; object-src 'none'; base-uri 'self'; form-action 'self'"
      });
      response.end(request.method === 'HEAD' ? undefined : content);
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve(`http://127.0.0.1:${server.address().port}/`);
    });
  });
}

async function createWindow() {
  const appUrl = await startLocalServer();
  appOrigin = new URL(appUrl).origin;
  registerDesktopHandlers();
  const appIcon = process.platform === 'win32' ? 'gateworx-app.ico' : 'gateworx-app.png';
  const window = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 360,
    minHeight: 600,
    icon: path.join(__dirname, '..', 'assets', appIcon),
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  });

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== new URL(appUrl).origin) event.preventDefault();
  });
  await window.loadURL(appUrl);
}

app.whenReady().then(createWindow).catch(error => {
  console.error('Unable to start Attendance desktop app:', error);
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  server?.close();
});
