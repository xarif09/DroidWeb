// อ่าน resource ของ APK ใน browser:
// - resources.arsc → ชื่อ resource ทุกตัว, strings.xml ทุกภาษา, รายชื่อไฟล์ layout
// - ไฟล์ .so (ELF) → ฟังก์ชันที่ export โดยเฉพาะ Java_* / JNI_OnLoad
import { readStringPool } from "./apk.js";

/** อ่าน resources.arsc คืน { names: Map(id → "type/name"), strings: Map(name → {lang: value}), files: Map(type → [{name, path, config}]) } */
export function parseArsc(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const u16 = (o) => dv.getUint16(o, true);
  const u32 = (o) => dv.getUint32(o, true);
  const names = new Map(), strings = new Map(), files = new Map();
  if (u16(0) !== 0x0002) throw new Error("ไม่ใช่ไฟล์ resources.arsc");
  let global = [];
  let off = u16(2);
  while (off + 8 <= buf.length) {
    const type = u16(off), size = u32(off + 4);
    if (!size) break;
    if (type === 0x0001) global = readStringPool(buf, dv, off);
    else if (type === 0x0200) readPackage(off, size);
    off += size;
  }
  return { names, strings, files };

  function readPackage(start, total) {
    const pkgId = u32(start + 8);
    const typeStrings = readStringPool(buf, dv, start + u32(start + 268));
    const keyStrings = readStringPool(buf, dv, start + u32(start + 276));
    let p = start + u16(start + 2);
    const end = start + total;
    while (p + 8 <= end) {
      const type = u16(p), hsize = u16(p + 2), size = u32(p + 4);
      if (!size) break;
      if (type === 0x0201) readType(p, hsize, size, pkgId, typeStrings, keyStrings);
      p += size;
    }
  }

  function readType(p, hsize, size, pkgId, typeStrings, keyStrings) {
    const typeId = buf[p + 8], flags = buf[p + 9];
    const count = u32(p + 12), entriesStart = u32(p + 16);
    const typeName = typeStrings[typeId - 1] || "type" + typeId;
    // config: size(4) mcc(2) mnc(2) language(2) country(2) ...
    const c = p + 20;
    const ch = (o) => (buf[o] && buf[o] < 0x80 ? String.fromCharCode(buf[o]) : ""); // ข้ามรหัสภาษาแบบ packed
    const lang = ch(c + 8) + ch(c + 9), region = ch(c + 10) + ch(c + 11);
    const config = lang ? lang + (region ? "-" + region : "") : "";
    const base = p + entriesStart;
    const tbl = p + hsize;
    const each = (idx, eo) => {
      const e = base + eo;
      if (e + 8 > p + size) return;
      const eflags = u16(e + 2);
      let key, dataType, data;
      if (eflags & 0x0008) { key = u16(e); dataType = eflags >> 8; data = u32(e + 4); }   // compact entry
      else {
        key = u32(e + 4);
        if (eflags & 0x0001) dataType = -1;                                                // bag (style, array, plurals)
        else { const v = e + u16(e); dataType = buf[v + 3]; data = u32(v + 4); }
      }
      const name = keyStrings[key];
      if (name === undefined) return;
      const id = ((pkgId << 24) | (typeId << 16) | idx) >>> 0;
      if (!names.has(id)) names.set(id, typeName + "/" + name);
      if (dataType !== 0x03) {
        if (typeName === "string" && dataType === 0x01) put(strings, name, config, "@0x" + data.toString(16));
        return;
      }
      const val = global[data];
      if (val === undefined) return;
      if (typeName === "string") put(strings, name, config, val);
      else if (/^res\/|\.(xml|png|webp|jpg|9\.png)$/.test(val)) {
        if (!files.has(typeName)) files.set(typeName, []);
        files.get(typeName).push({ name, path: val, config });
      }
    };
    if (flags & 0x01) for (let i = 0; i < count; i++) each(u16(tbl + i * 4), u16(tbl + i * 4 + 2) * 4);           // sparse
    else if (flags & 0x02) for (let i = 0; i < count; i++) { const o = u16(tbl + i * 2); if (o !== 0xffff) each(i, o * 4); } // offset16
    else for (let i = 0; i < count; i++) { const o = u32(tbl + i * 4); if (o !== 0xffffffff) each(i, o); }
  }
}

function put(map, name, config, val) {
  let o = map.get(name);
  if (!o) map.set(name, (o = {}));
  if (!(config in o)) o[config] = val;
}

/** รวมผลจาก resources.arsc ของ split อื่น (เช่น split_config.th.apk) เข้ากับของ base */
export function mergeArsc(a, b) {
  for (const [id, n] of b.names) if (!a.names.has(id)) a.names.set(id, n);
  for (const [n, o] of b.strings) for (const [cfg, v] of Object.entries(o)) put(a.strings, n, cfg, v);
  for (const [t, list] of b.files) { if (!a.files.has(t)) a.files.set(t, []); a.files.get(t).push(...list); }
  return a;
}

const xmlEsc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/\n/g, "\\n");

/** สร้าง strings.xml ของภาษาที่เลือก ("" = ค่าเริ่มต้น) */
export function stringsXml(strings, lang = "") {
  const L = ['<?xml version="1.0" encoding="utf-8"?>', "<resources>"];
  for (const [name, o] of strings) if (lang in o) L.push(`    <string name="${xmlEsc(name)}">${xmlEsc(o[lang])}</string>`);
  L.push("</resources>", "");
  return L.join("\n");
}

// ---------------- ELF (.so) ----------------
const MACHINES = { 3: "x86", 40: "ARM (armeabi-v7a)", 62: "x86_64", 183: "AArch64 (arm64-v8a)" };

/** อ่านตาราง .dynsym ของไฟล์ .so คืน { arch, exports, jni: [{symbol, java}], stripped } */
export function elfInfo(buf) {
  if (buf[0] !== 0x7f || buf[1] !== 0x45 || buf[2] !== 0x4c || buf[3] !== 0x46) return null;
  const is64 = buf[4] === 2, le = buf[5] === 1;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const u16 = (o) => dv.getUint16(o, le), u32 = (o) => dv.getUint32(o, le);
  const addr = (o) => (is64 ? Number(dv.getBigUint64(o, le)) : u32(o));
  const out = { arch: MACHINES[u16(18)] || "machine " + u16(18), exports: 0, jni: [], stripped: false };
  const shoff = addr(is64 ? 0x28 : 0x20), shentsize = u16(is64 ? 0x3a : 0x2e), shnum = u16(is64 ? 0x3c : 0x30);
  if (!shoff || !shnum || shoff + shnum * shentsize > buf.length) { out.stripped = true; return out; }
  const sec = (i) => {
    const s = shoff + i * shentsize;
    return is64 ? { type: u32(s + 4), offset: addr(s + 24), size: addr(s + 32), link: u32(s + 40), entsize: addr(s + 56) }
      : { type: u32(s + 4), offset: u32(s + 16), size: u32(s + 20), link: u32(s + 24), entsize: u32(s + 36) };
  };
  let found = false;
  for (let i = 0; i < shnum; i++) {
    const s = sec(i);
    if (s.type !== 11 || !s.entsize) continue; // SHT_DYNSYM
    found = true;
    const str = sec(s.link);
    const dec = new TextDecoder();
    for (let p = s.offset; p + s.entsize <= s.offset + s.size && p + s.entsize <= buf.length; p += s.entsize) {
      const nameOff = u32(p);
      const info = buf[p + (is64 ? 4 : 12)], shndx = u16(p + (is64 ? 6 : 14));
      if (!nameOff || !shndx || (info & 0xf) !== 2) continue; // เอาเฉพาะฟังก์ชันที่นิยามในไฟล์นี้
      out.exports++;
      let a = str.offset + nameOff, e = a;
      if (a >= buf.length) continue;
      while (e < buf.length && buf[e] && e - a < 512) e++;
      const symbol = dec.decode(buf.subarray(a, e));
      if (symbol.startsWith("Java_") || symbol === "JNI_OnLoad" || symbol === "JNI_OnUnload") out.jni.push({ symbol, java: jniToJava(symbol) });
    }
  }
  if (!found) out.stripped = true;
  out.jni.sort((x, y) => x.symbol.localeCompare(y.symbol));
  return out;
}

/** Java_com_example_Foo_bar → com.example.Foo.bar (ตามกฎ mangling ของ JNI) */
export function jniToJava(sym) {
  if (!sym.startsWith("Java_")) return "";
  return sym.slice(5).split("__")[0]
    .replace(/_0([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/_1/g, "\u0001").replace(/_2/g, ";").replace(/_3/g, "[")
    .replace(/_/g, ".").replace(/\u0001/g, "_");
}
