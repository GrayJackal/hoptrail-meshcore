import { BrowserWindow, Menu, Notification, Tray, app, nativeImage, shell } from 'electron';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DashboardServer } from '../backend/DashboardServer.js';
import { MeshSession } from '../backend/MeshSession.js';

const APPLICATION_NAME = 'MeshCore Desktop';
const APPLICATION_USER_MODEL_ID = 'app.meshcore.desktop';
const FRONTEND_DIRECTORY = fileURLToPath(new URL('../../dist/frontend', import.meta.url));
const TRAY_ICON_FILE = fileURLToPath(new URL('../../assets/tray-icon.png', import.meta.url));
const WINDOW_ICON_FILE = fileURLToPath(new URL('../../assets/app-icon.png', import.meta.url));
const NOTIFICATION_COLLECT_MS = 1500;
const MAXIMUM_SEPARATE_NOTIFICATIONS = 3;
const NOTIFICATION_TEXT_MAXIMUM_LENGTH = 180;

const readCommandLineOption = (optionName) => process.argv.find((argument) => argument.startsWith(`--${optionName}=`))?.slice(optionName.length + 3);

let mainWindow = null;
let tray = null;
let meshSession = null;
let dashboardServer = null;
let dashboardUrl = null;
let isQuitting = false;
let pendingNotifications = [];
let notificationTimer = null;

function showMainWindow() {
  if (!mainWindow) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 420,
    minHeight: 560,
    title: APPLICATION_NAME,
    icon: WINDOW_ICON_FILE,
    backgroundColor: '#0f1116',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  mainWindow.loadURL(dashboardUrl);
  // The page of the app stays in the window. A link to another site opens in the browser of the user.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(dashboardUrl)) event.preventDefault();
  });
  // With the background setting on, the radio link stays open when the window closes. The tray icon opens the window again.
  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    if (meshSession.settings.values.keepRunningInBackground === false) {
      isQuitting = true;
      app.quit();
      return;
    }
    event.preventDefault();
    mainWindow.hide();
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

function createTrayIcon() {
  tray = new Tray(nativeImage.createFromPath(TRAY_ICON_FILE));
  tray.setToolTip(APPLICATION_NAME);
  tray.on('click', showMainWindow);
  const buildMenu = () => Menu.buildFromTemplate([
    { label: `Open ${APPLICATION_NAME}`, click: showMainWindow },
    { type: 'separator' },
    {
      label: 'Start with the computer',
      type: 'checkbox',
      checked: meshSession.settings.values.startWithSystem !== false,
      click: (menuItem) => meshSession.saveSettingChanges({ startWithSystem: menuItem.checked }),
    },
    {
      label: 'Show a test notification',
      click: () => new Notification({ title: APPLICATION_NAME, body: 'Notifications work. A direct message looks like this.' }).show(),
    },
    { type: 'separator' },
    { label: 'Quit', click: () => { isQuitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(buildMenu());
  meshSession.on('update', (update) => {
    if (update.type === 'settings-changed') tray.setContextMenu(buildMenu());
  });
}

// The app registers itself only after the user chose a radio. A development run is never registered.
function registerOrRemoveStartWithSystem() {
  if (!app.isPackaged) return;
  const settings = meshSession.settings.values;
  const shouldStartWithSystem = Boolean(settings.connection) && settings.startWithSystem !== false;
  app.setLoginItemSettings({ openAtLogin: shouldStartWithSystem, args: ['--hidden'] });
}

// Windows shows a banner only for an app that it knows. The installer makes a Start menu shortcut that names the
// app. A run from the source has no shortcut, so this registers the name for the current user.
function registerNotificationSenderForDevelopmentRun() {
  if (app.isPackaged || process.platform !== 'win32') return;
  const registryKey = `HKCU\\Software\\Classes\\AppUserModelId\\${APPLICATION_USER_MODEL_ID}`;
  execFile('reg.exe', ['add', registryKey, '/v', 'DisplayName', '/d', APPLICATION_NAME, '/f'], () => {});
  execFile('reg.exe', ['add', registryKey, '/v', 'IconUri', '/d', WINDOW_ICON_FILE, '/f'], () => {});
}

function shouldNotify() {
  return Notification.isSupported() && !(mainWindow?.isVisible() && mainWindow.isFocused());
}

function showConversationInWindow(conversationKey) {
  showMainWindow();
  dashboardServer.broadcast({ type: 'show-conversation', conversationKey });
}

// Many messages can arrive together when the radio connects. More than three become one notification.
function queueNotification(notification) {
  pendingNotifications.push(notification);
  clearTimeout(notificationTimer);
  notificationTimer = setTimeout(() => {
    const notifications = pendingNotifications;
    pendingNotifications = [];
    if (notifications.length > MAXIMUM_SEPARATE_NOTIFICATIONS) {
      const summary = new Notification({ title: APPLICATION_NAME, body: `${notifications.length} new messages for you` });
      summary.on('click', () => showConversationInWindow(notifications.at(-1).conversationKey));
      summary.show();
      return;
    }
    for (const { title, body, conversationKey } of notifications) {
      const toast = new Notification({ title, body: body.length > NOTIFICATION_TEXT_MAXIMUM_LENGTH ? `${body.slice(0, NOTIFICATION_TEXT_MAXIMUM_LENGTH)}…` : body });
      toast.on('click', () => showConversationInWindow(conversationKey));
      toast.show();
    }
  }, NOTIFICATION_COLLECT_MS);
}

function listenForMessagesThatNeedNotification() {
  meshSession.on('direct-message-received', (message) => {
    if (meshSession.settings.values.notifyOnDirectMessage && shouldNotify()) queueNotification({ title: message.senderName, body: message.text, conversationKey: message.conversationKey });
  });
  meshSession.on('mention-received', (message) => {
    if (meshSession.settings.values.notifyOnMention && shouldNotify()) queueNotification({ title: `${message.senderName} mentioned you`, body: message.text, conversationKey: message.conversationKey });
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setAppUserModelId(APPLICATION_USER_MODEL_ID);
  registerNotificationSenderForDevelopmentRun();
  app.on('second-instance', showMainWindow);
  app.on('before-quit', () => { isQuitting = true; });
  // The app stays in the tray when the window is closed.
  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    meshSession = new MeshSession({ dataDirectoryPath: readCommandLineOption('data-directory') ?? app.getPath('userData'), hasDesktopShell: true });
    meshSession.start();
    // A first start can name the USB port on the command line. The settings dialog does the same later.
    const serialPortPath = readCommandLineOption('serial-port');
    if (serialPortPath && !meshSession.settings.values.connection) await meshSession.saveSettingChanges({ connection: { kind: 'serial', serialPortPath } });
    dashboardServer = new DashboardServer({ meshSession, frontendDirectoryPath: FRONTEND_DIRECTORY });
    dashboardUrl = (await dashboardServer.start()).url;
    console.log(`${APPLICATION_NAME} page: ${dashboardUrl}`);
    listenForMessagesThatNeedNotification();
    registerOrRemoveStartWithSystem();
    meshSession.on('update', (update) => {
      if (update.type === 'settings-changed') registerOrRemoveStartWithSystem();
    });
    createTrayIcon();
    if (!process.argv.includes('--hidden')) createMainWindow();
  });
  app.on('quit', () => {
    dashboardServer?.stop();
    meshSession?.stop();
  });
}
