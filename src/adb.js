// การเชื่อมต่อ ADB จาก browser
// - USB: WebUSB (Chrome/Edge) คุยกับ adbd บนมือถือโดยตรง ไม่ต้องมี adb บน PC
// - Emulator: ผ่าน WebSocket bridge ใน server.js ไปยังพอร์ต adbd ของ emulator (5555, 5557, ...)
import {
  Adb,
  AdbDaemonTransport,
  AdbPacketHeader,
  AdbPacketSerializeStream,
} from "@yume-chan/adb";
import { AdbDaemonWebUsbDeviceManager } from "@yume-chan/adb-daemon-webusb";
import AdbWebCredentialStore from "@yume-chan/adb-credential-web";
import {
  MaybeConsumable,
  ReadableStream,
  pipeFrom,
} from "@yume-chan/stream-extra";
import { Uint8ArrayExactReadable, EmptyUint8Array } from "@yume-chan/struct";

const credentialStore = new AdbWebCredentialStore("DroidWeb");

export const webUsbSupported = () => !!AdbDaemonWebUsbDeviceManager.BROWSER;

/** connection แบบ WebSocket → TCP (adbd ของ emulator) */
function createWsConnection(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    let buf = new Uint8Array(0);
    let waiter = null;
    let closed = false;

    const append = (chunk) => {
      const n = new Uint8Array(buf.length + chunk.length);
      n.set(buf);
      n.set(chunk, buf.length);
      buf = n;
      if (waiter) { const w = waiter; waiter = null; w(); }
    };
    const need = async (len) => {
      while (buf.length < len) {
        if (closed) return null;
        await new Promise((r) => (waiter = r));
      }
      const out = buf.slice(0, len);
      buf = buf.slice(len);
      return out;
    };

    ws.onmessage = (e) => append(new Uint8Array(e.data));
    ws.onclose = () => { closed = true; if (waiter) { const w = waiter; waiter = null; w(); } };
    ws.onerror = () => reject(new Error("ต่อ bridge ไม่ได้ ตรวจว่ารัน `npm start` อยู่และ emulator เปิดแล้ว"));
    ws.onopen = () => {
      const readable = new ReadableStream({
        async pull(controller) {
          const head = await need(24);
          if (!head) { controller.close(); return; }
          const packet = AdbPacketHeader.deserialize(new Uint8ArrayExactReadable(head));
          if (packet.payloadLength) {
            const p = await need(packet.payloadLength);
            if (!p) { controller.close(); return; }
            packet.payload = p;
          } else packet.payload = EmptyUint8Array;
          controller.enqueue(packet);
        },
      }, { highWaterMark: 0 });
      const writable = pipeFrom(
        new MaybeConsumable.WritableStream({
          write(chunk) { if (!closed) ws.send(chunk); },
          close() { ws.close(); },
        }),
        new AdbPacketSerializeStream(),
      );
      resolve({ readable, writable, close: () => ws.close() });
    };
  });
}

async function authenticate(serial, connection) {
  const transport = await AdbDaemonTransport.authenticate({
    serial,
    connection,
    credentialStore,
  });
  return new Adb(transport);
}

export async function connectUsb() {
  const manager = AdbDaemonWebUsbDeviceManager.BROWSER;
  if (!manager) throw new Error("เบราว์เซอร์นี้ไม่รองรับ WebUSB ใช้ Chrome หรือ Edge บน PC");
  const device = await manager.requestDevice();
  if (!device) return null;
  let connection;
  try {
    connection = await device.connect();
  } catch (e) {
    if (String(e?.name || e).includes("Busy") || String(e).includes("claim")) {
      throw new Error("อุปกรณ์ถูกโปรแกรมอื่นใช้อยู่ (เช่น adb server, Android Studio, scrcpy) ปิดก่อนด้วย `adb kill-server` แล้วลองใหม่");
    }
    throw e;
  }
  return authenticate(device.serial, connection);
}

export async function connectEmulator(port = 5555) {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const conn = await createWsConnection(`${proto}://${location.host}/bridge?port=${port}`);
  try {
    return await authenticate(`emulator-${port - 1}`, conn);
  } catch (e) {
    if (/closed/i.test(String(e?.message))) {
      throw new Error(`ต่อ emulator ที่พอร์ต ${port} ไม่ได้ — ตรวจว่า emulator เปิดอยู่ และปิด adb server ก่อน (adb kill-server) เพราะ adb server จะจองการเชื่อมต่อไว้`);
    }
    throw e;
  }
}

// ---------- helpers ----------
export const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";

export class Device {
  constructor(adb) {
    this.adb = adb;
    this._sync = null;
  }
  get serial() { return this.adb.serial; }

  /** รันคำสั่ง shell คืนเป็นข้อความ (stdout+stderr) */
  async sh(cmd) {
    return this.adb.subprocess.noneProtocol.spawnWaitText(cmd + " 2>&1");
  }
  /** รันคำสั่ง คืนเป็น bytes (เช่น screencap, cat ไฟล์ binary) */
  async exec(cmd) {
    return this.adb.subprocess.noneProtocol.spawnWait(cmd);
  }
  async spawn(cmd) {
    return this.adb.subprocess.noneProtocol.spawn(cmd);
  }
  async sync() {
    if (!this._sync) this._sync = await this.adb.sync();
    return this._sync;
  }
  async withSync(fn) {
    const s = await this.adb.sync();
    try { return await fn(s); } finally { await s.dispose(); }
  }
  async pull(path, onProgress) {
    return this.withSync(async (s) => readAll(s.read(path), onProgress));
  }
  async push(path, file, onProgress) {
    let sent = 0;
    const src = file.stream().pipeThrough(new TransformStream({
      transform(chunk, c) { sent += chunk.length; onProgress?.(sent, file.size); c.enqueue(chunk); },
    }));
    return this.withSync((s) => s.write({ filename: path, file: src, permission: 0o644 }));
  }
  async readdir(path) {
    return this.withSync((s) => s.readdir(path));
  }
  async getProp(k) { return (await this.adb.getProp(k)).trim(); }
  async close() { try { await this.adb.close(); } catch {} }
}

export async function readAll(stream, onProgress) {
  const reader = stream.getReader();
  const parts = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    total += value.length;
    onProgress?.(total);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
