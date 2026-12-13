// Service worker: ให้ DroidWeb เปิดได้แม้ไม่มีเน็ต (หลังเปิดครั้งแรกแล้ว)
// หน้า HTML ดึงจากเน็ตก่อน (ได้เวอร์ชันใหม่เสมอ) ส่วนไฟล์ใน assets/ มีชื่อตาม hash จึง cache ได้ถาวร
const CACHE = "droidweb-v4";

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["./", "./manifest.webmanifest", "./icon.svg"])));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

// ---------- เล่นวิดีโอ/เพลงแบบสตรีม ----------
// <video src=".../__media/<id>/<ชื่อไฟล์>"> ขอข้อมูลเป็นช่วง (Range) ตัวนี้ส่งต่อคำขอไปที่หน้าเว็บ ซึ่งดึงช่วงนั้นจากมือถือให้
const CHUNK = 2 * 1024 * 1024;
self.addEventListener("message", (e) => { if (e.data?.type === "media-ping") e.ports[0]?.postMessage({ ok: true }); });
async function media(e, id) {
  const client = (e.clientId && (await self.clients.get(e.clientId))) || (await self.clients.matchAll({ type: "window" }))[0];
  if (!client) return new Response("", { status: 503 });
  const m = /bytes=(\d+)-(\d*)/.exec(e.request.headers.get("range") || "");
  const start = m ? +m[1] : 0, want = m && m[2] ? +m[2] - start + 1 : CHUNK;
  const r = await new Promise((resolve) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => resolve(null), 30000);
    ch.port1.onmessage = (ev) => { clearTimeout(t); resolve(ev.data); };
    client.postMessage({ type: "media", id, start, len: Math.min(want, CHUNK) }, [ch.port2]);
  });
  if (!r || r.error) return new Response("", { status: 404 });
  const n = r.bytes.byteLength;
  return new Response(r.bytes, { status: 206, headers: { "Content-Type": r.type || "application/octet-stream", "Accept-Ranges": "bytes",
    "Content-Length": String(n), "Content-Range": `bytes ${start}-${start + n - 1}/${r.size}`, "Cache-Control": "no-store" } });
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  const mi = url.pathname.indexOf("/__media/");
  if (req.method === "GET" && url.origin === location.origin && mi >= 0) { e.respondWith(media(e, url.pathname.slice(mi + 9).split("/")[0])); return; }
  if (req.method !== "GET" || url.origin !== location.origin || url.pathname.endsWith("/bridge")) return;
  if (url.pathname.includes("/j/")) return;   // หน้าเปิดแอปจาก QR: ไม่ใช่หน้าหลัก ห้ามเก็บทับ "./"
  if (req.mode === "navigate") {
    e.respondWith(fetch(req).then((r) => {
      const copy = r.clone();
      caches.open(CACHE).then((c) => c.put("./", copy));
      return r;
    }).catch(() => caches.match("./")));
    return;
  }
  e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
    return r;
  })));
});
