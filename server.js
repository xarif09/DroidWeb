// เซิร์ฟเวอร์เล็ก ๆ บน PC: เสิร์ฟหน้าเว็บ (dist/) ที่ http://localhost:8765
// และ bridge WebSocket → TCP สำหรับเชื่อม emulator (adbd พอร์ต 5555, 5557, ...)
// bridge เปิดได้เฉพาะ 127.0.0.1 และพอร์ต 5555–5685 เท่านั้น
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

const PORT = +process.env.PORT || 8765;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "dist");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".webmanifest": "application/manifest+json" };

const server = http.createServer((req, res) => {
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

export function attachBridge(httpServer) {
  const wss = new WebSocketServer({ noServer: true });
  httpServer.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname !== "/bridge") return;
    const origin = req.headers.origin || "";
    if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) { socket.destroy(); return; }
    const port = +url.searchParams.get("port");
    if (!(port >= 5555 && port <= 5685)) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const tcp = net.connect(port, "127.0.0.1");
      tcp.on("data", (d) => ws.readyState === 1 && ws.send(d));
      tcp.on("close", () => ws.close());
      tcp.on("error", () => ws.close());
      ws.on("message", (m) => tcp.write(m));
      ws.on("close", () => tcp.destroy());
      console.log(`bridge: ws ↔ 127.0.0.1:${port}`);
    });
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  attachBridge(server);
  server.listen(PORT, "127.0.0.1", () => console.log(`DroidWeb พร้อมใช้งาน: http://localhost:${PORT}  (เปิดด้วย Chrome หรือ Edge)`));
}
