import { ESPLoader, Transport } from '../../../dist/backend/esptool.js';
import { WebSerialPortOverNodeSerialPort } from './WebSerialPortOverNodeSerialPort.js';

const BOOTLOADER_BAUD_RATE = 115200;
const FLASH_BAUD_RATE = 460800;

export const INSTALL_STAGE_CONNECTING = 'connecting';
export const INSTALL_STAGE_ERASING = 'erasing';
export const INSTALL_STAGE_WRITING = 'writing';
export const INSTALL_STAGE_RESTARTING = 'restarting';

const silentTerminal = { clean() {}, writeLine() {}, write() {} };

async function connectToBootloader(serialPort) {
  const transport = new Transport(new WebSerialPortOverNodeSerialPort(serialPort), false);
  const loader = new ESPLoader({ transport, baudrate: FLASH_BAUD_RATE, romBaudrate: BOOTLOADER_BAUD_RATE, terminal: silentTerminal });
  const chipDescription = await loader.main();
  return { transport, loader, chipDescription };
}

async function restartAndRelease(transport, loader) {
  try {
    await loader.after('hard_reset');
  } finally {
    await transport.disconnect().catch(() => {});
  }
}

// Reads which ESP32 chip is on the port. It restarts the board and writes nothing.
export async function readEsp32ChipDescription(serialPort) {
  const { transport, loader, chipDescription } = await connectToBootloader(serialPort);
  await restartAndRelease(transport, loader);
  return chipDescription;
}

// The full image starts at address 0 and holds the bootloader and the partition table. The update image
// holds only the program and starts after them, so the settings and the identity of the radio stay.
export async function installFirmwareOnEsp32({ serialPort, firmwareBytes, flashAddress, eraseWholeFlashFirst, reportProgress }) {
  reportProgress({ stage: INSTALL_STAGE_CONNECTING });
  const { transport, loader, chipDescription } = await connectToBootloader(serialPort);
  try {
    if (eraseWholeFlashFirst) {
      reportProgress({ stage: INSTALL_STAGE_ERASING, chipDescription });
      await loader.eraseFlash();
    }
    reportProgress({ stage: INSTALL_STAGE_WRITING, chipDescription, writtenFraction: 0 });
    await loader.writeFlash({
      fileArray: [{ data: Buffer.from(firmwareBytes).toString('binary'), address: flashAddress }],
      flashSize: 'keep',
      flashMode: 'keep',
      flashFreq: 'keep',
      eraseAll: false,
      compress: true,
      reportProgress: (fileIndex, writtenByteCount, totalByteCount) => reportProgress({ stage: INSTALL_STAGE_WRITING, chipDescription, writtenFraction: totalByteCount > 0 ? writtenByteCount / totalByteCount : 0 }),
    });
    reportProgress({ stage: INSTALL_STAGE_RESTARTING, chipDescription });
  } finally {
    await restartAndRelease(transport, loader);
  }
  return { chipDescription };
}
