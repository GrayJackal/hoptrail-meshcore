import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// The passwords of the repeaters that the user logged in to. Each password stays in the memory of this process.
// A password that the user wants to keep goes to a file, in the protected form that the operating system gives.
// Without a text protector, no password goes to a file.
export class RepeaterPasswordStore {
  constructor({ passwordFilePath, textProtector = null }) {
    this.passwordFilePath = passwordFilePath;
    this.textProtector = textProtector;
    this.passwordByRepeaterPublicKey = new Map();
    this.protectedPasswordByRepeaterPublicKey = new Map();
  }

  canKeepPasswordAfterRestart() {
    return Boolean(this.textProtector?.isProtectionAvailable());
  }

  loadKeptPasswordsFromFile() {
    if (!this.canKeepPasswordAfterRestart() || !existsSync(this.passwordFilePath)) return;
    try {
      const storedPasswords = JSON.parse(readFileSync(this.passwordFilePath, 'utf8'));
      for (const [repeaterPublicKey, protectedPassword] of Object.entries(storedPasswords)) {
        this.protectedPasswordByRepeaterPublicKey.set(repeaterPublicKey, protectedPassword);
        this.passwordByRepeaterPublicKey.set(repeaterPublicKey, this.textProtector.revealProtectedText(protectedPassword));
      }
    } catch {
      // A file that the operating system cannot open again is ignored. The user then logs in again.
      this.protectedPasswordByRepeaterPublicKey.clear();
      this.passwordByRepeaterPublicKey.clear();
    }
  }

  hasPasswordForRepeater(repeaterPublicKey) {
    return this.passwordByRepeaterPublicKey.has(repeaterPublicKey);
  }

  // An empty password is a valid password, so "no password" is null.
  findPasswordForRepeater(repeaterPublicKey) {
    return this.passwordByRepeaterPublicKey.get(repeaterPublicKey) ?? null;
  }

  keepsPasswordAfterRestartForRepeater(repeaterPublicKey) {
    return this.protectedPasswordByRepeaterPublicKey.has(repeaterPublicKey);
  }

  rememberPasswordForRepeater({ repeaterPublicKey, password, shouldKeepAfterRestart }) {
    this.passwordByRepeaterPublicKey.set(repeaterPublicKey, password);
    if (shouldKeepAfterRestart && this.canKeepPasswordAfterRestart()) this.protectedPasswordByRepeaterPublicKey.set(repeaterPublicKey, this.textProtector.protectText(password));
    else this.protectedPasswordByRepeaterPublicKey.delete(repeaterPublicKey);
    this.writeKeptPasswordsToFile();
  }

  forgetPasswordForRepeater(repeaterPublicKey) {
    this.passwordByRepeaterPublicKey.delete(repeaterPublicKey);
    this.protectedPasswordByRepeaterPublicKey.delete(repeaterPublicKey);
    this.writeKeptPasswordsToFile();
  }

  writeKeptPasswordsToFile() {
    if (this.protectedPasswordByRepeaterPublicKey.size === 0 && !existsSync(this.passwordFilePath)) return;
    mkdirSync(dirname(this.passwordFilePath), { recursive: true });
    const temporaryFilePath = `${this.passwordFilePath}.tmp`;
    writeFileSync(temporaryFilePath, JSON.stringify(Object.fromEntries(this.protectedPasswordByRepeaterPublicKey), null, 2));
    renameSync(temporaryFilePath, this.passwordFilePath);
  }
}
