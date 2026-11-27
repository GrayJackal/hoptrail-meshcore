import { Constants, NodeJSSerialConnection } from '@liamcottle/meshcore.js';
import { SerialPort } from 'serialport';

const RESPONSE_TIMEOUT_MS = 6000;
const SUPPORTED_COMPANION_PROTOCOL_VERSION = 3;

const serialPortPath = process.argv[2];
if (!serialPortPath) {
  for (const port of await SerialPort.list()) console.log(`${port.path}  ${port.manufacturer ?? ''}  vendor ${port.vendorId ?? '?'} product ${port.productId ?? '?'}`);
  process.exit(0);
}

const connection = new NodeJSSerialConnection(serialPortPath);
const failAfterTimeout = setTimeout(() => {
  console.log(`No MeshCore companion answered on ${serialPortPath} within ${RESPONSE_TIMEOUT_MS / 1000} seconds.`);
  process.exit(2);
}, RESPONSE_TIMEOUT_MS);

connection.on('connected', async () => {
  try {
    const selfInfo = await connection.getSelfInfo(RESPONSE_TIMEOUT_MS);
    const deviceInfo = await connection.deviceQuery(SUPPORTED_COMPANION_PROTOCOL_VERSION);
    clearTimeout(failAfterTimeout);
    const contacts = await connection.getContacts();
    const channels = await connection.getChannels();
    console.log('companion name:', selfInfo.name, '| key prefix:', Buffer.from(selfInfo.publicKey).toString('hex').slice(0, 12));
    console.log('radio:', selfInfo.radioFreq / 1000, 'MHz, bandwidth', selfInfo.radioBw / 1000, 'kHz, SF', selfInfo.radioSf, 'CR', selfInfo.radioCr, '| TX', selfInfo.txPower, 'dBm');
    console.log('advertises a position:', selfInfo.advLat !== 0 || selfInfo.advLon !== 0);
    console.log('device:', JSON.stringify({ model: deviceInfo.manufacturerModel, firmware: deviceInfo.firmwareVer, build: deviceInfo.firmware_build_date, protocolVersion: deviceInfo.firmwareVer }));
    console.log('device info keys:', Object.keys(deviceInfo).join(', '), '| self info keys:', Object.keys(selfInfo).join(', '));
    console.log('contacts:', contacts.length, '| by type:', JSON.stringify(contacts.reduce((counts, contact) => ({ ...counts, [contact.type]: (counts[contact.type] ?? 0) + 1 }), {})));
    console.log('channels:', channels.filter((channel) => channel.name).map((channel) => `${channel.channelIdx}:${channel.name}`).join(', '));
    console.log('constants: push codes', Object.keys(Constants.PushCodes).join(', '));
  } catch (error) {
    console.log('probe failed:', error?.message ?? error);
  } finally {
    await connection.close();
    process.exit(0);
  }
});
await connection.connect();
