import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const DEFAULT_SETTINGS = {
  connection: null,
  ownRepeaterPublicKeyPrefix: '',
  checkOnwardRelayOfSentMessages: true,
  companionMapPosition: null,
  notifyOnDirectMessage: true,
  notifyOnMention: true,
  playNotificationSound: true,
  regionalProfile: 'meshcore-default',
  downloadPublicNodeMap: true,
  alwaysOpenChosenRadio: true,
  startWithSystem: true,
  keepRunningInBackground: true,
};

const SETTING_NAMES = Object.keys(DEFAULT_SETTINGS);

export class DashboardSettings {
  constructor(settingsFilePath) {
    this.settingsFilePath = settingsFilePath;
    this.values = { ...DEFAULT_SETTINGS };
  }

  loadFromFile() {
    if (!existsSync(this.settingsFilePath)) return;
    try {
      const storedValues = JSON.parse(readFileSync(this.settingsFilePath, 'utf8'));
      for (const settingName of SETTING_NAMES) if (storedValues[settingName] !== undefined) this.values[settingName] = storedValues[settingName];
    } catch {
      // A damaged settings file is ignored. The defaults apply until the user saves the settings again.
    }
  }

  applyChangesAndSave(changes) {
    for (const settingName of SETTING_NAMES) if (changes[settingName] !== undefined) this.values[settingName] = changes[settingName];
    mkdirSync(dirname(this.settingsFilePath), { recursive: true });
    const temporaryFilePath = `${this.settingsFilePath}.tmp`;
    writeFileSync(temporaryFilePath, JSON.stringify(this.values, null, 2));
    renameSync(temporaryFilePath, this.settingsFilePath);
  }
}
