// เครื่องมือของชุดทดสอบ: relay จริง, มือถือจำลอง (Java + LiveQueue จริงของแอป) และเน็ตช้าจำลอง
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(what, f, ms = 10000) {
  const end = performance.now() + ms;
  while (performance.now() < end) { const v = await f(); if (v) return v; await sleep(20); }
  throw new Error("หมดเวลารอ: " + what);
}
export const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

export async function startRelay(port) {
  const p = spawn(process.execPath, ["server.js"], {
    cwd: path.join(ROOT, "relay"), stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, RELAY_KEY: "local-test-only-not-a-secret", RELAY_PORT: String(port), RELAY_HOST: "127.0.0.1", RELAY_OPEN: "1", RELAY_SITE: ROOT },
  });
  const url = `http://127.0.0.1:${port}`;
  await until("relay", () => fetch(url + "/health").then((r) => r.ok, () => false));
  return { url, stop: () => new Promise((r) => { p.once("exit", r); p.kill(); }) };
}

let classes = null;
function compile() {
  if (classes) return classes;
  classes = fs.mkdtempSync(path.join(os.tmpdir(), "droidweb-test-"));
  process.once("exit", () => fs.rmSync(classes, { recursive: true, force: true }));
  execFileSync("javac", ["-encoding", "UTF-8", "-d", classes,
    path.join(ROOT, "android/app/src/main/java/io/github/xarif09/droidweb/helper/LiveQueue.java"), path.join(ROOT, "test/phone/FakePhone.java")], { stdio: "inherit" });
  return classes;
}
export async function startPhone(url, room, { key = 60000, rate = 1200000 } = {}) {
  const p = spawn("java", ["-Dkey=" + key, "-Drate=" + rate, "-cp", compile(), "io.github.xarif09.droidweb.helper.FakePhone", url.replace("http", "ws"), room], { stdio: ["pipe", "pipe", "inherit"] });
  const log = [];
  p.stdout.on("data", (d) => log.push(...String(d).split(/\r?\n/).filter(Boolean)));
  await until("มือถือจำลอง", () => log.includes("ONLINE"));
  return { log, count: (w) => log.filter((x) => x.startsWith(w)).length, stop: () => new Promise((r) => { p.once("exit", r); p.kill(); }) };
}

/** เน็ตช้าจำลอง: ทุกการเชื่อมต่อแบ่งความเร็วเดียวกัน ทั้งขาไปและขากลับ และหน่วงเวลาไป-กลับ */
export async function slowNet(target, { mbps, delay = 30 }) {
  const net_ = { mbps, frozen: false };
  const port = await freePort(), to = +new URL(target).port, flows = [new Set(), new Set()], all = new Set();
  const link = (src, dst, dir) => {
    const q = [];   // รอคิวส่งออก
    let size = 0;
    const flow = { take(n) {
      if (!q.length || dst.writableLength > 65536) return 0;
      const b = q[0], cut = b.subarray(0, n);
      if (cut.length === b.length) q.shift(); else q[0] = b.subarray(n);
      size -= cut.length;
      if (size < 32768) src.resume();
      setTimeout(() => dst.destroyed || dst.write(cut), delay);
      return cut.length;
    } };
    src.on("data", (b) => { q.push(b); if ((size += b.length) > 65536) src.pause(); });
    flows[dir].add(flow);
    const end = () => { flows[dir].delete(flow); setTimeout(() => { src.destroy(); dst.destroy(); }, delay + 50); };
    src.on("error", () => {}); src.on("close", end);
  };
  const server = net.createServer((a) => {
    const b = net.connect(to, "127.0.0.1");
    a.setNoDelay(true); b.setNoDelay(true);
    all.add(a); a.on("close", () => all.delete(a));
    link(a, b, 0); link(b, a, 1);
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  let last = performance.now(), credit = [0, 0];
  const timer = setInterval(() => {
    const now = performance.now(), add = net_.mbps * 125 * (now - last);
    last = now;
    if (net_.frozen) return;
    for (const d of [0, 1]) {
      credit[d] = Math.min(credit[d] + add, Math.max(add, 3000));
      for (let moved = true; credit[d] > 0 && moved; ) {
        moved = false;
        for (const f of flows[d]) { if (credit[d] <= 0) break; const n = f.take(Math.min(1400, Math.ceil(credit[d]))); if (n) { credit[d] -= n; moved = true; } }
      }
    }
  }, 4);
  return Object.assign(net_, { url: `http://127.0.0.1:${port}`, stop: () => { clearInterval(timer); for (const s of all) s.destroy(); server.close(); } });
}

/** ดูหน้าจอด้วย src/agent.js ตัวจริง แล้ววัดความล่าช้าของทุกเฟรม และตรวจว่าไม่มีเฟรมต่อเนื่องที่ขาดช่วง */
export async function watchScreen(dev, codec = "h264") {
  const s = { lags: [], frames: 0, broken: 0, starts: 0, shown: [], ended: null };
  let seq = -1;
  const view = await dev.screen({
    start: () => { s.starts++; seq = -1; },
    video: (m) => {
      const v = new DataView(m.buffer, m.byteOffset), n = v.getUint32(9);
      if (m[0] !== 1 && n !== seq + 1) s.broken++;
      seq = n; s.frames++;
      s.lags.push(Date.now() - Number(v.getBigUint64(1)) / 1000);
    },
    jpeg: (m) => { s.frames++; s.lags.push(Date.now() - Number(new DataView(m.buffer, m.byteOffset).getBigUint64(m.length - 8))); },
    lag: (ms) => s.shown.push(ms), error: (e) => { s.error = e; }, wait: () => {}, end: (w) => { s.ended = w; },
  }, codec);
  return Object.assign(s, { stop: view.stop });
}
export function summary(lags) {
  const a = [...lags].sort((x, y) => x - y), at = (p) => Math.round(a[Math.min(a.length - 1, Math.floor(a.length * p))]);
  return { median: at(0.5), p95: at(0.95), max: at(1) };
}
