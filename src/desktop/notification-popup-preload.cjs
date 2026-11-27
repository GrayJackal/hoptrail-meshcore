const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('notificationPopup', {
  listenForNotificationsToShow: (showNotifications) => ipcRenderer.on('notification-popup-show', (event, batch) => showNotifications(batch)),
  reportContentHeight: (heightPx) => ipcRenderer.send('notification-popup-content-height', heightPx),
  openConversation: (conversationKey) => ipcRenderer.send('notification-popup-open-conversation', conversationKey),
});
