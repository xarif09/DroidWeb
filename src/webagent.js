// โหมดเว็บบนมือถือ (ไม่ติดตั้งแอป): หน้านี้ทำตัวเป็น "มือถือ" ให้ PC เห็นผ่าน relay ด้วยโปรโตคอลเดียวกับแอป (Agent.java)
// เบราว์เซอร์อ่านไฟล์ในเครื่องเองไม่ได้ จึงเห็นเฉพาะไฟล์ที่ผู้ใช้เลือกให้ ส่วนไฟล์จาก PC บันทึกผ่านการดาวน์โหลดของเบราว์เซอร์

const PHOTOS = "/sdcard/DCIM/Camera", FILES = "/sdcard/Download";
const DIRS = { "/sdcard": ["DCIM", "Download"], "/sdcard/DCIM": ["Camera"], [PHOTOS]: [], [FILES]: [] };
const clean = (p) => String(p || "").replace(/\/+/g, "/").replace(/(.)\/$/, "$1");
const isPhoto = (f) => /^(image|video)\//.test(f.type);

export class WebAgent {
  /** onChange(): มีอะไรเปลี่ยน ให้หน้าจอวาดใหม่; onFile(name, blob): ได้ไฟล์จาก PC ครบแล้ว */
  constructor(base, room, { onChange, onFile }) {
    this.base = base.replace(/^http/i, "ws");
    this.room = encodeURIComponent(room);
    this.onChange = onChange;
    this.onFile = onFile;
    this.state = "connecting";     // connecting | online | replaced
    this.seen = false;             // PC เคยติดต่อเข้ามาแล้ว
    this.shared = new Map();       // path -> File ที่ผู้ใช้เลือกให้ PC เห็น
    this.received = [];            // { name, blob } จาก PC
    this.receiving = null;         // { name, size } ที่กำลังรับ
    this.texts = [];               // ข้อความจาก PC
    this.outbox = [];              // ข้อความไป PC: { text, time }
    this.stopped = false;
    this._wake = () => { if (!document.hidden && !this.stopped && this.state === "connecting") this._connect(); };
    document.addEventListener("visibilitychange", this._wake);
    this._connect();
  }

  _set(state) { this.state = state; this.onChange(); }

  _connect() {
    clearTimeout(this.retry);
    if (this.ws && this.ws.readyState <= 1) return;
    const ws = (this.ws = new WebSocket(`${this.base}/device?room=${this.room}&name=${encodeURIComponent(deviceName().label)}`));
    ws.onopen = () => this._set("online");
    ws.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === "open" && m.conn) this._serve(m.conn);
    };
    ws.onclose = (e) => {
      if (this.stopped || this.ws !== ws) return;
      // 4000 = แอปหรือแท็บอื่นเข้ามาแทนในห้องเดียวกัน: ไม่แย่งกลับ
      if (e.code === 4000) return this._set("replaced");
      this._set("connecting");
      this.retry = setTimeout(() => this._connect(), 3000);
    };
  }

  /** ให้ PC เห็นไฟล์เหล่านี้ (รูปและวิดีโออยู่กล้อง ที่เหลืออยู่ดาวน์โหลด); ชื่อซ้ำเติมเลขต่อท้าย */
  share(files) {
    for (const f of files) {
      const dir = isPhoto(f) ? PHOTOS : FILES;
      const dot = f.name.lastIndexOf("."), stem = dot > 0 ? f.name.slice(0, dot) : f.name, ext = dot > 0 ? f.name.slice(dot) : "";
      let path = `${dir}/${f.name}`;
      for (let i = 2; this.shared.has(path); i++) path = `${dir}/${stem} (${i})${ext}`;
      this.shared.set(path, f);
    }
    this.onChange();
  }
  unshare(path) { this.shared.delete(path); this.onChange(); }
  sendText(text) { this.outbox = [{ text: text.slice(0, 20000), time: Date.now() }, ...this.outbox].slice(0, 20); this.onChange(); }

  stop() {
    this.stopped = true;
    clearTimeout(this.retry);
    document.removeEventListener("visibilitychange", this._wake);
    try { this.ws?.close(); } catch {}
  }

  /** หนึ่งคำขอจาก PC = WebSocket หนึ่งเส้น */
  _serve(conn) {
    const ws = new WebSocket(`${this.base}/data?room=${this.room}&conn=${encodeURIComponent(conn)}`);
    ws.binaryType = "arraybuffer";
    const reply = (o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
    let upload = null;
    const drop = () => { if (upload) { upload = null; this.receiving = null; this.onChange(); } };
    ws.onmessage = async (e) => {
      if (typeof e.data !== "string") {
        if (upload) { upload.parts.push(e.data); upload.size += e.data.byteLength; this.receiving = { name: upload.name, size: upload.size }; this.onChange(); }
        return;
      }
      try {
        const req = JSON.parse(e.data);
        if (upload && req.end) {
          const { name, parts } = upload;
          upload = null; this.receiving = null;
          const blob = new Blob(parts);
          this.received = [{ name, blob }, ...this.received].slice(0, 30);
          reply({ ok: true });
          this.onChange(); this.onFile(name, blob);
          return;
        }
        if (!this.seen) { this.seen = true; this.onChange(); }
        if (req.op === "write") { upload = { name: clean(req.path).split("/").pop() || "file", parts: [], size: 0 }; return reply({ ok: true }); }
        if (req.op === "read") return await this._read(ws, req, reply);
        reply(await this._answer(req));
      } catch (err) { reply({ ok: false, error: String(err?.message || err) }); }
    };
    ws.onclose = drop;
  }

  async _read(ws, req, reply) {
    const f = this.shared.get(clean(req.path));
    if (!f) return reply({ ok: false, error: "not_found" });
    reply({ ok: true, size: f.size, range: true });
    const CHUNK = 256 * 1024, start = Math.min(req.off || 0, f.size), end = req.len >= 0 ? Math.min(start + req.len, f.size) : f.size;
    for (let o = start; o < end; o += CHUNK) {
      const b = await f.slice(o, Math.min(o + CHUNK, end)).arrayBuffer();
      while (ws.readyState === 1 && ws.bufferedAmount > 4 * CHUNK) await new Promise((r) => setTimeout(r, 20));
      if (ws.readyState !== 1) return;
      ws.send(b);
    }
    reply({ done: true });
  }

  async _answer(req) {
    const path = clean(req.path);
    switch (req.op) {
      case "info": return { ok: true, web: true, ...(await webInfo()) };
      case "ls": {
        if (!DIRS[path]) return /^\/sdcard\/[^/]+$/.test(path) ? { ok: true, entries: [] } : { ok: false, error: "web_only" };
        const files = [...this.shared].filter(([p]) => p.slice(0, p.lastIndexOf("/")) === path);
        return { ok: true, entries: [...DIRS[path].map((name) => ({ name, dir: true, size: 0, mtime: Date.now() })),
          ...files.map(([p, f]) => ({ name: p.slice(p.lastIndexOf("/") + 1), dir: false, size: f.size, mtime: f.lastModified }))] };
      }
      case "find": {
        const s = String(req.q || "").toLowerCase();
        return { ok: true, more: false, entries: [...this.shared].filter(([p]) => p.startsWith(path) && p.slice(p.lastIndexOf("/") + 1).toLowerCase().includes(s))
          .map(([p, f]) => ({ name: p.slice(p.lastIndexOf("/") + 1), parent: p.slice(0, p.lastIndexOf("/")), dir: false, size: f.size, mtime: f.lastModified })) };
      }
      case "thumb": {
        const f = this.shared.get(path);
        return f ? { ok: true, data: await thumb(f, Math.max(48, Math.min(req.px || 256, 2048))) } : { ok: false, error: "not_found" };
      }
      case "clipset": this.texts = [String(req.text), ...this.texts].slice(0, 10); this.onChange(); return { ok: true };
      case "inbox": return { ok: true, items: this.outbox };
      case "inboxclear": this.outbox = []; this.onChange(); return { ok: true };
      default: return { ok: false, error: "web_only" };
    }
  }
}

async function thumb(file, px) {
  if (!file.type.startsWith("image/")) throw new Error("no_thumb");
  const bm = await createImageBitmap(file).catch(() => { throw new Error("no_thumb"); });
  const k = Math.min(1, px / Math.max(bm.width, bm.height));
  const c = Object.assign(document.createElement("canvas"), { width: Math.max(1, Math.round(bm.width * k)), height: Math.max(1, Math.round(bm.height * k)) });
  c.getContext("2d").drawImage(bm, 0, 0, c.width, c.height);
  bm.close();
  return c.toDataURL("image/webp", 0.72).split(",")[1];
}

/** ชื่อเครื่องเท่าที่เบราว์เซอร์บอก (Chrome รุ่นใหม่ซ่อนรุ่นเครื่องเป็น "K") */
function deviceName() {
  const ua = navigator.userAgent;
  const m = /Android ([\d.]+); ([^;)]+)/.exec(ua);
  const model = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : m && m[2].trim().length > 1 ? m[2].trim() : "Android";
  return { model, release: m ? m[1] : "", label: `${model} (Web)` };
}

async function webInfo() {
  const n = deviceName();
  const b = await navigator.getBattery?.().catch(() => null);
  return { manufacturer: "", model: n.label, release: n.release, abi: "", battery: b ? Math.round(b.level * 100) : -1, charging: !!b?.charging,
    screen: `${Math.round(screen.width * devicePixelRatio)}x${Math.round(screen.height * devicePixelRatio)}`, storageAccess: true, range: true, find: true, clip: true, preview: true };
}
