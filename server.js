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
import { WebSocketServer } from "ws";

const VERSION = 2;
const PORT = +process.env.PORT || 8765;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "dist");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".webmanifest": "application/manifest+json" };

// เว็บที่ใช้ helper นี้ได้: หน้า localhost และเว็บออนไลน์บน GitHub Pages (เพิ่มได้ด้วย env DROIDWEB_ORIGINS คั่นด้วย ,)
const EXTRA = (process.env.DROIDWEB_ORIGINS || "https://xarif09.github.io").split(",").map((s) => s.trim()).filter(Boolean);
const originOk = (o) => !!o && (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(o) || EXTRA.includes(o));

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
    if (url.pathname === "/api/status") {
      res.writeHead(200, h).end(JSON.stringify({ app: "droidweb-helper", version: VERSION, hostname: os.hostname(), interfaces: lanInterfaces() }));
    } else if (url.pathname === "/api/scan") {
      const port = +(url.searchParams.get("port") || 5555);
      if (!portOk(port)) throw new Error("bad port");
      const t = Date.now();
      const devices = await scan(port);
      res.writeHead(200, h).end(JSON.stringify({ devices, ms: Date.now() - t, interfaces: lanInterfaces() }));
    } else res.writeHead(404, h).end('{"error":"not found"}');
  } catch (e) {
    res.writeHead(400, h).end(JSON.stringify({ error: String(e.message || e) }));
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
    if (!isPrivateV4(host) || !portOk(port)) { socket.destroy(); return; }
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
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`DroidWeb helper พร้อมใช้งาน: http://localhost:${PORT}`);
    console.log(`เว็บออนไลน์ใช้ helper นี้ได้ด้วย: ${EXTRA.join(", ")}`);
    console.log(`เครือข่ายที่จะสแกน: ${lanInterfaces().map((i) => `${i.name} ${i.address}`).join(", ") || "-"}`);
  });
}
