import { BrowserWindow, ipcMain, screen } from 'electron';
import { fileURLToPath } from 'node:url';

const POPUP_PAGE_FILE = fileURLToPath(new URL('./notification-popup.html', import.meta.url));
const POPUP_PRELOAD_FILE = fileURLToPath(new URL('./notification-popup-preload.cjs', import.meta.url));
const POPUP_WIDTH_PX = 392;
const DISTANCE_FROM_SCREEN_EDGE_PX = 6;

// The notifications of the app: cards in a small window at the bottom right of the screen. The window is part
// of the app, so it has the look of the app and it shows also when the system holds back its own notifications.
export class NotificationPopup {
  constructor({ openConversationInMainWindow }) {
    this.openConversationInMainWindow = openConversationInMainWindow;
    this.popupWindow = null;
    this.popupPageIsLoaded = false;
    this.batchesWaitingForPage = [];
    ipcMain.on('notification-popup-content-height', (event, contentHeightPx) => {
      if (event.sender === this.popupWindow?.webContents) this.showWindowAtBottomRightWithHeight(contentHeightPx);
    });
    ipcMain.on('notification-popup-open-conversation', (event, conversationKey) => {
      if (event.sender === this.popupWindow?.webContents) this.openConversationInMainWindow(String(conversationKey));
    });
  }

  showNotifications({ notifications, shouldPlaySound }) {
    const batch = { notifications, shouldPlaySound };
    if (!this.popupWindow) this.createHiddenPopupWindow();
    if (this.popupPageIsLoaded) this.popupWindow.webContents.send('notification-popup-show', batch);
    else this.batchesWaitingForPage.push(batch);
  }

  createHiddenPopupWindow() {
    this.popupWindow = new BrowserWindow({
      width: POPUP_WIDTH_PX,
      height: 10,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      skipTaskbar: true,
      // The popup must not take the keyboard from the program that the user works in.
      focusable: false,
      hasShadow: false,
      webPreferences: { preload: POPUP_PRELOAD_FILE, contextIsolation: true, nodeIntegration: false, sandbox: true, autoplayPolicy: 'no-user-gesture-required' },
    });
    this.popupWindow.setAlwaysOnTop(true, 'screen-saver');
    this.popupWindow.webContents.once('did-finish-load', () => {
      this.popupPageIsLoaded = true;
      for (const batch of this.batchesWaitingForPage.splice(0)) this.popupWindow.webContents.send('notification-popup-show', batch);
    });
    this.popupWindow.on('closed', () => {
      this.popupWindow = null;
      this.popupPageIsLoaded = false;
    });
    this.popupWindow.loadFile(POPUP_PAGE_FILE);
  }

  showWindowAtBottomRightWithHeight(contentHeightPx) {
    const heightPx = Math.round(Number(contentHeightPx));
    if (!this.popupWindow || !Number.isFinite(heightPx)) return;
    if (heightPx <= 0) {
      this.popupWindow.hide();
      return;
    }
    const workArea = screen.getPrimaryDisplay().workArea;
    const shownHeightPx = Math.min(heightPx, workArea.height);
    this.popupWindow.setBounds({
      x: workArea.x + workArea.width - POPUP_WIDTH_PX - DISTANCE_FROM_SCREEN_EDGE_PX,
      y: workArea.y + workArea.height - shownHeightPx - DISTANCE_FROM_SCREEN_EDGE_PX,
      width: POPUP_WIDTH_PX,
      height: shownHeightPx,
    });
    if (!this.popupWindow.isVisible()) this.popupWindow.showInactive();
  }

  closePopupWindow() {
    this.popupWindow?.destroy();
  }
}
