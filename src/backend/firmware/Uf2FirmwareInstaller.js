import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UF2_INFORMATION_FILE_NAME = 'INFO_UF2.TXT';
const WINDOWS_DRIVE_LETTERS = 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const UNIX_MOUNT_PARENT_DIRECTORIES = ['/Volumes', '/media', '/run/media'];
const MAXIMUM_MOUNT_SEARCH_DEPTH = 2;

function listCandidateDrivePaths() {
  if (process.platform === 'win32') return WINDOWS_DRIVE_LETTERS.map((letter) => `${letter}:\\`);
  const drivePaths = [];
  const collectMounts = (directoryPath, depth) => {
    let entryNames;
    try {
      entryNames = readdirSync(directoryPath);
    } catch {
      return;
    }
    for (const entryName of entryNames) {
      const entryPath = join(directoryPath, entryName);
      drivePaths.push(entryPath);
      if (depth < MAXIMUM_MOUNT_SEARCH_DEPTH) collectMounts(entryPath, depth + 1);
    }
  };
  for (const parentDirectory of UNIX_MOUNT_PARENT_DIRECTORIES) collectMounts(parentDirectory, 1);
  return drivePaths;
}

// A board with a UF2 bootloader shows as a USB drive after a double press of its reset button. The drive
// holds a text file that names the board.
export function listUf2BootloaderDrives() {
  const drives = [];
  for (const drivePath of listCandidateDrivePaths()) {
    const informationFilePath = join(drivePath, UF2_INFORMATION_FILE_NAME);
    try {
      if (!existsSync(informationFilePath)) continue;
      const information = readFileSync(informationFilePath, 'utf8');
      drives.push({ drivePath, boardDescription: information.match(/^Model:\s*(.+)$/m)?.[1]?.trim() ?? information.split('\n')[0].trim() });
    } catch {
      // A drive that cannot be read is not a bootloader drive.
    }
  }
  return drives;
}

// The board restarts and removes the drive when the file is complete. The operating system can then report
// a write error for the end of the file, although the firmware is installed.
export function installFirmwareOnUf2Drive({ drivePath, firmwareBytes, firmwareFileName }) {
  if (!existsSync(join(drivePath, UF2_INFORMATION_FILE_NAME))) throw new Error('The drive of the board is not present. Press the reset button two times and try again.');
  try {
    writeFileSync(join(drivePath, firmwareFileName), firmwareBytes);
  } catch (error) {
    if (existsSync(join(drivePath, UF2_INFORMATION_FILE_NAME))) throw error;
  }
}
