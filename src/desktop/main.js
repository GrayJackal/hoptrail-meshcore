import { BrowserWindow, Menu, Tray, app, nativeImage, safeStorage, shell } from 'electron';
import { fileURLToPath } from 'node:url';
import { DashboardServer } from '../backend/DashboardServer.js';
import { MeshSession } from '../backend/MeshSession.js';
import { NotificationPopup } from './NotificationPopup.js';

const APPLICATION_NAME = 'HopTrail MeshCore';
const APPLICATION_USER_MODEL_ID = 'app.hoptrail.meshcore';
const FRONTEND_DIRECTORY = fileURLToPath(new URL('../../dist/frontend', import.meta.url));
const TRAY_ICON_FILE = fileURLToPath(new URL('../../assets/tray-icon.png', import.meta.url));
const WINDOW_ICON_FILE = fileURLToPath(new URL('../../assets/app-icon.png', import.meta.url));
const NOTIFICATION_COLLECT_MS = 1500;
const MAXIMUM_SEPARATE_NOTIFICATIONS = 3;
const NOTIFICATION_TEXT_MAXIMUM_LENGTH = 180;
const CHANNEL_CONVERSATION_KEY_PREFIX = 'channel:';

// On Linux without a keyring, Electron protects text with a fixed password. That is not a protection, so it counts as not available.
const operatingSystemTextProtector = {
  isProtectionAvailable: () => safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
  protectText: (text) => safeStorage.encryptString(text).toString('base64'),
  revealProtectedText: (protectedText) => safeStorage.decryptString(Buffer.from(protectedText, 'base64')),
};

const readCommandLineOption = (optionName) => process.argv.find((argument) => argument.startsWith(`--${optionName}=`))?.slice(optionName.length + 3);

let mainWindow = null;
let tray = null;
let meshSession = null;
let dashboardServer = null;
let dashboardUrl = null;
let notificationPopup = null;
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
      click: () => showNotificationsInPopup([{ title: APPLICATION_NAME, contextLabel: 'Test', body: 'Notifications work. A direct message looks like this.', conversationKey: null }]),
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

function shouldNotify() {
  return !(mainWindow?.isVisible() && mainWindow.isFocused());
}

function showNotificationsInPopup(notifications) {
  notificationPopup.showNotifications({ notifications, shouldPlaySound: meshSession.settings.values.playNotificationSound !== false });
}

function findChannelNameForConversation(conversationKey) {
  if (!conversationKey.startsWith(CHANNEL_CONVERSATION_KEY_PREFIX)) return null;
  const channelIndex = Number(conversationKey.slice(CHANNEL_CONVERSATION_KEY_PREFIX.length));
  return meshSession.channels.find((channel) => channel.channelIndex === channelIndex)?.name || null;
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
      showNotificationsInPopup([{ title: APPLICATION_NAME, contextLabel: 'New messages', body: `${notifications.length} new messages for you`, conversationKey: notifications.at(-1).conversationKey }]);
      return;
    }
    showNotificationsInPopup(notifications.map((notification) => ({ ...notification, body: notification.body.length > NOTIFICATION_TEXT_MAXIMUM_LENGTH ? `${notification.body.slice(0, NOTIFICATION_TEXT_MAXIMUM_LENGTH)}…` : notification.body })));
  }, NOTIFICATION_COLLECT_MS);
}

function listenForMessagesThatNeedNotification() {
  meshSession.on('direct-message-received', (message) => {
    if (meshSession.settings.values.notifyOnDirectMessage && shouldNotify()) queueNotification({ title: message.senderName, contextLabel: 'Direct message', body: message.text, conversationKey: message.conversationKey });
  });
  meshSession.on('mention-received', (message) => {
    if (meshSession.settings.values.notifyOnMention && shouldNotify()) queueNotification({ title: message.senderName, contextLabel: `Mention in ${findChannelNameForConversation(message.conversationKey) ?? 'a channel'}`, body: message.text, conversationKey: message.conversationKey });
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setAppUserModelId(APPLICATION_USER_MODEL_ID);
  app.on('second-instance', showMainWindow);
  app.on('before-quit', () => { isQuitting = true; });
  // The app stays in the tray when the window is closed.
  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    meshSession = new MeshSession({ dataDirectoryPath: readCommandLineOption('data-directory') ?? app.getPath('userData'), hasDesktopShell: true, passwordTextProtector: operatingSystemTextProtector });
    meshSession.start();
    // A first start can name the USB port on the command line. The settings dialog does the same later.
    const serialPortPath = readCommandLineOption('serial-port');
    if (serialPortPath && !meshSession.settings.values.connection) await meshSession.saveSettingChanges({ connection: { kind: 'serial', serialPortPath } });
    dashboardServer = new DashboardServer({ meshSession, frontendDirectoryPath: FRONTEND_DIRECTORY });
    dashboardUrl = (await dashboardServer.start()).url;
    console.log(`${APPLICATION_NAME} page: ${dashboardUrl}`);
    notificationPopup = new NotificationPopup({ openConversationInMainWindow: showConversationInWindow });
    listenForMessagesThatNeedNotification();
    registerOrRemoveStartWithSystem();
    meshSession.on('update', (update) => {
      if (update.type === 'settings-changed') registerOrRemoveStartWithSystem();
    });
    createTrayIcon();
    if (!process.argv.includes('--hidden')) createMainWindow();
  });
  app.on('quit', () => {
    notificationPopup?.closePopupWindow();
    dashboardServer?.stop();
    meshSession?.stop();
  });
}
