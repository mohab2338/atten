const { app, BrowserWindow, dialog, ipcMain, safeStorage } = require('electron');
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
    return JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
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
  const window = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 360,
    minHeight: 600,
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
