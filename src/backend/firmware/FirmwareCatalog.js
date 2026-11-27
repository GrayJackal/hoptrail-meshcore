import { createHash } from 'node:crypto';

const RELEASE_LIST_URL = 'https://api.github.com/repos/meshcore-dev/MeshCore/releases?per_page=40';
const COMPANION_RELEASE_TAG_PREFIX = 'companion-';
const USB_COMPANION_FILE_PATTERN = /^(.+)_companion_radio_usb-(v[0-9][0-9.]*)-([0-9a-f]+)(-merged)?\.(bin|uf2)$/;
const REQUEST_HEADERS = { 'User-Agent': 'hoptrail-meshcore', Accept: 'application/vnd.github+json' };
const CATALOG_LIFETIME_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 30000;
const DOWNLOAD_TIMEOUT_MS = 180000;

export const INSTALL_METHOD_ESP32 = 'esp32';
export const INSTALL_METHOD_UF2 = 'uf2';

const normalizeBoardName = (name) => String(name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

// The official MeshCore releases on GitHub. The app needs the companion firmware for USB, so the catalog
// lists the boards that have that build, with one file to update a radio and one file for a clean install.
export class FirmwareCatalog {
  constructor() {
    this.cachedRelease = null;
    this.cachedAtMs = 0;
  }

  async loadLatestCompanionRelease() {
    if (this.cachedRelease && Date.now() - this.cachedAtMs < CATALOG_LIFETIME_MS) return this.cachedRelease;
    const response = await fetch(RELEASE_LIST_URL, { headers: REQUEST_HEADERS, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`The firmware list is not available (GitHub answered ${response.status})`);
    const releases = await response.json();
    const release = releases.find((candidate) => candidate.tag_name.startsWith(COMPANION_RELEASE_TAG_PREFIX) && !candidate.prerelease && !candidate.draft);
    if (!release) throw new Error('GitHub has no companion firmware release');
    const boardsById = new Map();
    for (const asset of release.assets) {
      const match = asset.name.match(USB_COMPANION_FILE_PATTERN);
      if (!match) continue;
      const [, boardId, , , mergedMarker, extension] = match;
      const board = boardsById.get(boardId) ?? { boardId, displayName: boardId.replace(/_/g, ' '), installMethod: extension === 'uf2' ? INSTALL_METHOD_UF2 : INSTALL_METHOD_ESP32, updateFile: null, cleanInstallFile: null };
      const file = { name: asset.name, url: asset.browser_download_url, byteCount: asset.size, sha256: asset.digest?.startsWith('sha256:') ? asset.digest.slice(7) : null };
      if (extension === 'uf2') {
        board.updateFile = file;
        board.cleanInstallFile = file;
      } else if (mergedMarker) {
        board.cleanInstallFile = file;
      } else {
        board.updateFile = file;
      }
      boardsById.set(boardId, board);
    }
    this.cachedRelease = {
      version: release.tag_name.slice(COMPANION_RELEASE_TAG_PREFIX.length),
      publishedAt: release.published_at,
      releasePageUrl: release.html_url,
      boards: [...boardsById.values()].filter((board) => board.updateFile && board.cleanInstallFile).sort((first, second) => first.displayName.localeCompare(second.displayName)),
    };
    this.cachedAtMs = Date.now();
    return this.cachedRelease;
  }

  // The radio reports its model as text, for example "Heltec V3". The file names use "Heltec_v3".
  findBoardForDeviceModel(release, deviceModel) {
    const normalizedModel = normalizeBoardName(deviceModel);
    if (!normalizedModel) return null;
    return release.boards.find((board) => normalizeBoardName(board.boardId) === normalizedModel) ?? null;
  }

  async downloadFirmwareFile(file) {
    const response = await fetch(file.url, { headers: { 'User-Agent': REQUEST_HEADERS['User-Agent'] }, signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`The firmware file did not download (${response.status})`);
    const firmwareBytes = Buffer.from(await response.arrayBuffer());
    if (firmwareBytes.length !== file.byteCount) throw new Error('The firmware file is incomplete. Try again.');
    // A wrong file can leave the radio unable to start, so the checksum from GitHub must match.
    if (file.sha256 && createHash('sha256').update(firmwareBytes).digest('hex') !== file.sha256) throw new Error('The firmware file does not match its checksum. It was not installed.');
    return firmwareBytes;
  }
}
