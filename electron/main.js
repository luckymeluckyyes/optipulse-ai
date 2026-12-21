const { app, BrowserWindow, shell } = require('electron');
const path = require('path');
const http = require('http');
const { startServer } = require('../server/index');

let mainWindow = null;
let serverInstance = null;

function isPortListening(port) {
  return new Promise((resolve) => {
    const req = http.get(`http://localhost:${port}/api/symbols`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function ensureBackend() {
  const port = Number(process.env.PORT || 4000);
  const alreadyRunning = await isPortListening(port);
  if (alreadyRunning) {
    return `http://localhost:${port}`;
  }
  try {
    const started = await startServer(port);
    serverInstance = started.server;
    return `http://localhost:${started.port}`;
  } catch {
    // Fallback to random free port if 4000 is occupied by another app
    const started = await startServer(0);
    serverInstance = started.server;
    return `http://localhost:${started.server.address().port}`;
  }
}

async function createWindow() {
  const appUrl = await ensureBackend();

  mainWindow = new BrowserWindow({
    width: 1460,
    height: 920,
    minWidth: 1024,
    minHeight: 700,
    title: 'OptiPulse AI — Live Put/Call Signals & Paper Trading',
    backgroundColor: '#0a0e17',
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  // Open external news links in the system browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  await mainWindow.loadURL(appUrl);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (serverInstance) {
    serverInstance.close();
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});
