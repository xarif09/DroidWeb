import { defineConfig } from "vite";
import { attachBridge } from "./server.js";

// ให้ `npm run dev` มี bridge ของ emulator ด้วยเหมือน `npm start`
export default defineConfig({
  base: "./", // ใช้ path แบบ relative ให้รันได้ทั้ง localhost และ GitHub Pages (/DroidWeb/)
  server: { port: 5173, host: "127.0.0.1" },
  build: { target: "es2022" },
  plugins: [{ name: "adb-bridge", configureServer(s) { attachBridge(s.httpServer); } }],
});
