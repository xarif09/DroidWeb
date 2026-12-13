// ทางลัดใน Wi-Fi วงเดียวกัน: ขอข้อมูลตรงจากแอปบนมือถือ ไม่อ้อมผ่าน relay (รูปแบบข้อมูลอธิบายไว้ใน LanServer.java)
// ใช้ได้กับ Chrome/Edge รุ่นที่ให้หน้า https คุยกับเครื่องในบ้านได้เมื่อผู้ใช้อนุญาต เบราว์เซอร์อื่นจะใช้ relay ตามเดิม

/** คำขอแบบอ่าน: ส่งซ้ำได้ไม่เสียหาย หลุดแล้วขอใหม่ได้เอง (คำขออื่นต้องมี boot กันถูกดักไปส่งซ้ำ) */
export const LAN_OPS = new Set(["info", "ls", "read", "thumb", "find", "du", "apps", "icons", "apkpaths", "inbox"]);

const enc = new TextEncoder(), dec = new TextDecoder();
const keys = new Map();
const keyOf = (room) => {
  if (!keys.has(room)) keys.set(room, crypto.subtle.digest("SHA-256", enc.encode("droidweb-lan|" + room)).then((h) => crypto.subtle.importKey("raw", h, "AES-GCM", false, ["encrypt", "decrypt"])));
  return keys.get(room);
};

/** เบราว์เซอร์ให้หน้านี้คุยกับเครื่องในบ้านหรือไม่: "granted" | "prompt" | "denied" | null (เบราว์เซอร์ไม่มีสิทธิ์ชนิดนี้) */
export async function lanPermission() {
  for (const name of ["local-network", "local-network-access"])
    try { return (await navigator.permissions.query({ name })).state; } catch {}
  return null;
}

/** ส่งคำขอไปที่ addr (ip:port) ; คืน { ws:{close}, next() } แบบเดียวกับช่องผ่าน relay
 *  wait = เวลารอให้เริ่มตอบ (ms) ; boot = รหัสรอบของแอป (จาก ping) ต้องมีเมื่อคำขอแก้ไขข้อมูล ; data = ข้อมูลแนบ */
export async function openLan(addr, room, req, { wait = 2500, boot, data } = {}) {
  const key = await keyOf(room), iv = crypto.getRandomValues(new Uint8Array(12));
  let plain = enc.encode(JSON.stringify(req) + (data ? "\n" : ""));
  if (data) { const p = new Uint8Array(plain.length + data.length); p.set(plain); p.set(data, plain.length); plain = p; }
  const ct = new Uint8Array(await crypto.subtle.encrypt(boot ? { name: "AES-GCM", iv, additionalData: enc.encode(boot) } : { name: "AES-GCM", iv }, key, plain));
  const body = new Uint8Array(12 + ct.length);
  body.set(iv); body.set(ct, 12);
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), wait);
  let res;
  try { res = await fetch(`http://${addr}/`, { method: "POST", body, signal: ac.signal, ...(addr.startsWith("127.") ? {} : { targetAddressSpace: "local" }), cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" }); }
  finally { clearTimeout(timer); }
  if (!res.ok) throw new Error("lan " + res.status);

  const reader = res.body.getReader();
  let parts = [], have = 0, index = 0, ended = false;
  const take = async (n) => {
    while (have < n) {
      const r = await reader.read();
      if (r.done) return null;
      parts.push(r.value); have += r.value.length;
    }
    const out = new Uint8Array(n);
    let o = 0;
    while (o < n) {
      const p = parts[0], k = Math.min(p.length, n - o);
      out.set(p.subarray(0, k), o); o += k;
      if (k === p.length) parts.shift(); else parts[0] = p.subarray(k);
    }
    have -= n;
    return out;
  };
  return {
    ws: { close: () => { ended = true; ac.abort(); } },
    /** ข้อความถัดไป (object หรือ Uint8Array) ; null = จบหรือหลุด */
    async next() {
      if (ended) return null;
      try {
        const head = await take(4);
        const f = head && await take(new DataView(head.buffer).getUint32(0));
        if (!f) { ended = true; return null; }
        const aad = new Uint8Array(16);
        aad.set(iv); new DataView(aad.buffer).setUint32(12, index++);
        const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: f.subarray(0, 12), additionalData: aad }, key, f.subarray(12)));
        if (plain[0] === 2) { ended = true; return null; }
        return plain[0] === 0 ? JSON.parse(dec.decode(plain.subarray(1))) : plain.subarray(1);
      } catch { ended = true; return null; }
    },
  };
}
