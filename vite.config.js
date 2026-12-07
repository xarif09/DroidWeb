import { defineConfig } from "vite";
import { attachBridge, handleApi } from "./server.js";

// ให้ `npm run dev` มี bridge ของ emulator ด้วยเหมือน `npm start`
export default defineConfig({
  base: "./", // ใช้ path แบบ relative ให้รันได้ทั้ง localhost และ GitHub Pages (/DroidWeb/)
  server: { port: 5173, host: "127.0.0.1" },
  build: { target: "es2022" },
  // เลขรุ่นของหน้าเว็บ: บน GitHub = 1.<ลำดับการ build>, บนเครื่อง = dev
  define: { __WEB_VERSION__: JSON.stringify(process.env.GITHUB_RUN_NUMBER ? "1." + process.env.GITHUB_RUN_NUMBER : "dev") },
  plugins: [{ name: "adb-bridge", configureServer(s) {
    attachBridge(s.httpServer);
    s.middlewares.use(async (req, res, next) => { if (!(await handleApi(req, res))) next(); });
  } }],
});
