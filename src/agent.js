// โหมดง่าย: ควบคุมมือถือผ่านแอป DroidWeb Helper โดยตรง (ไม่ใช้ ADB จึงไม่ต้องเปิดตัวเลือกสำหรับนักพัฒนา)
// แต่ละคำขอ = WebSocket หนึ่งเส้นผ่าน relay: ส่ง JSON {op,...} แล้วรับผลเป็น JSON และ/หรือข้อมูล binary
// AgentDevice มีหน้าตาเหมือน Device ใน adb.js เพื่อให้หน้าต่าง ๆ ใช้ร่วมกันได้ (sh ทำงานด้วยสิทธิ์ของแอป ไม่ใช่สิทธิ์ adb)

import { openLan, lanPermission, LAN_OPS } from "./lan.js";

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
    const read = LAN_OPS.has(req.op);
    if (this.lan && (read || (this.lanBoot && req.op !== "input"))) {
      try { return Object.assign(await openLan(this.lan, this.room, req, read ? {} : { wait: 5000, boot: this.lanBoot }), { lan: true }); }
      catch { this._lanLost(); }
    }
    return this._openRelay(req);
  }
  _setLan(addr, why = null) {
    if (this.lan === addr && this.lanWhy === why) return;
    const moved = this.lan !== addr;
    this.lan = addr; this.lanWhy = why;
    this.onLan?.();
    if (moved && addr) this._scrMove?.();   // กำลังดูหน้าจออยู่: ย้ายภาพมาทางตรงด้วย
  }
  _lanLost() { if (this.lan) this._setLan(null, "search"); this.lanBoot = null; this.checkLan(); }

  /** ตรวจเครือข่ายทันที (เรียกเองเมื่อเน็ตเปลี่ยน กลับมาที่แท็บ หรือผู้ใช้กดป้ายสถานะ) */
  checkLan() { this._lanFails = 0; this._lanCheck?.(); }

  /** เฝ้าดูตลอดการเชื่อมต่อว่า PC กับมือถือถึงกันตรง ๆ ได้ไหม: ได้ = สลับไปทางตรง, หลุด = กลับไป relay แล้วหาใหม่
   *  lanWhy: null = ต่อตรงอยู่ | search | old (แอปเก่า) | unsupported | blocked (เบราว์เซอร์ไม่อนุญาต) | phone (มือถือไม่ได้ต่อ Wi-Fi) | apart (หากันไม่เจอ) */
  startLan(info, inApp) {
    this.lan = null;
    if (!info.lanPort) { this.lanWhy = "old"; return; }
    if (!globalThis.crypto?.subtle) { this.lanWhy = "unsupported"; return; }
    this.lanWhy = "search";
    this._lanFails = 0;
    const ping = async (a, wait) => {
      const c = await openLan(a, this.room, { op: "ping" }, { wait }), m = await c.next();
      c.ws.close();
      if (!m) throw new Error("no");   // ถอดรหัสได้ = เป็นมือถือเครื่องนี้แน่นอน (แอป 0.1.27 ตอบว่าไม่รู้จัก ping แต่ก็นับว่าถึงกัน)
      return { a, boot: m.boot || null };
    };
    let busy = false, again = false, timer = 0, fresh = info, seen = "", missed = 0;
    const look = async () => {
      if (this.lan) {
        const a = this.lan, r = await ping(a, 3000).catch(() => null);
        if (this.lan !== a) return;
        if (r) { missed = 0; this.lanBoot = r.boot; return; }
        if (++missed < 2) return;       // พลาดครั้งเดียวอาจแค่กำลังส่งไฟล์ใหญ่
        missed = 0; this.lanBoot = null;
        this._setLan(null, "search");
      }
      const i = fresh || await this.info().catch(() => null);   // ที่อยู่ล่าสุดของมือถือ (ผ่าน relay)
      fresh = null;
      if (!i || this._closed) return;
      const list = inApp ? ["127.0.0.1:" + i.lanPort] : i.lan || [];
      if (list.join() !== seen) { seen = list.join(); this._lanFails = 0; }
      if (!list.length) return this._setLan(null, "phone");
      const perm = inApp ? "granted" : await lanPermission();
      if (perm === "denied") return this._setLan(null, "blocked");
      if (perm === "prompt" && this._lanFails >= 2) return;     // ไม่ถามผู้ใช้ซ้ำ ๆ จนกว่าเครือข่ายจะเปลี่ยน
      const r = await Promise.any(list.map((a) => ping(a, perm === "prompt" ? 60000 : 4000))).catch(() => null);
      if (this._closed) return;
      if (r) { this._lanFails = 0; missed = 0; this.lanBoot = r.boot; this._setLan(r.a); }
      else { this._lanFails++; this._setLan(null, (await lanPermission()) === "denied" ? "blocked" : "apart"); }
    };
    this._lanCheck = async () => {
      if (this._closed) return;
      if (busy) { again = true; return; }
      busy = true; clearTimeout(timer);
      try { if (!document.hidden) await look(); } catch {}
      busy = false;
      if (this._closed) return;
      const soon = again || missed; again = false;
      timer = setTimeout(this._lanCheck, soon ? 1000 : this.lan ? 15000 : Math.min(15000 * 2 ** this._lanFails, 60000));
    };
    const stop = (this._lanStop = new AbortController()), on = { signal: stop.signal };
    stop.signal.addEventListener("abort", () => clearTimeout(timer));
    const now = () => this.checkLan();
    globalThis.addEventListener?.("online", now, on);
    navigator.connection?.addEventListener?.("change", now, on);
    document.addEventListener?.("visibilitychange", () => { if (!document.hidden) now(); }, on);
    this._lanCheck();
  }

  /** ผ่าน relay; คืน { ws, next() } โดย next() ให้ข้อความถัดไป (object จาก JSON หรือ Uint8Array) หรือ null เมื่อปิด */
  _openRelay(req, live) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsBase(this.base) + "/client?room=" + encodeURIComponent(this.room) + (live ? "&live=1" : ""));   // live: relay ใช้คิวเล็ก ทิ้งภาพที่ค้างได้
      ws.binaryType = "arraybuffer";
      const queue = [];
      let waiter = null, closed = false, opened = false;
      const wake = () => { if (waiter) { const w = waiter; waiter = null; w(); } };
      ws.onmessage = (e) => { queue.push(typeof e.data === "string" ? JSON.parse(e.data) : new Uint8Array(e.data)); wake(); };
      const ended = (e) => {
        closed = true; wake(); clearTimeout(slow);
        if (!opened) reject(new Error(e.code === 4002 ? "มือถือไม่ได้ออนไลน์อยู่ — เปิดแอป DroidWeb Helper บนมือถือ" : "ต่อ relay ไม่ได้"));
      };
      ws.onclose = ended;
      // ต่อไม่ติดต้องรู้ผลเสมอ ไม่งั้นการต่อใหม่อัตโนมัติจะรอค้าง: เน็ตเงียบหายไม่แจ้งอะไรเลย และบางระบบแจ้งแค่ error ไม่ตามด้วย close
      ws.onerror = () => { if (!opened) setTimeout(ended, 100, {}); };
      const slow = setTimeout(() => { if (!opened) { ended({}); try { ws.close(); } catch {} } }, 10000);
      ws.onopen = () => {
        if (closed) return ws.close();
        opened = true; clearTimeout(slow);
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
      if (!m && c.lan) { this._lanLost(); if (LAN_OPS.has(op)) return this.call(op, args); }   // ทางตรงหลุดกลางคัน: งานอ่านขอใหม่ผ่าน relay ; งานแก้ไขไม่ทำซ้ำ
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
        if (!m && c.lan) { this._lanLost(); if (LAN_OPS.has(req.op)) return this._bytes(req, onProgress); }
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

  /** เปิดช่องภาพหน้าจอ: ทาง Wi-Fi ถ้าทำได้ (ขออนุญาตบนมือถือก่อน) ไม่งั้นผ่าน relay ; resume = ต่อใหม่เอง ห้ามเด้งถามผู้ใช้ */
  async _openScreen(codec, resume) {
    const req = { op: "screen", codec, resume };
    const start = async (c) => {
      const first = await c.next();
      if (first && !(first instanceof Uint8Array) && first.ok) return Object.assign(c, { first });
      try { c.ws.close(); } catch {}
      return { error: first?.error || "มือถือไม่ตอบ" };
    };
    if (this.lan) {
      const addr = this.lan, viaLan = async () => { try { return Object.assign(await start(await openLan(addr, this.room, req)), { lan: addr }); } catch { return { error: "lan" }; } };
      let c = await viaLan();
      if (c.error === "not_on_lan" && !resume) {
        const ask = await this.call("screenask").catch((e) => { if (/unknown op/.test(e.message)) return null; throw e; });   // แอปรุ่นเก่าไม่มีคำสั่งนี้
        if (ask) c = await viaLan();
      }
      if (!c.error) return c;
    }
    const pace = !!this.sysinfo?.pace;   // แอปรุ่นที่ปรับภาพตาม ack ได้
    const c = await start(await this._openRelay(pace ? { ...req, ack: true } : req, pace));
    if (c.error) throw Object.assign(new Error(explain(c.error)), { code: c.error });
    return c;
  }

  /** ภาพหน้าจอสดผ่านแอป (ผู้ใช้กด “เริ่มเลย” บนมือถือครั้งแรก) ; สลับเส้นทาง ต่อใหม่เมื่อหลุด และเปลี่ยนแบบภาพให้เองระหว่างดู
   *  on = { start(info), video(Uint8Array), jpeg(Uint8Array), error(ข้อความ), wait(), end(เหตุผล) } ; คืน { stop(), plain() } */
  async screen(on, codec) {
    let cur = null, gen = 0, stopped = false, short = 0;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const run = async (resume) => {
      const g = ++gen, c = await this._openScreen(codec, resume);
      if (stopped || g !== gen) { try { c.ws.close(); } catch {} return; }
      const old = cur; cur = c;
      try { old?.ws.close(); } catch {}
      this._scr = { c, n: 0 };
      on.start({ ...c.first, lan: !!c.lan });
      watch(c, g);
    };
    const watch = (c, g) => {
      const born = performance.now(), put = c.first.codec === "h264" ? on.video : on.jpeg;
      let seen = born, done = false;
      const finish = async (why) => {
        if (done) return;
        done = true; clearInterval(dog);
        try { c.ws.close(); } catch {}
        if (this._scr?.c === c) this._scr = null;
        if (stopped || g !== gen) return;
        if (why === "stopped" || why === "taken" || !c.first.live) return on.end(why);
        if (!why) {
          if (c.lan) this._lanLost();
          if (performance.now() - born > 5000) short = 0; else if (++short >= 3) codec = undefined;   // วิดีโอล้มซ้ำ ๆ: เปลี่ยนเป็นส่งทีละรูป
        }
        on.wait?.();
        for (let i = 0; i < 7; i++) {
          await sleep(why === "again" && !i ? 200 : Math.min(500 * 2 ** i, 5000));
          if (stopped || (gen !== g && cur !== c)) return;
          try { await run(true); return; } catch (e) { if (e.code === "screen_stopped") return on.end("stopped"); }
        }
        if (!stopped) on.end("lost");
      };
      // มือถือส่งอะไรมาอย่างน้อยทุก 1 วินาที เงียบนานกว่านี้ = เครือข่ายหลุดแบบไม่มีใครบอก
      const dog = setInterval(() => { if (c.first.live && performance.now() - seen > (c.lan ? 4000 : 10000)) finish(); }, 1000);
      (async () => {
        for (;;) {
          const m = await c.next();
          if (!m || done) break;
          seen = performance.now();
          if (g !== gen && cur !== c) break;
          if (m instanceof Uint8Array) {
            // บอกมือถือทันทีว่าภาพถึงแล้ว มือถือใช้วัดความล่าช้าจริงแล้วปรับความละเอียดตาม
            if (c.first.ack && c.ws.readyState === 1) c.ws.send(JSON.stringify(put === on.video ? { t: "ack", ts: Number(new DataView(m.buffer, m.byteOffset).getBigUint64(1)) } : { t: "ack" }));
            put(m);
          }
          else if (m.lag !== undefined) on.lag?.(m.lag);
          else if (m.again) return finish("again");
          else if (m.end) return finish(m.end);
          else if (m.ok === false) on.error(explain(m.error));
        }
        finish();
      })();
    };
    const again = () => { if (cur && !stopped) run(true).catch(() => {}); };
    this._scrMove = () => { if (cur?.first.live && !cur.lan) again(); };
    await run();
    return {
      plain: () => { if (codec) { codec = undefined; again(); } },   // เบราว์เซอร์ถอดวิดีโอไม่ได้จริง ๆ
      stop: () => { stopped = true; this._scr = this._scrMove = null; try { cur?.ws.close(); } catch {} },
    };
  }

  /** แตะ/ปัด/ปุ่ม: {t:"tap"|"long"|"swipe"|"key", x, y, x2, y2, ms, k} พิกัดเป็นพิกเซลจริงของจอมือถือ */
  async input(a) {
    const s = this._scr;
    if (!s?.c.first.live) return this.call("input", a);
    if (!s.c.lan) { if (s.c.ws.readyState === 1) s.c.ws.send(JSON.stringify(a)); return; }   // ไปกับช่องภาพที่เปิดอยู่แล้ว ไม่ต้องต่อใหม่ทุกครั้ง
    const go = async () => {
      let c;
      try { c = await openLan(s.c.lan, this.room, { op: "input", ...a, sid: s.c.first.sid, n: ++s.n }); } catch { return this.checkLan(); }
      const m = await c.next();
      c.ws.close();
      if (m && !m.ok && m.error !== "not_on_lan") throw new Error(explain(m.error));
    };
    return (s.chain = (s.chain || Promise.resolve()).catch(() => {}).then(go));   // ส่งตามลำดับ
  }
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
    if (this.lan && this.lanBoot) {
      const r = await this._pushLan(path, file, onProgress);
      if (r) return;
      this._lanLost();   // ทางตรงหลุด: ส่งใหม่ทั้งไฟล์ผ่าน relay
    }
    const c = await this._openRelay({ op: "write", path });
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

  /** ส่งไฟล์ตรงใน Wi-Fi ทีละ 1 MB ; คืน false ถ้าทางตรงหลุด, โยน error ถ้ามือถือเขียนไฟล์ไม่ได้ */
  async _pushLan(path, file, onProgress) {
    const addr = this.lan, boot = this.lanBoot, up = crypto.randomUUID(), CHUNK = 1024 * 1024;
    let c;
    try { c = await openLan(addr, this.room, { op: "write", path, up }, { wait: 5000, boot }); } catch { return false; }
    try {
      const first = await c.next();
      if (!first) return false;
      if (first.ok === false) { if (first.error === "not_on_lan") return false; throw new Error(explain(first.error)); }
      const last = c.next();   // ผลสุดท้าย หรือข้อผิดพลาดระหว่างเขียน
      for (let off = 0; ; off += CHUNK) {
        const end = off + CHUNK >= file.size, data = new Uint8Array(await file.slice(off, off + CHUNK).arrayBuffer());
        let m = null;
        try { const k = await openLan(addr, this.room, { op: "chunk", up, end }, { wait: 30000, boot, data }); m = await k.next(); k.ws.close(); } catch {}
        if (!m?.ok) {
          const e = await Promise.race([last, new Promise((r) => setTimeout(() => r(null), 500))]);
          if (e && e.ok === false) throw new Error(explain(e.error));
          return false;
        }
        onProgress?.(Math.min(off + CHUNK, file.size), file.size);
        if (end) break;
      }
      const r = await last;
      if (!r) return false;
      if (!r.ok) throw new Error(explain(r.error));
      return true;
    } finally { try { c.ws.close(); } catch {} }
  }

  async close() { this._closed = true; this._lanStop?.abort(); this._done(); }
}

function explain(code) {
  return {
    not_on_lan: "การเชื่อมต่อเปลี่ยนไป — กดดูหน้าจอใหม่อีกครั้ง",
    screen_stopped: "หยุดแชร์หน้าจอแล้ว",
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
