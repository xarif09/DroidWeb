// สลับภาษา ไทย/อังกฤษ
// โค้ดหลักเขียนข้อความเป็นภาษาไทย ไฟล์นี้แปลตอนแสดงผล: ข้อความใน DOM (text node, placeholder, title),
// toast / confirm / alert / prompt และข้อความ error — คำแปลอยู่ใน en.js (DICT = ตรงตัว, PATTERNS = มีค่าแทรก)
import { DICT, PATTERNS } from "./en.js";

const THAI = /[฀-๿]/;
const KEY = "droidweb.lang";
let lang = "th";
try { lang = localStorage.getItem(KEY) || ((navigator.language || "th").toLowerCase().startsWith("th") ? "th" : "en"); } catch {}

// เปิดอยู่ในแอปมือถือ: ใช้ภาษาที่เลือกไว้ในหน้าตั้งค่าของแอป
lang = /DroidWebLang\/(th|en)/.exec(globalThis.navigator?.userAgent || "")?.[1] || lang;

export const getLang = () => lang;
export const missing = new Set(); // ข้อความไทยที่ยังไม่มีคำแปล (ไว้ตรวจตอนพัฒนา)

const norm = (s) => s.replace(/\s+/g, " ").trim();

/** แปลข้อความหนึ่งก้อน คืนข้อความเดิมถ้าเป็นโหมดไทยหรือไม่มีคำแปล */
export function tr(s) {
  if (lang !== "en" || typeof s !== "string" || !THAI.test(s)) return s;
  const k = norm(s);
  const hit = DICT[k];
  if (hit !== undefined) return s.replace(/^(\s*)[\s\S]*?(\s*)$/, (_, a, b) => a + hit + b);
  for (const [re, out] of PATTERNS) {
    if (re.test(k)) {
      const r = k.replace(re, out);
      // ส่วนที่ถูกจับมาแทรกอาจยังเป็นข้อความไทยที่แปลได้ (เช่นข้อความ error ซ้อน)
      return THAI.test(r) && r !== k ? tr(r) : r;
    }
  }
  missing.add(k);
  return s;
}

const SKIP = "pre, code, textarea, .term, .hits, script, style, [data-noi18n]";
const ATTRS = ["placeholder", "title", "aria-label"];
const orig = new WeakMap(); // ต้นฉบับภาษาไทยของ node ที่ถูกแปล ไว้คืนค่าตอนสลับกลับ

function translateNode(node) {
  if (node.nodeType === Node.TEXT_NODE) {
    if (!THAI.test(node.nodeValue) || node.parentElement?.closest(SKIP)) return;
    const out = tr(node.nodeValue);
    if (out !== node.nodeValue) { orig.set(node, node.nodeValue); node.nodeValue = out; }
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  if (node.matches(SKIP) && !node.matches("textarea")) return;
  for (const a of ATTRS) {
    const v = node.getAttribute?.(a);
    if (v && THAI.test(v)) { const o = tr(v); if (o !== v) { orig.set(node, { ...(orig.get(node) || {}), [a]: v }); node.setAttribute(a, o); } }
  }
  if (node.matches("textarea")) return;
  for (const c of node.childNodes) translateNode(c);
}

let observer, onLangChange;

function restoreNode(node) {
  const o = orig.get(node);
  if (node.nodeType === Node.TEXT_NODE) { if (typeof o === "string") node.nodeValue = o; return; }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  if (o) for (const [a, v] of Object.entries(o)) node.setAttribute(a, v);
  for (const c of node.childNodes) restoreNode(c);
}
export function initI18n(onChange) {
  document.documentElement.lang = lang;
  const native = { confirm: window.confirm.bind(window), alert: window.alert.bind(window), prompt: window.prompt.bind(window) };
  window.confirm = (m) => native.confirm(tr(m));
  window.alert = (m) => native.alert(tr(m));
  window.prompt = (m, d) => native.prompt(tr(m), d);
  observer = new MutationObserver((muts) => {
    if (lang !== "en") return;
    for (const m of muts) {
      if (m.type === "characterData") translateNode(m.target);
      else if (m.type === "attributes") translateNode(m.target);
      else for (const n of m.addedNodes) translateNode(n);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  onLangChange = onChange;
  if (lang === "en") translateNode(document.body);
}

export function setLang(l) {
  lang = l === "en" ? "en" : "th";
  try { localStorage.setItem(KEY, lang); } catch {}
  document.documentElement.lang = lang;
  if (lang === "th") restoreNode(document.body);
  onLangChange?.(lang); // วาดหน้าปัจจุบันใหม่ (ไม่ reload เพื่อไม่ให้การเชื่อมต่อกับมือถือหลุด)
  if (lang === "en") translateNode(document.body);
}
