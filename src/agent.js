// โหมดง่าย: ควบคุมมือถือผ่านแอป DroidWeb Helper โดยตรง (ไม่ใช้ ADB จึงไม่ต้องเปิดตัวเลือกสำหรับนักพัฒนา)
// แต่ละคำขอ = WebSocket หนึ่งเส้นผ่าน relay: ส่ง JSON {op,...} แล้วรับผลเป็น JSON และ/หรือข้อมูล binary
// AgentDevice มีหน้าตาเหมือน Device ใน adb.js เพื่อให้หน้าต่าง ๆ ใช้ร่วมกันได้ (sh ทำงานด้วยสิทธิ์ของแอป ไม่ใช่สิทธิ์ adb)

import { openLan, LAN_OPS } from "./lan.js";

const wsBase = (base) => base.replace(/^http/i, "ws");

export class AgentDevice {
  constructor(base, room, name) {
    this.base = base;
    this.room = room;
    this.name = name || "Android";
    this.agent = true;
    this.serial = "app:" + this.name;
    let done;
    // ให้โค้ดเดิมที่อ้าง dev.adb.disconnected / dev.adb.serial ใช้ได้
    this.adb = { serial: this.serial, disconnected: new Promise((r) => (done = r)), close: async () => done() };
    this._done = done;
  }

  /** เปิดคำขอหนึ่งรายการ: ตรงใน Wi-Fi ถ้าทำได้ ไม่งั้นผ่าน relay */
  async _open(req) {
    if (this.lan && LAN_OPS.has(req.op)) {
      try { return Object.assign(await openLan(this.lan, this.room, req), { lan: true }); }
      catch { this._lanLost(); }
    }
    return this._openRelay(req);
  }
  _setLan(addr) { if (this.lan !== addr) { this.lan = addr; this.onLan?.(); } }
  _lanLost() { this._setLan(null); this._lanTries = 0; }

  /** หาทางตรงในวงเดียวกันอยู่เบื้องหลัง (ครั้งแรกเบราว์เซอร์อาจถามอนุญาต) หลุดแล้วหาใหม่ ไม่เจอหลายครั้งก็เลิก */
  startLan(info, inApp) {
    const probe = async (i) => {
      const list = inApp ? (i.lanPort ? ["127.0.0.1:" + i.lanPort] : []) : i.lan || [];
      const addr = await Promise.any(list.map(async (a) => {
        const c = await openLan(a, this.room, { op: "info" }, 60000), m = await c.next();
        c.ws.close();
        if (!m?.ok) throw new Error("no");
        return a;
      })).catch(() => null);
      if (addr && !this._closed) this._setLan(addr);
    };
    if (!info.lanPort || !globalThis.crypto?.subtle) return;
    this._lanTries = 0;
    let busy = true;
    probe(info).finally(() => (busy = false));
    this._lanTimer = setInterval(async () => {
      if (busy || this.lan || document.hidden || this._lanTries >= 5) return;
      busy = true; this._lanTries++;
      try { await probe(await this.info()); } catch {} finally { busy = false; }
    }, 20000);
  }

  /** ผ่าน relay; คืน { ws, next() } โดย next() ให้ข้อความถัดไป (object จาก JSON หรือ Uint8Array) หรือ null เมื่อปิด */
  _openRelay(req) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsBase(this.base) + "/client?room=" + encodeURIComponent(this.room));
      ws.binaryType = "arraybuffer";
      const queue = [];
      let waiter = null, closed = false, opened = false;
      const wake = () => { if (waiter) { const w = waiter; waiter = null; w(); } };
      ws.onmessage = (e) => { queue.push(typeof e.data === "string" ? JSON.parse(e.data) : new Uint8Array(e.data)); wake(); };
      ws.onclose = (e) => {
        closed = true; wake();
        if (!opened) reject(new Error(e.code === 4002 ? "มือถือไม่ได้ออนไลน์อยู่ — เปิดแอป DroidWeb Helper บนมือถือ" : "ต่อ relay ไม่ได้"));
      };
      ws.onerror = () => {};
      ws.onopen = () => {
        opened = true;
        ws.send(JSON.stringify(req));
        resolve({
          ws,
          async next() {
            while (!queue.length) { if (closed) return null; await new Promise((r) => (waiter = r)); }
            return queue.shift();
          },
        });
      };
    });
  }

  /** คำขอที่ตอบเป็น JSON ก้อนเดียว */
  async call(op, args = {}) {
    const c = await this._open({ op, ...args });
    try {
      const m = await c.next();
      if (!m && c.lan) { this._lanLost(); return this.call(op, args); }   // ทางตรงหลุดกลางคัน: ขอใหม่ผ่าน relay
      if (!m || m instanceof Uint8Array) throw new Error("มือถือไม่ตอบ");
      if (!m.ok) throw new Error(explain(m.error));
      return m;
    } finally { try { c.ws.close(); } catch {} }
  }

  /** คำขอที่ตอบเป็นข้อมูล binary หลายก้อน ปิดท้ายด้วย JSON */
  async _bytes(req, onProgress) {
    const c = await this._open(req);
    const parts = [];
    let total = 0;
    try {
      for (;;) {
        const m = await c.next();
        if (!m && c.lan) { this._lanLost(); return this._bytes(req, onProgress); }
        if (!m) throw new Error("การเชื่อมต่อหลุดระหว่างรับข้อมูล");
        if (m instanceof Uint8Array) { parts.push(m); total += m.length; onProgress?.(total); continue; }
        if (m.ok === false) throw new Error(explain(m.error));
        if (m.done) break;
      }
    } finally { try { c.ws.close(); } catch {} }
    const out = new Uint8Array(total);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }

  async exec(cmd) { return this._bytes({ op: "sh", cmd }); }
  async sh(cmd) { return new TextDecoder().decode(await this.exec(cmd + " 2>&1")); }
  async spawn() { throw new Error("คำสั่งแบบต่อเนื่องต้องใช้โหมดขั้นสูง (ADB)"); }
  async getProp(k) { return (await this.sh("getprop " + k)).trim(); }
  async info() { return this.call("info"); }

  /** ภาพหน้าจอสดผ่านแอป (ผู้ใช้กด “เริ่มเลย” บนมือถือครั้งแรก): onFrame(Uint8Array JPEG); คืน { info:{w,h,touch}, stop() } */
  async screen(onFrame, onEnd) {
    const c = await this._open({ op: "screen" });
    const first = await c.next();
    if (!first || first instanceof Uint8Array || !first.ok) { try { c.ws.close(); } catch {} throw new Error(explain(first?.error || "มือถือไม่ตอบ")); }
    (async () => { for (;;) { const m = await c.next(); if (!m) break; if (m instanceof Uint8Array) onFrame(m); } onEnd?.(); })();
    return { info: first, stop: () => { try { c.ws.close(); } catch {} } };
  }

  /** แตะ/ปัด/ปุ่ม: {t:"tap"|"long"|"swipe"|"key", x, y, x2, y2, ms, k} พิกัดเป็นพิกเซลจริงของจอมือถือ */
  async input(a) { return this.call("input", a); }
  async apps(all) { return (await this.call("apps", { all: !!all })).apps; }
  async icons(all) { return (await this.call("icons", { all: !!all })).icons; }
  async rm(path) { await this.call("rm", { path }); }
  async mkdir(path) { await this.call("mkdir", { path }); }
  async pull(path, onProgress) { return this._bytes({ op: "read", path }, onProgress); }
  /** อ่านเฉพาะช่วงของไฟล์ (แอปรุ่นที่รายงาน range ใน info เท่านั้น) */
  async pullRange(path, off, len) { return this._bytes({ op: "read", path, off, len }); }

  /** รูปแบบเดียวกับ adb sync: type 4 = โฟลเดอร์, 8 = ไฟล์ */
  async readdir(path) {
    const r = await this.call("ls", { path });
    return r.entries.map((e) => ({ name: e.name, type: e.dir ? 4 : 8, size: e.size, mtime: Math.floor(e.mtime / 1000) }));
  }

  async push(path, file, onProgress) {
    const c = await this._open({ op: "write", path });
    try {
      const first = await c.next();
      if (!first || first.ok === false) throw new Error(explain(first?.error));
      const CHUNK = 256 * 1024;
      for (let off = 0; off < file.size; off += CHUNK) {
        c.ws.send(await file.slice(off, off + CHUNK).arrayBuffer());
        while (c.ws.bufferedAmount > 4 * CHUNK) await new Promise((r) => setTimeout(r, 20)); // รอให้เครือข่ายส่งทัน
        if (c.ws.readyState !== 1) throw new Error("การเชื่อมต่อหลุดระหว่างส่งไฟล์");
        onProgress?.(Math.min(off + CHUNK, file.size), file.size);
      }
      c.ws.send(JSON.stringify({ end: true }));
      const r = await c.next();
      if (!r || !r.ok) throw new Error(explain(r?.error));
    } finally { try { c.ws.close(); } catch {} }
  }

  async close() { this._closed = true; clearInterval(this._lanTimer); this._done(); }
}

function explain(code) {
  return {
    need_storage: "มือถือยังไม่ได้อนุญาตให้แอปเข้าถึงไฟล์ — เปิดแอป DroidWeb Helper แล้วกด “อนุญาตการเข้าถึงไฟล์”",
    web_only: "มือถือเครื่องนี้เชื่อมผ่านเบราว์เซอร์ จึงทำส่วนนี้ไม่ได้ — ติดตั้งแอป DroidWeb Helper บนมือถือเพื่อใช้ครบทุกอย่าง",
    not_found: "ไม่พบไฟล์หรือโฟลเดอร์นี้",
    denied: "Android ไม่อนุญาตให้แอปเข้าถึงตำแหน่งนี้",
    exists: "มีชื่อนี้อยู่แล้วที่ปลายทาง",
    screen_denied: "บนมือถือกด “ยกเลิก” ที่หน้าต่างแชร์หน้าจอ — กดดูหน้าจอใหม่แล้วกด “เริ่มเลย” บนมือถือ",
    screen_timeout: "มือถือยังไม่ได้กด “เริ่มเลย” ภายใน 1 นาที — ดูที่แจ้งเตือนบนมือถือ แล้วลองใหม่",
    need_touch: "ยังไม่ได้อนุญาตให้ PC แตะหน้าจอ — เปิดแอป DroidWeb Helper แล้วกด “อนุญาตให้ PC แตะหน้าจอ”",
    "unknown op: screen": "แอป DroidWeb Helper บนมือถือเป็นรุ่นเก่า — เปิดแอปแล้วกดอัปเดต",
    "unknown op: input": "แอป DroidWeb Helper บนมือถือเป็นรุ่นเก่า — เปิดแอปแล้วกดอัปเดต",
  }[code] || String(code || "มือถือตอบกลับผิดพลาด");
}

/** ลองถามแอปว่ารองรับโหมดง่ายหรือไม่ (แอปรุ่นเก่าจะปิดการเชื่อมต่อทันที) */
export async function connectAgent(base, room, name) {
  const dev = new AgentDevice(base, room, name);
  const info = await dev.info().catch((e) => { throw new Error(/ไม่ตอบ/.test(e.message) ? "แอปบนมือถือเป็นรุ่นเก่า — อัปเดต DroidWeb Helper ก่อน" : e.message); });
  dev.name = `${info.manufacturer} ${info.model}`.trim() || dev.name;
  dev.sysinfo = info;
  return dev;
}
