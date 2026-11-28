import { ChatPanel } from './ChatPanel.js';
import { DashboardApp } from './DashboardApp.js';
import { MeshMapPanel } from './MeshMapPanel.js';
import { OwnContactDialog } from './OwnContactDialog.js';
import { RadioChooserPage } from './RadioChooserPage.js';
import { RadioSetupDialog } from './RadioSetupDialog.js';
import { RepeaterMonitorDialog } from './RepeaterMonitorDialog.js';
import { SettingsDialog } from './SettingsDialog.js';
import { StatusHeader } from './StatusHeader.js';

customElements.define('meshcore-status-header', StatusHeader);
customElements.define('meshcore-map-panel', MeshMapPanel);
customElements.define('meshcore-chat-panel', ChatPanel);
customElements.define('meshcore-settings-dialog', SettingsDialog);
customElements.define('meshcore-radio-setup-dialog', RadioSetupDialog);
customElements.define('meshcore-repeater-monitor-dialog', RepeaterMonitorDialog);
customElements.define('meshcore-own-contact-dialog', OwnContactDialog);
customElements.define('meshcore-radio-chooser-page', RadioChooserPage);
customElements.define('meshcore-dashboard-app', DashboardApp);
