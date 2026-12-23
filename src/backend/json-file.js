import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// A missing file and a damaged file both give the fallback value.
export function readJsonFileOrFallback(filePath, fallbackValue) {
  if (!existsSync(filePath)) return fallbackValue;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) ?? fallbackValue;
  } catch {
    return fallbackValue;
  }
}

// The value goes to a temporary file first, so a power loss does not leave a file that is cut in the middle.
export function writeJsonFileThroughTemporaryFile(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  const temporaryFilePath = `${filePath}.tmp`;
  writeFileSync(temporaryFilePath, JSON.stringify(value, null, 2));
  renameSync(temporaryFilePath, filePath);
}
