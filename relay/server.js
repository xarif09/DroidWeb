// DroidWeb relay — ตัวกลางให้เบราว์เซอร์ (DroidWeb) กับมือถือ (DroidWeb Helper) ที่อยู่คนละเครือข่ายต่อถึงกัน
// ทั้งสองฝั่ง "ต่อออก" มาหา relay นี้ด้วย WebSocket แล้ว relay ส่งต่อข้อมูล ADB ดิบระหว่างกัน
// relay ไม่ถอดรหัสหรือเก็บข้อมูล ADB และไม่รู้กุญแจ ADB ของใคร (มือถือยังถาม "อนุญาตการแก้ไขข้อบกพร่อง" ตามปกติ)
//
// ตั้งค่าด้วยตัวแปรแวดล้อม:
//   RELAY_KEY   (จำเป็น) รหัสลับสำหรับออก "ห้อง" ใหม่ — เฉพาะเจ้าของเท่านั้นที่ควรรู้
//   RELAY_HOST  ที่อยู่ที่จะฟัง (ค่าเริ่มต้น 127.0.0.1 — ให้ reverse proxy/Funnel เป็นคนเปิดออกภายนอก)
//   RELAY_PORT  พอร์ต (ค่าเริ่มต้น 8770)
//   RELAY_OPEN  ตั้งเป็น 0 เพื่อบังคับให้ต้องใช้ RELAY_KEY ในการออกห้อง (ค่าเริ่มต้น: หน้าเว็บออกห้องเองได้ จำกัดจำนวนต่อ IP)
//   RELAY_SITE  ที่มาของหน้าเว็บ DroidWeb ที่ relay นี้เสิร์ฟเอง: URL หรือโฟลเดอร์ในเครื่อง (ค่าเริ่มต้น GitHub Pages ของโครงการ)
//   RELAY_PREFIX  prefix ของ reverse proxy ถ้า proxy ไม่ได้ตัดออกให้ (ค่าเริ่มต้น /droidweb)
//
// เส้นทาง (ดูเฉพาะส่วนท้ายของ path จึงวางหลัง prefix ใดก็ได้ เช่น /droidweb/...):
//   GET  .../health                 ตรวจว่า relay ทำงาน
//   GET  .../new                    ออก token ของห้องใหม่ (ส่ง RELAY_KEY ใน header X-Relay-Key)
//   WS   .../watch?room=T           เบราว์เซอร์: รับสถานะว่ามือถือออนไลน์หรือไม่ (ข้อความ JSON)
//   WS   .../device?room=T&name=N   มือถือ: ช่องควบคุม รับคำสั่ง {type:"open",conn}
//   WS   .../client?room=T          เบราว์เซอร์: ช่องข้อมูล ADB หนึ่งการเชื่อมต่อ (ส่งครบทุกไบต์เสมอ)
//                  &live=1          ช่องภาพสด: คิวเล็ก ค้างแล้วทิ้งภาพไปเริ่มที่คีย์เฟรมใหม่ (ข้อความ JSON ไม่ถูกทิ้ง)
//   WS   .../data?room=T&conn=C     มือถือ: ช่องข้อมูล ADB ที่จับคู่กับ client ข้างบน
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { WebSocketServer } from "ws";

const VERSION = 4;
const KEY = process.env.RELAY_KEY || "";
const HOST = process.env.RELAY_HOST || "127.0.0.1";
const PORT = +(process.env.RELAY_PORT || 8770);
const OPEN = process.env.RELAY_OPEN !== "0";
const SITE = process.env.RELAY_SITE || "https://xarif09.github.io/DroidWeb/";
const PREFIX = (process.env.RELAY_PREFIX || "/droidweb").replace(/\/+$/, "");
const ROOMS_PER_HOUR = 20;        // ห้องใหม่ต่อ IP เมื่อออกห้องโดยไม่ใช้รหัส
if (KEY.length < 16) {
  console.error("ต้องตั้ง RELAY_KEY (อย่างน้อย 16 ตัวอักษร) ก่อนเริ่ม relay");
  process.exit(1);
}

const MAX_ROOMS = 200;            // ห้องที่มีคนต่ออยู่พร้อมกัน
const MAX_CLIENTS_PER_ROOM = 8;   // การเชื่อมต่อ ADB พร้อมกันต่อหนึ่งมือถือ
const MAX_PAYLOAD = 4 * 1024 * 1024;
const HIGH_WATER = 2 * 1024 * 1024;
const LIVE_HIGH = 128 * 1024;     // ช่องภาพสด: ค้างเกินนี้ให้ทิ้งภาพ (ราว 0.7 วินาทีที่ 1.5 Mbps)
const OPEN_TIMEOUT_MS = 12000;    // รอให้มือถือเปิดช่องข้อมูล
const PING_MS = 25000;

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const sign = (id) => b64u(crypto.createHmac("sha256", KEY).update("room:" + id).digest().subarray(0, 16));
const newToken = () => { const id = b64u(crypto.randomBytes(16)); return `${id}.${sign(id)}`; };
/** token ถูกต้องเมื่อ relay นี้เป็นผู้ออก (ตรวจด้วย HMAC จึงไม่ต้องเก็บรายการห้อง และใช้ต่อได้หลัง relay เริ่มใหม่) */
function roomOf(token) {
  const m = /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{22})$/.exec(token || "");
  if (!m) return null;
  const a = Buffer.from(m[2]), b = Buffer.from(sign(m[1]));
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? m[1] : null;
}
const safeEq = (x, y) => { const a = Buffer.from(String(x)), b = Buffer.from(String(y)); return a.length === b.length && crypto.timingSafeEqual(a, b); };

// ---------- กันเดารหัส ----------
const fails = new Map(); // ip -> [เวลา]
// เชื่อ X-Forwarded-For เฉพาะเมื่อคำขอมาจาก proxy บนเครื่องเดียวกัน และใช้ค่าท้ายสุด (ค่าที่ proxy เติมเอง ผู้เรียกปลอมไม่ได้)
const ipOf = (req) => {
  const peer = String(req.socket.remoteAddress || "");
  const local = peer === "127.0.0.1" || peer === "::1" || peer === "::ffff:127.0.0.1";
  const xff = String(req.headers["x-forwarded-for"] || "").split(",").map((s) => s.trim()).filter(Boolean);
  return local && xff.length ? xff[xff.length - 1] : peer;
};
function locked(ip) {
  const now = Date.now();
  const list = (fails.get(ip) || []).filter((t) => now - t < 5 * 60000);
  fails.set(ip, list);
  return list.length >= 10;
}
const fail = (ip) => fails.set(ip, [...(fails.get(ip) || []), Date.now()]);
setInterval(() => { const now = Date.now(); for (const [ip, l] of fails) if (!l.some((t) => now - t < 5 * 60000)) fails.delete(ip); }, 60000).unref();

// ---------- จำกัดการออกห้องแบบไม่ใช้รหัส ----------
const minted = new Map(); // ip -> [เวลา]
function mayMint(ip) {
  const now = Date.now();
  const list = (minted.get(ip) || []).filter((t) => now - t < 3600000);
  if (list.length >= ROOMS_PER_HOUR) { minted.set(ip, list); return false; }
  list.push(now); minted.set(ip, list);
  return true;
}
setInterval(() => { const now = Date.now(); for (const [ip, l] of minted) if (!l.some((t) => now - t < 3600000)) minted.delete(ip); }, 600000).unref();

// ---------- หน้าเว็บ DroidWeb ----------
const TYPES = { html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", svg: "image/svg+xml", json: "application/json", webmanifest: "application/manifest+json", png: "image/png", ico: "image/x-icon", wasm: "application/wasm", woff2: "font/woff2" };
const pages = new Map(); // ไฟล์ -> { at, body }
async function sitePage(file) {
  const hit = pages.get(file);
  if (hit && Date.now() - hit.at < 5 * 60000) return hit.body;
  let body;
  if (/^https?:/i.test(SITE)) {
    const r = await fetch(new URL(file, SITE.endsWith("/") ? SITE : SITE + "/"), { signal: AbortSignal.timeout(15000) });
    if (!r.ok) return hit ? hit.body : null;
    body = Buffer.from(await r.arrayBuffer());
  } else {
    try { body = await fs.promises.readFile(path.join(SITE, file)); } catch { return null; }
  }
  if (pages.size > 200) pages.clear();
  pages.set(file, { at: Date.now(), body });
  return body;
}
async function serveSite(url, res) {
  let p = decodeURIComponent(url.pathname);
  if (PREFIX && (p === PREFIX || p.startsWith(PREFIX + "/"))) p = p.slice(PREFIX.length);
  const file = p.replace(/^\/+/, "") || "index.html";
  if (!/^[\w.\-/]+$/.test(file) || file.includes("..")) return false;
  const body = await sitePage(file).catch(() => null);
  if (!body) return false;
  const ext = file.split(".").pop().toLowerCase();
  res.writeHead(200, { "content-type": TYPES[ext] || "application/octet-stream", "cache-control": file.startsWith("assets/") ? "public, max-age=604800" : "no-cache" }).end(body);
  return true;
}

// ---------- ห้อง ----------
/** id -> { device: ws|null, name, watchers:Set<ws>, pending: Map<conn,{client,timer,queue}>, pairs: number } */
const rooms = new Map();
function room(id, create) {
  let r = rooms.get(id);
  if (!r && create) {
    if (rooms.size >= MAX_ROOMS) return null;
    r = { device: null, name: "", watchers: new Set(), pending: new Map(), pairs: 0 };
    rooms.set(id, r);
  }
  return r;
}
function gc(id) {
  const r = rooms.get(id);
  if (r && !r.device && !r.watchers.size && !r.pending.size && !r.pairs) rooms.delete(id);
}
const send = (ws, obj) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); };
const presence = (r) => { for (const w of r.watchers) send(w, { type: "device", online: !!r.device, name: r.name }); };

/** ส่งต่อข้อมูลสองทางระหว่าง a กับ b พร้อมชะลอฝั่งที่ส่งเร็วเกินอีกฝั่งรับทัน */
function pipe(a, b, done, live) {
  const one = (src, dst) => {
    src.on("message", (data, isBinary) => {
      if (dst.readyState !== 1) return;
      dst.send(data, { binary: isBinary });
      if (dst.bufferedAmount > HIGH_WATER) {
        src.pause();
        const t = setInterval(() => {
          if (dst.readyState !== 1 || dst.bufferedAmount < HIGH_WATER / 4) { clearInterval(t); if (src.readyState === 1) src.resume(); }
        }, 20);
      }
    });
  };
  one(a, b); if (live) liveFrames(b, a); else one(b, a);
  let closed = false;
  const end = () => { if (closed) return; closed = true; try { a.close(); } catch {} try { b.close(); } catch {} done(); };
  a.on("close", end); b.on("close", end); a.on("error", end); b.on("error", end);
}

/** ภาพสดจากมือถือ -> เบราว์เซอร์: ไม่ชะลอ แต่ทิ้งเฟรมที่ส่งไม่ทัน
 *  เฟรมวิดีโอ = [1 คีย์เฟรม | 0 ต่อเนื่อง][เวลา 8 ไบต์][ข้อมูล] ; รูป JPEG ขึ้นต้นด้วย 0xFF และแสดงได้ด้วยตัวเอง
 *  ทุกเฟรมที่ทิ้งแจ้งมือถือด้วย {t:"drop"} ให้ลดอัตราและส่งคีย์เฟรมใหม่ */
function liveFrames(phone, web) {
  let skip = false;
  phone.on("message", (data, isBinary) => {
    if (web.readyState !== 1) return;
    if (!isBinary || !data.length) { web.send(data, { binary: isBinary }); return; }
    const video = data[0] <= 1 && data.length > 9;
    if (web.bufferedAmount > LIVE_HIGH || (video && skip && data[0] === 0)) {
      if (video) skip = true;
      send(phone, video ? { t: "drop", ts: Number(data.readBigUInt64BE(1)) } : { t: "drop" });
      return;
    }
    skip = false;
    web.send(data, { binary: true });
  });
}

// ---------- HTTP ----------
const cors = { "access-control-allow-origin": "*", "cache-control": "no-store", "content-type": "application/json; charset=utf-8" };
const last = (pathname) => pathname.replace(/\/+$/, "").split("/").pop();
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const what = last(url.pathname);
  if (req.method === "OPTIONS") { res.writeHead(204, { ...cors, "access-control-allow-headers": "*" }).end(); return; }
  if (what === "health") { res.writeHead(200, cors).end(JSON.stringify({ app: "droidweb-relay", version: VERSION, open: OPEN })); return; }
  if (what === "new") {
    const ip = ipOf(req);
    if (locked(ip)) { res.writeHead(429, cors).end(JSON.stringify({ error: "ลองผิดหลายครั้งเกินไป รอ 5 นาที" })); return; }
    const given = String(req.headers["x-relay-key"] || url.searchParams.get("key") || "");
    if (!given && OPEN) {
      if (!mayMint(ip)) { res.writeHead(429, cors).end(JSON.stringify({ error: "ออก QR ใหม่บ่อยเกินไป ลองอีกครั้งในหนึ่งชั่วโมง" })); return; }
      res.writeHead(200, cors).end(JSON.stringify({ room: newToken() }));
      return;
    }
    if (!safeEq(given, KEY)) { fail(ip); res.writeHead(401, cors).end(JSON.stringify({ error: "รหัส relay ไม่ถูกต้อง" })); return; }
    res.writeHead(200, cors).end(JSON.stringify({ room: newToken() }));
    return;
  }
  const notFound = () => res.writeHead(404, cors).end(JSON.stringify({ error: "not found" }));
  if (req.method !== "GET") return notFound();
  serveSite(url, res).then((ok) => { if (!ok) notFound(); }, notFound);
});

// ---------- WebSocket ----------
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD, perMessageDeflate: false,
  closeTimeout: 10 * 60000 });   // ปิดช่องแล้วยังต้องส่งท้ายไฟล์ที่ค้างให้หมดก่อน เน็ตช้าอาจใช้หลายนาที
server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, "http://x");
  const what = last(url.pathname);
  const ip = ipOf(req);
  const deny = (code, text) => { socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
  if (!["watch", "device", "client", "data"].includes(what)) return deny(404, "Not Found");
  if (locked(ip)) return deny(429, "Too Many Requests");
  const id = roomOf(url.searchParams.get("room"));
  if (!id) { fail(ip); return deny(401, "Unauthorized"); }
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.missed = 0;
    ws.patience = what === "client" || what === "data" ? 4 : 1;
    ws.on("pong", () => (ws.missed = 0));
    ws.on("message", () => (ws.missed = 0));
    ws.on("error", () => {});
    handlers[what](ws, id, url);
  });
});

const handlers = {
  watch(ws, id) {
    const r = room(id, true);
    if (!r) return ws.close(1013, "relay full");
    r.watchers.add(ws);
    send(ws, { type: "device", online: !!r.device, name: r.name });
    ws.on("close", () => { r.watchers.delete(ws); gc(id); });
  },
  device(ws, id, url) {
    const r = room(id, true);
    if (!r) return ws.close(1013, "relay full");
    if (r.device) try { r.device.close(4000, "replaced"); } catch {}
    r.device = ws;
    r.name = String(url.searchParams.get("name") || "Android").slice(0, 60);
    presence(r);
    console.log(`device online: ${r.name}`);
    ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      let m; try { m = JSON.parse(String(data)); } catch { return; }
      // มือถือแจ้งว่าเปิดการเชื่อมต่อ ADB ในเครื่องไม่ได้ (เช่น ยังไม่ได้เปิด ADB ผ่าน Wi-Fi)
      if (m.type === "error" && r.pending.has(m.conn)) {
        const p = r.pending.get(m.conn);
        clearTimeout(p.timer); r.pending.delete(m.conn);
        p.client.close(4001, String(m.message || "device error").slice(0, 100));
      }
    });
    ws.on("close", () => {
      if (r.device !== ws) return;
      r.device = null; presence(r); gc(id);
      console.log(`device offline: ${r.name}`);
    });
  },
  client(ws, id, url) {
    const r = room(id, false);
    if (!r || !r.device) return ws.close(4002, "device offline");
    if (r.pending.size + r.pairs >= MAX_CLIENTS_PER_ROOM) return ws.close(1013, "too many connections");
    const conn = b64u(crypto.randomBytes(9));
    const p = { client: ws, live: url.searchParams.get("live") === "1", queue: [], timer: setTimeout(() => { r.pending.delete(conn); ws.close(4003, "device did not answer"); gc(id); }, OPEN_TIMEOUT_MS) };
    r.pending.set(conn, p);
    // เก็บข้อมูลที่เบราว์เซอร์ส่งมาก่อนมือถือพร้อม (แพ็กเก็ต CNXN ของ ADB)
    p.onMessage = (data, isBinary) => p.queue.push([data, isBinary]);
    ws.on("message", p.onMessage);
    ws.on("close", () => { if (r.pending.get(conn) === p) { clearTimeout(p.timer); r.pending.delete(conn); gc(id); } });
    send(r.device, { type: "open", conn });
  },
  data(ws, id, url) {
    const r = room(id, false);
    const conn = url.searchParams.get("conn");
    const p = r && r.pending.get(conn);
    if (!p) return ws.close(4004, "unknown connection");
    clearTimeout(p.timer); r.pending.delete(conn);
    p.client.off("message", p.onMessage);
    for (const [data, isBinary] of p.queue) ws.send(data, { binary: isBinary });
    r.pairs++;
    pipe(p.client, ws, () => { r.pairs--; gc(id); }, p.live);
  },
};

// ตัดการเชื่อมต่อที่ตายแล้ว และกัน proxy ตัดเพราะเงียบนาน
// ping ต่อท้ายข้อมูลที่ค้างอยู่ บนเน็ตช้าจึงตอบช้ามากทั้งที่ยังส่งไฟล์อยู่: ถ้าของค้างยังขยับ ถือว่ายังมีชีวิต
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.readyState !== 1) continue;   // กำลังปิด: closeTimeout ดูแลเอง
    const left = ws.bufferedAmount;
    if (left && left !== ws.left) ws.missed = 0;
    ws.left = left;
    if (ws.missed >= ws.patience) { ws.terminate(); continue; }
    ws.missed++;
    try { ws.ping(); } catch {}
  }
}, PING_MS).unref();

server.listen(PORT, HOST, () => console.log(`DroidWeb relay v${VERSION} ฟังที่ http://${HOST}:${PORT}`));
