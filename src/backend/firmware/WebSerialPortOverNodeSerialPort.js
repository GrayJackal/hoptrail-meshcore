import { SerialPort } from 'serialport';

// The flashing library esptool-js talks to a Web Serial port, which only a browser has. This class gives it the
// same methods on top of the Node serial port, so the backend can flash a radio without a browser.
export class WebSerialPortOverNodeSerialPort {
  constructor({ serialPortPath, usbVendorId, usbProductId }) {
    this.serialPortPath = serialPortPath;
    this.usbVendorId = usbVendorId;
    this.usbProductId = usbProductId;
    this.nodeSerialPort = null;
    this.readable = null;
    this.writable = null;
  }

  getInfo() {
    return { usbVendorId: this.usbVendorId, usbProductId: this.usbProductId };
  }

  async open({ baudRate }) {
    const nodeSerialPort = new SerialPort({ path: this.serialPortPath, baudRate, autoOpen: false });
    await new Promise((resolve, reject) => nodeSerialPort.open((error) => (error ? reject(error) : resolve())));
    this.nodeSerialPort = nodeSerialPort;
    let forwardReceivedBytes = null;
    this.readable = new ReadableStream({
      start: (controller) => {
        // Bytes can arrive after the reader stopped. The stream then refuses them, and they are not needed.
        forwardReceivedBytes = (data) => {
          try {
            controller.enqueue(new Uint8Array(data));
          } catch {
            nodeSerialPort.off('data', forwardReceivedBytes);
          }
        };
        nodeSerialPort.on('data', forwardReceivedBytes);
        nodeSerialPort.on('close', () => {
          try {
            controller.close();
          } catch {
            // The stream is closed already when the reader cancelled it.
          }
        });
      },
      cancel: () => nodeSerialPort.off('data', forwardReceivedBytes),
    });
    this.writable = new WritableStream({
      write: (bytes) => new Promise((resolve, reject) => {
        nodeSerialPort.write(Buffer.from(bytes), (error) => (error ? reject(error) : nodeSerialPort.drain((drainError) => (drainError ? reject(drainError) : resolve()))));
      }),
    });
  }

  async close() {
    const nodeSerialPort = this.nodeSerialPort;
    this.nodeSerialPort = null;
    this.readable = null;
    this.writable = null;
    if (nodeSerialPort?.isOpen) await new Promise((resolve) => nodeSerialPort.close(() => resolve()));
  }

  // The DTR and RTS lines put an ESP32 in the bootloader and restart it.
  async setSignals({ dataTerminalReady, requestToSend }) {
    const signals = {};
    if (dataTerminalReady !== undefined) signals.dtr = dataTerminalReady;
    if (requestToSend !== undefined) signals.rts = requestToSend;
    await new Promise((resolve, reject) => this.nodeSerialPort.set(signals, (error) => (error ? reject(error) : resolve())));
  }
}
