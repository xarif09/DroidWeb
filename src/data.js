// ดึงข้อมูลของแอป (/data/data/<package>) มาเก็บเป็น snapshot แล้วเทียบก่อน/หลัง
import initSqlJs from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { q } from "./adb.js";

let SQL;
export async function sql() {
  if (!SQL) SQL = await initSqlJs({ locateFile: () => wasmUrl });
  return SQL;
}

const DIRS = ["shared_prefs", "databases", "files", "no_backup", "app_webview/Default/Local Storage", "cache"];
const MAX_FILE = 30 * 1024 * 1024;

/** ตรวจว่าเข้าถึงข้อมูลแอปได้ทางไหน: root (adbd เป็น root) หรือ run-as (แอป debuggable) */
export async function detectAccess(dev, pkg) {
  const id = await dev.sh("id");
  if (id.includes("uid=0")) return "root";
  const r = await dev.sh(`run-as ${q(pkg)} id`);
  if (r.includes("uid=") && !/not debuggable|unknown package|error/i.test(r)) return "run-as";
  return null;
}

const wrap = (mode, pkg, cmd) => (mode === "run-as" ? `run-as ${q(pkg)} sh -c ${q(cmd)}` : cmd);

export async function snapshot(dev, pkg, mode, { includeCache = false, onStatus } = {}) {
  const base = `/data/data/${pkg}`;
  const dirs = DIRS.filter((d) => includeCache || d !== "cache").map((d) => `${base}/${d}`);
  const list = await dev.sh(wrap(mode, pkg, `for d in ${dirs.map(q).join(" ")}; do [ -d "$d" ] && find "$d" -type f -exec stat -c '%s %n' {} +; done`));
  const files = {};
  const lines = list.split("\n").map((l) => l.trim()).filter((l) => /^\d+ \//.test(l));
  let i = 0;
  for (const l of lines) {
    const sp = l.indexOf(" ");
    const size = +l.slice(0, sp), path = l.slice(sp + 1);
    const rel = path.slice(base.length + 1);
    i++;
    onStatus?.(`(${i}/${lines.length}) ${rel}`);
    if (size > MAX_FILE) { files[rel] = { size, skipped: true }; continue; }
    const bytes = mode === "root" ? await dev.pull(path) : await dev.exec(wrap(mode, pkg, `cat ${q(path)}`));
    files[rel] = { size: bytes.length, bytes, hash: await hash(bytes) };
  }
  return { time: new Date().toISOString(), pkg, files };
}

async function hash(bytes) {
  if (!globalThis.crypto?.subtle) { // หน้า http ในวง LAN: ใช้ FNV-1a แทน (แค่ใช้เทียบว่าไฟล์เปลี่ยนไหม)
    let h = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(16) + "-" + bytes.length;
  }
  const d = await crypto.subtle.digest("SHA-1", bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const isSqlite = (b) => b && b.length > 16 && new TextDecoder().decode(b.subarray(0, 15)) === "SQLite format 3";
export const isText = (b) => {
  if (!b) return false;
  const n = Math.min(b.length, 4096);
  for (let i = 0; i < n; i++) { const c = b[i]; if (c === 0 || (c < 9)) return false; }
  return true;
};

export function diffSnapshots(a, b) {
  const keys = [...new Set([...Object.keys(a.files), ...Object.keys(b.files)])].sort();
  return keys.map((k) => {
    const x = a.files[k], y = b.files[k];
    const status = !x ? "added" : !y ? "removed" : x.hash === y.hash ? "same" : "changed";
    return { path: k, status, before: x, after: y };
  });
}

/** diff ข้อความทีละบรรทัด (LCS แบบง่าย) */
export function lineDiff(aText, bText) {
  const a = aText.split("\n"), b = bText.split("\n");
  if (a.length * b.length > 4e6) return [{ t: "!", s: "ไฟล์ใหญ่เกินกว่าจะ diff ทีละบรรทัด" }];
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--)
    dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) { out.push({ t: " ", s: a[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ t: "-", s: a[i++] });
    else out.push({ t: "+", s: b[j++] });
  }
  while (i < m) out.push({ t: "-", s: a[i++] });
  while (j < n) out.push({ t: "+", s: b[j++] });
  return out;
}

export async function openDb(bytes) {
  const S = await sql();
  return new S.Database(bytes);
}

export function dbTables(db) {
  const r = db.exec("SELECT name, sql FROM sqlite_master WHERE type='table' ORDER BY name");
  return r.length ? r[0].values.map(([name, sqlText]) => ({ name, sql: sqlText })) : [];
}

/** เทียบฐานข้อมูล 2 เวอร์ชัน: ตารางไหนเปลี่ยน แถวไหนเพิ่ม/หาย */
export async function diffDb(beforeBytes, afterBytes) {
  const A = beforeBytes ? await openDb(beforeBytes) : null;
  const B = afterBytes ? await openDb(afterBytes) : null;
  const ta = A ? dbTables(A) : [], tb = B ? dbTables(B) : [];
  const names = [...new Set([...ta.map((t) => t.name), ...tb.map((t) => t.name)])].sort();
  const rows = (db, t) => {
    if (!db) return { cols: [], rows: [] };
    try {
      const r = db.exec(`SELECT * FROM "${t.replace(/"/g, '""')}"`);
      return r.length ? { cols: r[0].columns, rows: r[0].values } : { cols: [], rows: [] };
    } catch { return { cols: [], rows: [] }; }
  };
  const res = [];
  for (const t of names) {
    const x = rows(A, t), y = rows(B, t);
    const key = (r) => JSON.stringify(r, (_, v) => (v instanceof Uint8Array ? `<blob ${v.length}>` : v));
    const sa = new Map(x.rows.map((r) => [key(r), r])), sb = new Map(y.rows.map((r) => [key(r), r]));
    const added = [...sb.keys()].filter((k) => !sa.has(k)).map((k) => sb.get(k));
    const removed = [...sa.keys()].filter((k) => !sb.has(k)).map((k) => sa.get(k));
    res.push({ table: t, cols: y.cols.length ? y.cols : x.cols, before: x.rows.length, after: y.rows.length, added, removed,
      schema: (tb.find((z) => z.name === t) || ta.find((z) => z.name === t))?.sql });
  }
  A?.close(); B?.close();
  return res;
}
