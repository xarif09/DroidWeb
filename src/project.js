// โปรเจกต์ RE ต่อแอปเป้าหมาย: คำถาม, บันทึก, checklist, สเปก API — เก็บใน localStorage และ export เป็น Markdown
import { getLang, tr } from "./i18n.js";
const LOC = () => (getLang() === "en" ? "en-GB" : "th-TH");

export const CHECKLIST = [
  ["ก่อนเริ่ม", [
    "เขียนคำถามที่ต้องการคำตอบ 1–3 ข้อ",
    "เปิด emulator (Google APIs) หรือมือถือสำรอง และเชื่อมต่อได้",
    "ดึง APK ครบทุก split และบันทึก package name + versionName",
    "สร้างโฟลเดอร์งาน + Git เก็บ APK บันทึก และสคริปต์",
  ]],
  ["ระหว่างวิเคราะห์", [
    "อ่าน manifest: activity หลัก สิทธิ์ service",
    "ระบุ framework (Java/Kotlin, Flutter, React Native, Unity, Xamarin)",
    "ค้นโค้ดหา endpoint (Retrofit), model JSON และตาราง Room",
    "ดู logcat ขณะกดทีละปุ่ม",
    "ดึง shared_prefs และ databases ก่อน/หลังการกระทำ แล้วเทียบ",
    "บันทึก request/response ด้วย mitmproxy",
    "หยุดเมื่อเจอ certificate pinning, root detection หรือ obfuscation หนัก แล้วหาทางอื่น",
  ]],
  ["เขียนโปรแกรมใหม่", [
    "สเปกเขียนด้วยคำของเราเอง: ตาราง API และโครงสร้างฐานข้อมูล",
    "เขียนโค้ดใหม่จากสเปก ไม่คัดลอกโค้ดจาก jadx",
    "ทดสอบกับข้อมูลตัวอย่างที่เก็บไว้ ให้ผลตรงกับแอปเดิม",
    "จดเวอร์ชันแอปที่ใช้อ้างอิง เพราะแอปอัปเดตแล้วสเปกอาจเปลี่ยน",
    "ลบ CA ของ mitmproxy และคืนค่า proxy ของ emulator เมื่อเสร็จงาน",
  ]],
];

const KEY = "droidweb.projects";
const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || "{}"); } catch { return {}; } };
const save = (all) => { try { localStorage.setItem(KEY, JSON.stringify(all)); } catch {} };

export function getProject(pkg) {
  const all = load();
  return all[pkg] || { pkg, questions: ["", "", ""], versionName: "", log: [], checks: {}, api: [], dbSpec: "", notes: "" };
}
export function saveProject(p) {
  const all = load();
  all[p.pkg] = p;
  save(all);
}
export function listProjects() { return Object.keys(load()); }

export function addLog(p, kind, text) {
  p.log.push({ t: new Date().toISOString(), kind, text });
  saveProject(p);
}

export function toMarkdown(p) {
  const L = [];
  L.push(`# RE: ${p.pkg}`, "");
  L.push(`- package: \`${p.pkg}\``, `- versionName: ${p.versionName || "-"}`, `- export: ${new Date().toLocaleString(LOC())}`, "");
  L.push("## " + tr("คำถาม"), ...p.questions.filter(Boolean).map((x, i) => `${i + 1}. ${x}`), "");
  L.push("## Checklist");
  CHECKLIST.forEach(([sec, items], si) => {
    L.push(`### ${tr(sec)}`);
    items.forEach((it, ii) => L.push(`- [${p.checks[`${si}.${ii}`] ? "x" : " "}] ${tr(it)}`));
  });
  L.push("", "## " + tr("สเปก API"), `| method | path | ${tr("header ที่จำเป็น")} | body | response |`, "| --- | --- | --- | --- | --- |");
  for (const r of p.api) L.push(`| ${r.method} | ${r.path} | ${r.headers} | ${r.body} | ${r.response} |`.replace(/\n/g, " "));
  L.push("", "## " + tr("โครงสร้างฐานข้อมูล"), "", p.dbSpec || "-", "", "## " + tr("บันทึกทั่วไป"), "", p.notes || "-", "");
  L.push("## " + tr("บันทึกการทดลอง (timeline)"));
  for (const e of p.log) L.push(`- \`${e.t.replace("T", " ").slice(0, 19)}\` **${tr(e.kind)}** — ${e.text.replace(/\n/g, " ")}`);
  return L.join("\n");
}
