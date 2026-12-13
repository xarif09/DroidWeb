// วาดภาพหน้าจอมือถือลง canvas: วิดีโอ H.264 (แอปรุ่นใหม่ + Chrome/Edge) หรือ JPEG ทีละรูป (ทางสำรอง)
// วาดเฉพาะเฟรมล่าสุดต่อการรีเฟรชจอหนึ่งครั้ง ภาพจึงไม่ค้างสะสมเมื่อเครื่องช้า

let h264 = null;
/** เบราว์เซอร์นี้ถอด H.264 แบบสตรีมได้หรือไม่ (มีเฉพาะหน้า https หรือ localhost) */
export const canH264 = () => (h264 ??= (async () => {
  if (!globalThis.VideoDecoder) return false;
  try { return !!(await VideoDecoder.isConfigSupported({ codec: "avc1.420028" })).supported; } catch { return false; }
})());

/** หา SPS ใน Annex B แล้วคืนชื่อ codec เช่น avc1.42C028 */
export function codecOf(b) {
  for (let i = 0; i + 6 < b.length; i++)
    if (b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 1 && (b[i + 3] & 31) === 7)
      return "avc1." + [b[i + 4], b[i + 5], b[i + 6]].map((x) => x.toString(16).padStart(2, "0")).join("").toUpperCase();
  return null;
}

export class ScreenView {
  /** needKey(): ขอคีย์เฟรมใหม่จากมือถือ (ตอนถอดภาพพลาด) ; broken(): ถอดวิดีโอไม่ได้เลย ควรเปลี่ยนเป็น JPEG */
  constructor(canvas, needKey, broken) {
    this.broken = broken; this.fails = 0;
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });
    this.needKey = needKey;
    this.frames = 0;        // จำนวนเฟรมที่วาดไปแล้ว ใช้คำนวณ fps
    this.waiting = true;    // รอคีย์เฟรม
    this.codec = null;
  }

  _show(pic, w, h) {
    this.pic?.close();
    this.pic = pic; this.w = w; this.h = h;
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      const p = this.pic; this.pic = null;
      if (!p) return;
      if (this.canvas.width !== this.w || this.canvas.height !== this.h) { this.canvas.width = this.w; this.canvas.height = this.h; }
      this.ctx.drawImage(p, 0, 0, this.w, this.h);
      p.close();
      this.frames++;
    });
  }

  async jpeg(bytes) {
    if (this.busy) { this.later = bytes; return; }
    this.busy = true;
    try { const b = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" })); if (!this.closed) this._show(b, b.width, b.height); else b.close(); } catch {}
    this.busy = false;
    const n = this.later; this.later = null;
    if (n && !this.closed) this.jpeg(n);
  }

  /** ก้อนวิดีโอจาก ScreenVideo.java: [คีย์เฟรม?][เวลา µs 8 ไบต์][Annex B] */
  video(m) {
    if (this.closed) return;
    const key = m[0] === 1, data = m.subarray(9);
    if (this.waiting && !key) return;
    // เครื่องนี้ถอดไม่ทัน: ข้ามไปเริ่มที่คีย์เฟรมใหม่
    if (!key && this.dec?.decodeQueueSize > 12) { this.waiting = true; return this.needKey(); }
    try {
      if (key) {
        const codec = codecOf(data);
        if (!this.dec || this.dec.state === "closed" || (codec && codec !== this.codec)) this._open(codec || "avc1.420028");
        this.waiting = false;
      }
      const ts = Number(new DataView(m.buffer, m.byteOffset).getBigUint64(1));
      this.dec.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: ts, data }));
    } catch { this._fail(); }
  }
  _open(codec) {
    try { if (this.dec && this.dec.state !== "closed") this.dec.close(); } catch {}
    this.codec = codec;
    const dec = (this.dec = new VideoDecoder({
      output: (f) => { this.fails = 0; if (this.closed || this.dec !== dec) f.close(); else this._show(f, f.displayWidth, f.displayHeight); },
      error: () => { if (this.dec === dec) this._fail(); },
    }));
    dec.configure({ codec, optimizeForLatency: true });
  }
  _fail() {
    this.dec = null; this.waiting = true;
    if (!this.closed && ++this.fails === 5) return this.broken?.();
    const now = performance.now();
    if (!this.closed && now - (this.asked || -1e9) > 500) { this.asked = now; this.needKey(); }
  }

  close() {
    this.closed = true;
    cancelAnimationFrame(this.raf);
    this.pic?.close(); this.pic = null;
    try { this.dec?.close(); } catch {}
  }
}
