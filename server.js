// DroidWeb helper บน PC (รันด้วย `npm start`)
// - เสิร์ฟหน้าเว็บ (dist/) ที่ http://localhost:8765
// - /api/status, /api/scan: หาเครื่อง Android ที่เปิด ADB ผ่าน Wi-Fi (พอร์ต 5555) ในเครือข่ายเดียวกัน + emulator
// - /bridge: WebSocket ↔ TCP ไปยัง adbd ของเครื่องนั้น (browser เปิด TCP เองไม่ได้)
// ความปลอดภัย: ฟังเฉพาะ 127.0.0.1, รับคำขอเฉพาะจาก origin ที่อนุญาต, ต่อได้เฉพาะ IP วงภายใน และพอร์ต ADB
import http from "node:http";
import net from "node:net";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { WebSocketServer } from "ws";
import qrcode from "qrcode-generator";
import { discoverDevices, findWirelessDebug } from "./discover.js";
import { findAdb, installAdb, wirelessEnable, PLATFORM_TOOLS_URL } from "./wireless.js";

const VERSION = 8;
// โหมด LAN (npm run lan): เปิดให้อุปกรณ์อื่นในวงเดียวกัน เช่น มือถือ เปิดหน้าเว็บจาก PC เครื่องนี้ได้ โดยต้องใส่รหัส
const LAN = process.env.DROIDWEB_LAN === "1" || process.argv.includes("--lan");
const CODE = LAN ? String(crypto.randomInt(100000, 1000000)) : null;
const isLoopback = (a = "") => a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
const PORT = +process.env.PORT || 8765;
// ---------- relay (ใช้งานผ่านอินเทอร์เน็ต) ----------
const HERE = path.dirname(fileURLToPath(import.meta.url));
/** อ่าน RELAY_URL / RELAY_KEY จากไฟล์ .env ข้าง server.js (ไฟล์นี้ไม่ขึ้น git) */
function relayEnv() {
  const out = {};
  try {
    for (const line of fs.readFileSync(path.join(HERE, ".env"), "utf8").split(/\r?\n/)) {
      const m = /^\s*(RELAY_URL|RELAY_KEY)\s*=\s*(.*?)\s*$/.exec(line);
      if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch {}
  return out;
}
/** คืน { url, room } โดยขอห้องจาก relay ครั้งแรกแล้วจำไว้ (มือถือที่เชื่อมไว้จึงใช้ได้ต่อหลังเปิด helper ใหม่) */
async function relayRoom(fresh) {
  const env = relayEnv();
  if (!env.RELAY_URL || !env.RELAY_KEY) return { configured: false };
  const url = env.RELAY_URL.replace(/\/+$/, "");
  const file = path.join(HERE, "tools", "relay-room.json");
  if (!fresh) {
    try { const j = JSON.parse(fs.readFileSync(file, "utf8")); if (j.url === url && j.room) return { configured: true, url, room: j.room }; } catch {}
  }
  const r = await fetch(url + "/new", { headers: { "x-relay-key": env.RELAY_KEY }, signal: AbortSignal.timeout(8000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.room) throw new Error(j.error || "relay ตอบ " + r.status);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ url, room: j.room }));
  return { configured: true, url, room: j.room };
}

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "dist");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".webmanifest": "application/manifest+json" };

// เว็บที่ใช้ helper นี้ได้: หน้า localhost และเว็บออนไลน์บน GitHub Pages (เพิ่มได้ด้วย env DROIDWEB_ORIGINS คั่นด้วย ,)
const EXTRA = (process.env.DROIDWEB_ORIGINS || "https://xarif09.github.io").split(",").map((s) => s.trim()).filter(Boolean);
const originOk = (o) => !!o && (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(o) || EXTRA.includes(o)
  || (LAN && lanInterfaces().some((i) => o === `http://${i.address}:${PORT}`)));
const fails = new Map();
// อุปกรณ์ในวง LAN ที่เปิดหน้าเว็บจาก helper นี้ (เช่น มือถือที่สแกน QR) — รู้ IP ทันทีโดยไม่ต้องสแกนทั้งวง
const peers = new Map();
const cleanIp = (a = "") => a.replace(/^::ffff:/, "");
/** เครื่องนี้เองผ่านเสมอ; เครื่องอื่นในวง LAN ต้องมีรหัส (เฉพาะโหมด LAN) */
function authed(req, url) {
  if (isLoopback(req.socket.remoteAddress)) return true;
  if (!LAN) return false;
  // กันเดารหัส: ผิด 10 ครั้งจาก IP เดียวกัน พัก 5 นาที
  const ip = req.socket.remoteAddress, f = fails.get(ip);
  if (f && f.n >= 10 && Date.now() - f.t < 300000) return false;
  const k = String(url.searchParams.get("k") || "");
  const ok = k.length === CODE.length && crypto.timingSafeEqual(Buffer.from(k), Buffer.from(CODE));
  if (ok) fails.delete(ip);
  else if (k) fails.set(ip, { n: (f && Date.now() - f.t < 300000 ? f.n : 0) + 1, t: Date.now() });
  return ok;
}

const isPrivateV4 = (ip) => /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) && net.isIPv4(ip);
const portOk = (p) => Number.isInteger(p) && p >= 5555 && p <= 5685; // พอร์ต adb tcpip และ emulator

function lanInterfaces() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== "IPv4" || a.internal || !isPrivateV4(a.address)) continue;
      if (/vEthernet|VirtualBox|VMware|WSL|Hyper-V|docker/i.test(name)) continue;
      out.push({ name, address: a.address, netmask: a.netmask });
    }
  }
  return out;
}

/** ลิงก์สำหรับเปิดจากมือถือ/เครื่องอื่นในวงเดียวกัน (มีรหัสเข้าใช้ในตัว) */
const lanUrls = () => (LAN ? lanInterfaces().map((i) => `http://${i.address}:${PORT}/?k=${CODE}`) : []);

/** นับอุปกรณ์ที่เห็นในวงเดียวกันจากตาราง ARP ของระบบ (ใช้บอกผู้ใช้ว่า "เห็นเครื่อง แต่ไม่ได้เปิด ADB") */
function arpHosts() {
  return new Promise((resolve) => {
    execFile("arp", ["-a"], { timeout: 4000, windowsHide: true }, (err, out) => {
      if (err || !out) return resolve(null);
      const bases = lanInterfaces().map((i) => i.address.split(".").slice(0, 3).join(".") + ".");
      const own = new Set(lanInterfaces().map((i) => i.address));
      const seen = new Set();
      for (const line of String(out).split("\n")) {
        const ip = (line.match(/(\d+\.\d+\.\d+\.\d+)/) || [])[1];
        const mac = (line.match(/([0-9a-f]{1,2}[-:]){5}[0-9a-f]{1,2}/i) || [])[0];
        if (!ip || !mac || /^(ff[-:]){5}ff$/i.test(mac) || ip.endsWith(".255") || own.has(ip)) continue;
        if (bases.some((b) => ip.startsWith(b))) seen.add(ip);
      }
      resolve(seen.size);
    });
  });
}

/** QR code แบบตัวอักษรสำหรับแสดงในหน้าต่าง terminal (พื้นสว่าง จุดมืด) */
function qrText(text) {
  const qr = qrcode(0, "M"); qr.addData(text); qr.make();
  const n = qr.getModuleCount(), m = 2;
  const dark = (r, c) => r >= 0 && c >= 0 && r < n && c < n && qr.isDark(r, c);
  const lines = [];
  for (let r = -m; r < n + m; r += 2) {
    let s = "  ";
    for (let c = -m; c < n + m; c++) { const t = dark(r, c), b = dark(r + 1, c); s += t ? (b ? " " : "▄") : b ? "▀" : "█"; }
    lines.push(s);
  }
  return lines.join("\n");
}

function probe(host, port, timeout = 350) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (ok) => { s.destroy(); resolve(ok); };
    s.setTimeout(timeout, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

async function scan(port) {
  const targets = [];
  // emulator บน PC เครื่องนี้ (5555, 5557, ... 5585)
  for (let p = 5555; p <= 5585; p += 2) targets.push({ host: "127.0.0.1", port: p, kind: "emulator" });
  // ทุก IP ในวง /24 ของการ์ดเครือข่ายภายใน
  for (const i of lanInterfaces()) {
    const base = i.address.split(".").slice(0, 3).join(".");
    for (let n = 1; n < 255; n++) {
      const host = `${base}.${n}`;
      if (host !== i.address) targets.push({ host, port, kind: "lan", via: i.name });
    }
  }
  const found = [];
  let idx = 0;
  const worker = async () => {
    while (idx < targets.length) {
      const t = targets[idx++];
      if (await probe(t.host, t.port, t.kind === "emulator" ? 150 : 400)) found.push(t);
    }
  };
  await Promise.all(Array.from({ length: 96 }, worker));
  return found.sort((a, b) => a.kind.localeCompare(b.kind) || a.host.localeCompare(b.host, undefined, { numeric: true }));
}

/** จัดการ /api/* คืน true ถ้าตอบไปแล้ว (ใช้ร่วมกับ vite dev server ได้) */
export async function handleApi(req, res) {
  const url = new URL(req.url, "http://x");
  if (!url.pathname.startsWith("/api/")) return false;
  const origin = req.headers.origin;
  const h = { "content-type": "application/json; charset=utf-8", vary: "Origin" };
  // คำขอข้ามเว็บที่ไม่มี Origin (เช่น <img src>) จะมี Sec-Fetch-Site บอก — ปฏิเสธทั้งหมด
  const sfs = req.headers["sec-fetch-site"];
  if (!origin && sfs && sfs !== "same-origin" && sfs !== "none") { res.writeHead(403, h).end('{"error":"cross-site"}'); return true; }
  if (origin) {
    if (!originOk(origin)) { res.writeHead(403, h).end('{"error":"origin not allowed"}'); return true; }
    h["access-control-allow-origin"] = origin;
    h["access-control-allow-private-network"] = "true";
    h["access-control-allow-methods"] = "GET";
  }
  if (req.method === "OPTIONS") { res.writeHead(204, h).end(); return true; }
  try {
    if (!authed(req, url)) {
      res.writeHead(401, h).end(JSON.stringify({ app: "droidweb-helper", error: "code required", needCode: true }));
    } else if (url.pathname === "/api/status") {
      // ลิงก์พร้อมรหัสส่งให้เฉพาะหน้าที่เปิดบน PC เครื่องนี้เอง (ใช้สร้าง QR ให้มือถือสแกน)
      res.writeHead(200, h).end(JSON.stringify({ app: "droidweb-helper", version: VERSION, hostname: os.hostname(), interfaces: lanInterfaces(), lan: LAN, lanUrls: isLoopback(req.socket.remoteAddress) ? lanUrls() : [] }));
    } else if (url.pathname === "/api/hello") {
      // หน้าเว็บที่เปิดจากเครื่องอื่นในวง LAN แจ้งตัว: helper จำ IP ไว้ และบอกกลับว่าเครื่องนั้นเปิด ADB ผ่าน Wi-Fi อยู่หรือไม่
      const ip = cleanIp(req.socket.remoteAddress);
      let out = { ip: null, adb: false, hostname: os.hostname() };
      if (!isLoopback(req.socket.remoteAddress) && isPrivateV4(ip)) {
        const adb = await probe(ip, 5555, 600);
        if (!peers.has(ip)) console.log(`อุปกรณ์ ${ip} เปิดหน้าเว็บผ่าน QR/ลิงก์ (ADB ผ่าน Wi-Fi: ${adb ? "เปิด" : "ปิด"})`);
        peers.set(ip, { ip, ua: String(req.headers["user-agent"] || "").slice(0, 300), t: Date.now(), adb });
        out = { ...out, ip, adb };
      }
      res.writeHead(200, h).end(JSON.stringify(out));
    } else if (url.pathname === "/api/relay") {
      // ห้องบน relay สำหรับใช้งานผ่านอินเทอร์เน็ต: PC ขอให้เองจากค่าใน .env ผู้ใช้จึงไม่ต้องกรอกอะไรในหน้าเว็บ
      if (!isLoopback(req.socket.remoteAddress)) { res.writeHead(403, h).end('{"error":"local only"}'); return true; }
      const r = await relayRoom(url.searchParams.get("new") === "1");
      res.writeHead(200, h).end(JSON.stringify(r));
    } else if (url.pathname === "/api/peers") {
      // ให้เฉพาะหน้าที่เปิดบน PC เครื่องนี้เอง
      if (!isLoopback(req.socket.remoteAddress)) { res.writeHead(403, h).end('{"error":"local only"}'); return true; }
      const list = [];
      for (const [ip, p] of peers) {
        if (Date.now() - p.t > 30 * 60000) { peers.delete(ip); continue; }
        p.adb = await probe(ip, 5555, 400);
        list.push({ ip, adb: p.adb, t: p.t, android: /Android/i.test(p.ua), os: (p.ua.match(/Android [\d.]+/) || p.ua.match(/iPhone|iPad|Windows|Mac OS X|Linux/) || [""])[0] });
      }
      res.writeHead(200, h).end(JSON.stringify({ peers: list }));
    } else if (url.pathname === "/api/wd/status") {
      // จับคู่แบบไร้สาย: มี adb บน PC หรือยัง + มือถือเครื่องไหนเปิด Wireless debugging / หน้าจับคู่อยู่
      res.writeHead(200, h).end(JSON.stringify({ adb: !!(await findAdb()), canInstall: !!PLATFORM_TOOLS_URL, devices: await findWirelessDebug(lanInterfaces(), 1800) }));
    } else if (url.pathname === "/api/wd/install") {
      // ดาวน์โหลด platform-tools ทางการจาก Google — สั่งได้เฉพาะจากหน้าที่เปิดบน PC เครื่องนี้
      if (!isLoopback(req.socket.remoteAddress)) { res.writeHead(403, h).end('{"error":"local only"}'); return true; }
      await installAdb();
      res.writeHead(200, h).end('{"ok":true}');
    } else if (url.pathname === "/api/wd/pair") {
      const host = url.searchParams.get("host") || "";
      const num = (k) => { const v = url.searchParams.get(k); return v ? +v : 0; };
      const code = url.searchParams.get("code") || "";
      const pairPort = num("pport"), connectPort = num("cport");
      const okPort = (p) => p === 0 || (Number.isInteger(p) && p >= 1024 && p <= 65535);
      if (!isPrivateV4(host) || host.startsWith("127.") || !okPort(pairPort) || !okPort(connectPort) || (code && !/^\d{6}$/.test(code))) throw new Error("ข้อมูลไม่ถูกต้อง");
      try {
        const result = await wirelessEnable({ host, pairPort, code, connectPort }, lanInterfaces());
        res.writeHead(200, h).end(JSON.stringify(result));
      } catch (e) {
        res.writeHead(400, h).end(JSON.stringify({ error: String(e.message || e), log: e.log || [] }));
      }
    } else if (url.pathname === "/api/genkey") {
      // หน้า http ในวง LAN ไม่มี WebCrypto จึงขอ RSA key สำหรับ ADB จาก helper (เก็บไว้ในเบราว์เซอร์นั้น ไม่เก็บที่ helper)
      const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048, publicExponent: 65537 });
      res.writeHead(200, h).end(JSON.stringify({ pkcs8: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64") }));
    } else if (url.pathname === "/api/scan") {
      const port = +(url.searchParams.get("port") || 5555);
      if (!portOk(port)) throw new Error("bad port");
      const t = Date.now();
      const devices = await scan(port);
      // อุปกรณ์ทุกเครื่องในวง (ไม่ต้องเปิด ADB): การสแกนพอร์ตข้างบนทำให้ตาราง ARP ของระบบครบแล้ว
      let found = [];
      try { found = await discoverDevices(lanInterfaces(), new Set(devices.filter((d) => d.kind === "lan").map((d) => d.host))); } catch (e) { console.warn("discover:", e.message); }
      res.writeHead(200, h).end(JSON.stringify({ devices, net: found, hosts: found.length, ms: Date.now() - t, interfaces: lanInterfaces() }));
    } else res.writeHead(404, h).end('{"error":"not found"}');
  } catch (e) {
    if (res.headersSent) res.end(); else res.writeHead(400, h).end(JSON.stringify({ error: String(e.message || e) }));
  }
  return true;
}

export function attachBridge(httpServer) {
  const wss = new WebSocketServer({ noServer: true });
  httpServer.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname !== "/bridge") return;
    if (!originOk(req.headers.origin)) { socket.destroy(); return; }
    const host = url.searchParams.get("host") || "127.0.0.1";
    const port = +url.searchParams.get("port");
    if (!authed(req, url) || !isPrivateV4(host) || !portOk(port)) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const tcp = net.connect(port, host);
      tcp.setNoDelay(true);
      tcp.on("data", (d) => ws.readyState === 1 && ws.send(d));
      tcp.on("close", () => ws.close());
      tcp.on("error", () => ws.close());
      ws.on("message", (m) => tcp.write(m));
      ws.on("close", () => tcp.destroy());
      console.log(`bridge: ${req.headers.origin} ↔ ${host}:${port}`);
    });
  });
}

const server = http.createServer(async (req, res) => {
  if (await handleApi(req, res)) return;
  let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p === "/") p = "/index.html";
  const file = path.join(ROOT, path.normalize(p));
  if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) {
      if (!fs.existsSync(ROOT)) { res.writeHead(500, { "content-type": "text/plain; charset=utf-8" }).end("ยังไม่ได้ build — รัน npm run build ก่อน"); return; }
      res.writeHead(404).end(); return;
    }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" }).end(data);
  });
});

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  attachBridge(server);
  server.listen(PORT, LAN ? "0.0.0.0" : "127.0.0.1", () => {
    console.log(`DroidWeb helper พร้อมใช้งาน: http://localhost:${PORT}`);
    if (LAN) {
      console.log("\nโหมด LAN เปิดอยู่ — เปิดจากมือถือ/เครื่องอื่นในวงเดียวกันได้ที่:");
      for (const i of lanInterfaces()) console.log(`  http://${i.address}:${PORT}/?k=${CODE}   (${i.name})`);
      if (lanUrls()[0]) console.log("\nหรือสแกน QR นี้ด้วยกล้องมือถือ:\n\n" + qrText(lanUrls()[0]) + "\n");
      console.log(`รหัสเข้าใช้: ${CODE}  (เปลี่ยนทุกครั้งที่เริ่มใหม่; ถ้า Windows Firewall ถาม ให้อนุญาตเฉพาะเครือข่ายส่วนตัว)\n`);
    }
    console.log(`เว็บออนไลน์ใช้ helper นี้ได้ด้วย: ${EXTRA.join(", ")}`);
    console.log(`เครือข่ายที่จะสแกน: ${lanInterfaces().map((i) => `${i.name} ${i.address}`).join(", ") || "-"}`);
  });
}
