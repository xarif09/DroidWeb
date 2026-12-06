// จับคู่แบบไร้สาย (Wireless debugging ของ Android 11+) โดยไม่ต้องใช้สาย USB
// ใช้โปรแกรม adb ทางการของ Google ทำขั้นตอนเข้ารหัสของการจับคู่ แล้วสั่งให้มือถือเปิด ADB ที่พอร์ต 5555
// จากนั้นหน้าเว็บเชื่อมต่อผ่านพอร์ต 5555 ได้ตามปกติ และ helper ปิด adb server ทันที (ไม่ให้ไปแย่ง USB กับ WebUSB)
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import { findWirelessDebug } from "./discover.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXE = process.platform === "win32" ? "adb.exe" : "adb";
const TOOLS = path.join(HERE, "tools");
const PLATFORM = { win32: "windows", darwin: "darwin", linux: "linux" }[process.platform];
/** แหล่งดาวน์โหลดทางการของ Google เท่านั้น */
export const PLATFORM_TOOLS_URL = PLATFORM ? `https://dl.google.com/android/repository/platform-tools-latest-${PLATFORM}.zip` : null;

const run = (file, args, timeout = 20000) => new Promise((resolve) => {
  execFile(file, args, { timeout, windowsHide: true }, (err, stdout, stderr) => resolve({ ok: !err, out: (String(stdout || "") + String(stderr || "")).trim() }));
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** หาโปรแกรม adb: ที่กำหนดเอง → ที่ helper ดาวน์โหลดไว้ → Android SDK → PATH */
export async function findAdb() {
  const home = os.homedir();
  const cands = [
    process.env.DROIDWEB_ADB,
    path.join(TOOLS, "platform-tools", EXE),
    process.env.ANDROID_HOME && path.join(process.env.ANDROID_HOME, "platform-tools", EXE),
    process.env.ANDROID_SDK_ROOT && path.join(process.env.ANDROID_SDK_ROOT, "platform-tools", EXE),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Android", "Sdk", "platform-tools", EXE),
    path.join(home, "Library", "Android", "sdk", "platform-tools", EXE),
    path.join(home, "Android", "Sdk", "platform-tools", EXE),
  ].filter(Boolean);
  for (const c of cands) if (fs.existsSync(c)) return c;
  return (await run("adb", ["version"], 5000)).ok ? "adb" : null;
}

/** ดาวน์โหลด platform-tools ทางการจาก Google มาไว้ในโฟลเดอร์ tools/ ของ DroidWeb (ทำเมื่อผู้ใช้กดปุ่มเท่านั้น) */
export async function installAdb() {
  if (!PLATFORM_TOOLS_URL) throw new Error("ระบบปฏิบัติการนี้ไม่รองรับการดาวน์โหลดอัตโนมัติ");
  const r = await fetch(PLATFORM_TOOLS_URL, { signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw new Error("ดาวน์โหลดไม่สำเร็จ: HTTP " + r.status);
  const files = unzipSync(new Uint8Array(await r.arrayBuffer()));
  for (const [name, data] of Object.entries(files)) {
    if (name.endsWith("/")) continue;
    const dest = path.join(TOOLS, path.normalize(name));
    if (!dest.startsWith(TOOLS + path.sep)) continue; // กัน path ที่ออกนอกโฟลเดอร์
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
    if (process.platform !== "win32" && !path.extname(name)) fs.chmodSync(dest, 0o755);
  }
  const adb = path.join(TOOLS, "platform-tools", EXE);
  if (!fs.existsSync(adb)) throw new Error("ไม่พบ adb ในไฟล์ที่ดาวน์โหลด");
  return adb;
}

function probe(host, port, timeout = 600) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (ok) => { s.destroy(); resolve(ok); };
    s.setTimeout(timeout, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

/**
 * จับคู่กับมือถือ แล้วสั่งให้เปิด ADB ที่พอร์ต 5555
 * host = IP มือถือ, pairPort + code = ค่าจากหน้า "จับคู่อุปกรณ์ด้วยรหัสการจับคู่" (เว้นได้ถ้าเคยจับคู่แล้ว),
 * connectPort = พอร์ตในหน้า Wireless debugging (เว้นได้ จะหาจาก mDNS ให้)
 */
export async function wirelessEnable({ host, pairPort, code, connectPort }, interfaces) {
  const adb = await findAdb();
  if (!adb) throw new Error("ไม่พบโปรแกรม adb บน PC");
  const log = [];
  const step = async (label, args, timeout) => { const r = await run(adb, args, timeout); log.push(`$ adb ${args.join(" ")}\n${r.out}`); return r; };
  try {
    if (pairPort && code) {
      const r = await step("pair", ["pair", `${host}:${pairPort}`, String(code)], 25000);
      if (!/Successfully paired/i.test(r.out)) throw new Error("จับคู่ไม่สำเร็จ — ตรวจรหัส 6 หลักและพอร์ต แล้วเปิดหน้าจับคู่บนมือถือค้างไว้ขณะกด");
    }
    let cport = connectPort;
    for (let i = 0; !cport && i < 4; i++) {
      cport = (await findWirelessDebug(interfaces, 1500)).find((d) => d.ip === host)?.connectPort;
      if (!cport) await sleep(800);
    }
    if (!cport) throw new Error("จับคู่แล้ว แต่หาพอร์ตเชื่อมต่อไม่พบ — ใส่พอร์ตที่หน้า Wireless debugging แสดงใต้ “ที่อยู่ IP และพอร์ต” แล้วกดอีกครั้ง");
    const serial = `${host}:${cport}`;
    const c = await step("connect", ["connect", serial], 15000);
    if (!/connected to/i.test(c.out)) throw new Error("เชื่อมต่อ Wireless debugging ไม่สำเร็จ" + (pairPort ? "" : " — เครื่องนี้อาจยังไม่เคยจับคู่ ให้ใส่พอร์ตและรหัสจับคู่ด้วย"));
    await step("tcpip", ["-s", serial, "tcpip", "5555"], 15000);
    let open = false;
    for (let i = 0; i < 8 && !open; i++) { await sleep(700); open = await probe(host, 5555); }
    if (!open) throw new Error("สั่งเปิดพอร์ต 5555 แล้ว แต่ยังต่อพอร์ตนี้ไม่ได้");
    return { ok: true, host, port: 5555, log };
  } catch (e) {
    throw Object.assign(e, { log });
  } finally {
    await run(adb, ["kill-server"], 8000); // คืน USB ให้ WebUSB
  }
}
