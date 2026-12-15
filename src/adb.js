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

// หน้า https / localhost ใช้ WebCrypto สร้าง key เอง; หน้า http ในวง LAN ไม่มี WebCrypto จึงขอ key จาก helper แล้วเก็บใน localStorage
class HelperCredentialStore {
  #load() { try { return JSON.parse(localStorage.getItem("droidweb.adbkeys") || "[]"); } catch { return []; } }
  #toKey(b64) { return { buffer: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), name: "droidweb@lan" }; }
  async generateKey() {
    const { pkcs8 } = await helperGet("/api/genkey", 15000);
    localStorage.setItem("droidweb.adbkeys", JSON.stringify([pkcs8]));
    return this.#toKey(pkcs8);
  }
  *iterateKeys() { for (const k of this.#load()) yield this.#toKey(k); }
}
const credentialStore = globalThis.crypto?.subtle ? new AdbWebCredentialStore("DroidWeb") : new HelperCredentialStore();

export const webUsbSupported = () => !!AdbDaemonWebUsbDeviceManager.BROWSER;

/** connection แบบ WebSocket → TCP (adbd ของ emulator) */
function createWsConnection(url, failText = "ต่อ helper บน PC ไม่ได้ ตรวจว่ารัน `npm start` อยู่") {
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
    ws.onerror = () => reject(new Error(failText));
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

// ---------- helper บน PC (server.js) สำหรับ Wi-Fi / emulator ----------
const LOOPBACK_PAGE = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
/** หน้านี้เปิดจาก helper ในโหมด LAN (http://192.168.x.x:8765) */
export const LAN_PAGE = location.protocol === "http:" && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(location.hostname);
/** ที่อยู่ของ helper: ถ้าหน้านี้เสิร์ฟจาก helper เองใช้ origin เดิม ไม่งั้นลองที่ 127.0.0.1:8765 ของเครื่องนี้ */
export const HELPER_BASE = LOOPBACK_PAGE || LAN_PAGE ? location.origin : "http://127.0.0.1:8765";

// รหัสเข้าใช้ของโหมด LAN: มากับลิงก์ (?k=123456) แล้วจำไว้ในเบราว์เซอร์
let code = "";
try {
  const u = new URL(location.href);
  code = u.searchParams.get("k") || localStorage.getItem("droidweb.code") || "";
  if (u.searchParams.has("k")) { localStorage.setItem("droidweb.code", code); u.searchParams.delete("k"); history.replaceState(null, "", u); }
} catch {}
export function setHelperCode(c) { code = String(c).trim(); try { localStorage.setItem("droidweb.code", code); } catch {} }
const withCode = (path) => (code ? path + (path.includes("?") ? "&" : "?") + "k=" + encodeURIComponent(code) : path);

async function helperGet(path, timeoutMs) {
  const r = await fetch(HELPER_BASE + withCode(path), { signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
  if (r.status === 401) throw Object.assign(new Error("รหัสเข้าใช้ helper ไม่ถูกต้อง"), { needCode: true });
  if (!r.ok) { const j = await r.json().catch(() => null); throw Object.assign(new Error(j?.error || "helper ตอบ " + r.status), { log: j?.log }); }
  return r.json();
}
/** คืนข้อมูล helper, { needCode: true } ถ้าต้องใส่รหัส, หรือ null ถ้าไม่ได้รันอยู่ */
export async function helperStatus() {
  try {
    const s = await helperGet("/api/status", 1500);
    return s.app === "droidweb-helper" ? s : null;
  } catch (e) { return e.needCode ? { needCode: true } : null; }
}
/** (หน้าในวง LAN) แจ้ง helper ว่าเครื่องนี้เปิดหน้าเว็บอยู่ คืน { ip, adb } ของเครื่องนี้เอง */
export const helperHello = () => helperGet("/api/hello", 4000);
/** (หน้าบน PC) รายชื่อเครื่องที่สแกน QR/เปิดลิงก์ LAN เข้ามา */
export const helperPeers = () => helperGet("/api/peers", 6000);
/** จับคู่แบบไร้สาย (Wireless debugging): สถานะ, ติดตั้ง adb, จับคู่แล้วเปิดพอร์ต 5555 */
export const helperRelay = (fresh) => helperGet("/api/relay" + (fresh ? "?new=1" : ""), 10000);
export const wdStatus = () => helperGet("/api/wd/status", 8000);
export const wdInstall = () => helperGet("/api/wd/install", 180000);
export const wdPair = ({ host, pairPort, code, connectPort }) =>
  helperGet(`/api/wd/pair?host=${encodeURIComponent(host)}&pport=${pairPort || ""}&code=${encodeURIComponent(code || "")}&cport=${connectPort || ""}`, 90000);
/** สแกนหาเครื่องที่เปิด ADB ผ่าน Wi-Fi ในวง LAN เดียวกับ PC + emulator */
export async function scanLan(port = 5555) {
  return helperGet("/api/scan?port=" + port, 20000);
}

/** เชื่อมต่อ adbd ผ่าน TCP (Wi-Fi หรือ emulator) โดยให้ helper เป็นสะพาน */
export async function connectTcp(host, port = 5555) {
  const ws = HELPER_BASE.replace(/^http/, "ws");
  const conn = await createWsConnection(ws + withCode(`/bridge?host=${encodeURIComponent(host)}&port=${port}`));
  try {
    return await authenticate(`${host}:${port}`, conn);
  } catch (e) {
    if (/closed/i.test(String(e?.message))) {
      throw new Error(`ต่อ ${host}:${port} ไม่ได้ — ตรวจว่าเครื่องเปิด ADB ผ่าน Wi-Fi อยู่ และไม่มี adb server ตัวอื่นจองการเชื่อมต่อ (adb kill-server)`);
    }
    throw e;
  }
}

// ---------- helpers ----------
// ---------- ผ่านอินเทอร์เน็ต (relay) ----------
// มือถือ (DroidWeb Helper) กับเบราว์เซอร์ต่างต่อออกไปหา relay ตัวเดียวกัน จึงใช้ได้แม้อยู่คนละเครือข่าย
export const relayCfg = {
  get() { try { return JSON.parse(localStorage.getItem("droidweb.relay")) || {}; } catch { return {}; } },
  set(v) { try { localStorage.setItem("droidweb.relay", JSON.stringify(v)); } catch {} },
};
/** รับที่อยู่ relay ที่ผู้ใช้พิมพ์ แล้วคืน https://host/path (ไม่มี / ท้าย) */
export function relayBase(input) {
  let u = String(input || "").trim().replace(/^wss?:/i, (m) => (m.length === 4 ? "https:" : "http:"));
  if (u && !/^https?:\/\//i.test(u)) u = "https://" + u;
  return u.replace(/\/+$/, "");
}
const relayWs = (base) => base.replace(/^http/i, "ws");
export async function relayHealth(base) {
  const r = await fetch(base + "/health", { signal: AbortSignal.timeout(8000), cache: "no-store" });
  const j = await r.json();
  if (j.app !== "droidweb-relay") throw new Error("ที่อยู่นี้ไม่ใช่ DroidWeb relay");
  return j;
}
/** ขอห้องใหม่จาก relay (ต้องใช้รหัส relay) */
export async function relayNewRoom(base, key) {
  const r = await fetch(base + "/new", { headers: { "x-relay-key": key }, signal: AbortSignal.timeout(8000), cache: "no-store" });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.room) throw new Error(j.error || "relay ตอบ " + r.status);
  return j.room;
}
/** เฝ้าดูว่ามือถือออนไลน์หรือไม่; คืนฟังก์ชันสำหรับหยุด */
export function relayWatch(base, room, onState) {
  let ws, stopped = false, timer;
  const open = () => {
    if (stopped) return;
    ws = new WebSocket(relayWs(base) + "/watch?room=" + encodeURIComponent(room));
    ws.onopen = () => onState({ relay: true });
    ws.onmessage = (e) => { try { const m = JSON.parse(e.data); if (m.type === "device") onState({ relay: true, online: !!m.online, name: m.name || "" }); } catch {} };
    ws.onclose = () => { if (stopped) return; onState({ relay: false, online: false }); timer = setTimeout(open, 4000); };
  };
  open();
  return () => { stopped = true; clearTimeout(timer); try { ws.close(); } catch {} };
}
/** เชื่อมต่อ adbd ของมือถือผ่าน relay */
export async function connectRelay(base, room, name) {
  const conn = await createWsConnection(relayWs(base) + "/client?room=" + encodeURIComponent(room), "ต่อ relay ไม่ได้ หรือมือถือไม่ได้ออนไลน์อยู่");
  try {
    return await authenticate("relay:" + (name || "phone"), conn);
  } catch (e) {
    if (/closed/i.test(String(e?.message))) throw new Error("มือถือปิดการเชื่อมต่อ — เปิดแอป DroidWeb Helper แล้วกด “เปิด ADB ผ่าน Wi-Fi” ก่อน (ต้องทำใหม่หลังรีบูตมือถือ)");
    throw e;
  }
}
/** ลิงก์ที่ให้มือถือสแกน: เปิดหน้าเว็บสาธารณะ แล้วส่งต่อเข้าแอป DroidWeb Helper (ข้อมูลอยู่หลัง # จึงไม่ถูกส่งไปที่เซิร์ฟเวอร์ใด) */
export const PUBLIC_URL = "https://xarif09.github.io/DroidWeb/";
/** ที่อยู่ของหน้านี้เอง (ไม่รวมชื่อไฟล์) — ใช้เมื่อหน้านี้ถูกเสิร์ฟจาก relay โดยตรง */
export const HERE = new URL(".", location.href).href.replace(/\/+$/, "");
/** relay ประจำของหน้าเว็บชุดนี้ กำหนดตอน build ด้วย DROIDWEB_RELAY (ว่าง = ไม่มี) */
export const DEFAULT_RELAY = relayBase(__DEFAULT_RELAY__);
/** ขอห้องเองโดยไม่ต้องตั้งค่าอะไร จาก relay ที่เสิร์ฟหน้านี้ → ที่เคยใช้ → ประจำหน้าเว็บ: คืน { url, room } หรือ null */
export async function selfRelay() {
  const bases = [/^https?:/.test(HERE) ? HERE : "", ...(LAN_PAGE ? [] : [relayCfg.get().url, DEFAULT_RELAY])];
  for (const url of new Set(bases.filter(Boolean))) {
    try {
      const j = await (await fetch(url + "/health", { signal: AbortSignal.timeout(5000), cache: "no-store" })).json();
      if (j.app !== "droidweb-relay" || !j.open) continue;
      const r = await (await fetch(url + "/new", { signal: AbortSignal.timeout(8000), cache: "no-store" })).json();
      if (r.room) return { url, room: r.room };
    } catch {}
  }
  return null;
}
const b64u = (s) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
/** QR ชี้ไปที่ j/ บนหน้าเว็บสาธารณะเสมอ: แอปลงทะเบียนที่อยู่นี้ไว้ (App Link) และหน้านั้นเปิดแอปให้เอง */
export const joinLink = (base, room) => PUBLIC_URL + "j/" + joinHash(base, room);
export function joinHash(base, room) { return "#join=" + b64u(JSON.stringify({ u: base, r: room })); }
/** ลิงก์ประจำตัว: เปิดจากเบราว์เซอร์ไหนก็ได้แล้วใช้มือถือเครื่องเดิมได้ทันที (ลิงก์นี้คือกุญแจ ห้ามส่งต่อ) */
export const personalLink = (base, room) => (base === HERE ? HERE + "/" : PUBLIC_URL) + "#link=" + b64u(JSON.stringify({ u: base, r: room }));
export const parseLink = (hash) => (/^#?link=/.test(hash || "") ? parseJoin(hash.replace(/^#?link=/, "join=")) : null);
export function parseJoin(hash) {
  const m = /^#?join=([A-Za-z0-9_-]+)/.exec(hash || "");
  if (!m) return null;
  try {
    const j = JSON.parse(decodeURIComponent(escape(atob(m[1].replace(/-/g, "+").replace(/_/g, "/")))));
    return /^https?:\/\//.test(j.u) && /^[\w-]{22}\.[\w-]{22}$/.test(j.r) ? j : null;
  } catch { return null; }
}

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
