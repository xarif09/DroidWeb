// เล่นวิดีโอ/เพลงแบบสตรีม: <video> ขอข้อมูลเป็นช่วงผ่าน service worker (public/sw.js)
// service worker ส่งคำขอมาที่หน้านี้ แล้วหน้านี้ดึงเฉพาะช่วงนั้นจากมือถือ จึงเริ่มเล่นได้ทันทีและกรอไปมาได้โดยไม่ต้องโหลดทั้งไฟล์
const playing = new Map(); // id -> { dev, path, size, type }
let seq = 0;
let swOk = null;

navigator.serviceWorker?.addEventListener("message", async (e) => {
  if (e.data?.type !== "media") return;
  const port = e.ports[0], m = playing.get(e.data.id);
  if (!m) return port.postMessage({ error: "gone" });
  try {
    const start = Math.min(e.data.start, m.size), len = Math.min(e.data.len, m.size - start);
    const bytes = len > 0 ? await m.dev.pullRange(m.path, start, len) : new Uint8Array(0);
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    port.postMessage({ bytes: buf, size: m.size, type: m.type }, [buf]);
  } catch (err) { port.postMessage({ error: String(err?.message || err) }); }
});

/** service worker ที่คุมหน้านี้อยู่เป็นรุ่นที่เสิร์ฟสื่อได้หรือไม่ (รุ่นเก่าที่ค้างอยู่จะไม่ตอบ) */
function swReady() {
  const sw = navigator.serviceWorker?.controller;
  if (!sw) return Promise.resolve(false);
  return (swOk ??= new Promise((resolve) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => { swOk = null; resolve(false); }, 800);
    ch.port1.onmessage = () => { clearTimeout(t); resolve(true); };
    sw.postMessage({ type: "media-ping" }, [ch.port2]);
  }));
}

/** เล่นแบบสตรีมได้เมื่อ: เชื่อมผ่านแอปรุ่นที่อ่านไฟล์เป็นช่วงได้ และ service worker พร้อม */
export async function canStream(dev) {
  return !!(dev?.agent && dev.sysinfo?.range) && (await swReady());
}

/** คืน { url, release() } — เรียก release เมื่อปิดตัวเล่น */
export function streamUrl(dev, path, size, type) {
  const id = (++seq).toString(36) + Date.now().toString(36);
  playing.set(id, { dev, path, size, type });
  const name = path.split("/").pop();
  return { url: new URL(`./__media/${id}/${encodeURIComponent(name)}`, location.href).href, release: () => playing.delete(id) };
}
