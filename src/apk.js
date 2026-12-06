// วิเคราะห์ APK ใน browser: แตก ZIP, อ่าน AndroidManifest.xml (binary XML),
// ระบุ framework, ดึง string/คลาสจาก DEX สำหรับค้นหา endpoint
import { unzipSync } from "fflate";

export function unzipApk(bytes) {
  return unzipSync(bytes);
}

// ---------------- Binary XML (AXML) ----------------
const ATTR_IDS = {
  0x01010003: "name", 0x01010001: "label", 0x01010002: "icon",
  0x0101000f: "debuggable", 0x01010010: "exported", 0x01010006: "permission",
  0x0101021b: "versionCode", 0x0101021c: "versionName", 0x0101020c: "minSdkVersion",
  0x01010270: "targetSdkVersion", 0x01010280: "allowBackup", 0x01010527: "networkSecurityConfig",
  0x010104ec: "usesCleartextTraffic", 0x01010018: "authorities", 0x01010024: "value",
  0x01010026: "scheme", 0x01010028: "host",
};

export function parseAxml(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const u16 = (o) => dv.getUint16(o, true);
  const u32 = (o) => dv.getUint32(o, true);
  let strings = [];
  let resIds = [];
  const root = { tag: "#root", attrs: {}, children: [] };
  const stack = [root];
  let off = 8; // หลัง header ของไฟล์
  while (off + 8 <= buf.length) {
    const type = u16(off), headerSize = u16(off + 2), size = u32(off + 4);
    if (size === 0) break;
    if (type === 0x0001) strings = readStringPool(buf, dv, off);
    else if (type === 0x0180) {
      const n = (size - headerSize) / 4;
      resIds = Array.from({ length: n }, (_, i) => u32(off + headerSize + i * 4));
    } else if (type === 0x0102) {
      const ext = off + 16;
      const name = strings[u32(ext + 4)];
      const attrStart = u16(ext + 8), attrSize = u16(ext + 10), attrCount = u16(ext + 12);
      const el = { tag: name, attrs: {}, children: [] };
      for (let i = 0; i < attrCount; i++) {
        const a = ext + attrStart + i * attrSize;
        const nameIdx = u32(a + 4);
        let an = strings[nameIdx];
        if (!an && resIds[nameIdx]) an = ATTR_IDS[resIds[nameIdx]] || `0x${resIds[nameIdx].toString(16)}`;
        const raw = u32(a + 8);
        const dataType = buf[a + 15];
        const data = u32(a + 16);
        let v;
        if (raw !== 0xffffffff) v = strings[raw];
        else if (dataType === 0x12) v = data !== 0;
        else if (dataType === 0x10) v = dv.getInt32(a + 16, true);
        else if (dataType === 0x11) v = "0x" + data.toString(16);
        else if (dataType === 0x01) v = "@0x" + data.toString(16);
        else if (dataType === 0x03) v = strings[data];
        else v = data;
        el.attrs[an] = v;
      }
      stack[stack.length - 1].children.push(el);
      stack.push(el);
    } else if (type === 0x0103) {
      if (stack.length > 1) stack.pop();
    }
    off += size;
  }
  return root.children[0];
}

function readStringPool(buf, dv, off) {
  const u32 = (o) => dv.getUint32(o, true);
  const headerSize = dv.getUint16(off + 2, true);
  const count = u32(off + 8);
  const flags = u32(off + 16);
  const stringsStart = u32(off + 20);
  const utf8 = (flags & 0x100) !== 0;
  const out = new Array(count);
  const dec8 = new TextDecoder("utf-8");
  const dec16 = new TextDecoder("utf-16le");
  for (let i = 0; i < count; i++) {
    let p = off + stringsStart + u32(off + headerSize + i * 4);
    if (utf8) {
      let n = buf[p++]; if (n & 0x80) p++;          // utf16 length (ข้าม)
      let len = buf[p++]; if (len & 0x80) len = ((len & 0x7f) << 8) | buf[p++];
      out[i] = dec8.decode(buf.subarray(p, p + len));
    } else {
      let len = dv.getUint16(p, true); p += 2;
      if (len & 0x8000) { len = ((len & 0x7fff) << 16) | dv.getUint16(p, true); p += 2; }
      out[i] = dec16.decode(buf.subarray(p, p + len * 2));
    }
  }
  return out;
}

export function axmlToText(el, indent = "") {
  if (!el) return "";
  const attrs = Object.entries(el.attrs).map(([k, v]) => ` ${k}="${v}"`).join("");
  if (!el.children.length) return `${indent}<${el.tag}${attrs} />\n`;
  return `${indent}<${el.tag}${attrs}>\n` + el.children.map((c) => axmlToText(c, indent + "  ")).join("") + `${indent}</${el.tag}>\n`;
}

const A = (el, k) => el.attrs[k] ?? el.attrs["android:" + k];

export function summarizeManifest(m) {
  const pkg = m.attrs.package;
  const full = (n) => (n && n.startsWith(".") ? pkg + n : n && !n.includes(".") ? pkg + "." + n : n);
  const app = m.children.find((c) => c.tag === "application") || { attrs: {}, children: [] };
  const comp = (tag) => app.children.filter((c) => c.tag === tag || c.tag === "activity-alias" && tag === "activity").map((c) => {
    const filters = c.children.filter((f) => f.tag === "intent-filter").map((f) => ({
      actions: f.children.filter((x) => x.tag === "action").map((x) => A(x, "name")),
      categories: f.children.filter((x) => x.tag === "category").map((x) => A(x, "name")),
      data: f.children.filter((x) => x.tag === "data").map((x) => [A(x, "scheme"), A(x, "host")].filter(Boolean).join("://")),
    }));
    const launcher = filters.some((f) => f.actions.includes("android.intent.action.MAIN") && f.categories.includes("android.intent.category.LAUNCHER"));
    return { name: full(A(c, "name")), exported: A(c, "exported"), launcher, filters, authorities: A(c, "authorities") };
  });
  const sdk = m.children.find((c) => c.tag === "uses-sdk");
  return {
    package: pkg,
    versionName: A(m, "versionName"),
    versionCode: A(m, "versionCode"),
    minSdk: sdk && A(sdk, "minSdkVersion"),
    targetSdk: sdk && A(sdk, "targetSdkVersion"),
    permissions: m.children.filter((c) => c.tag === "uses-permission" || c.tag === "uses-permission-sdk-23").map((c) => A(c, "name")),
    app: {
      name: full(A(app, "name")),
      debuggable: A(app, "debuggable") ?? false,
      allowBackup: A(app, "allowBackup"),
      networkSecurityConfig: A(app, "networkSecurityConfig"),
      usesCleartextTraffic: A(app, "usesCleartextTraffic"),
    },
    activities: comp("activity"),
    services: comp("service"),
    receivers: comp("receiver"),
    providers: comp("provider"),
  };
}

// ---------------- Framework ----------------
export function detectFramework(files) {
  const names = Object.keys(files);
  const has = (re) => names.some((n) => re.test(n));
  const out = [];
  if (has(/libflutter\.so$/)) out.push({ name: "Flutter (Dart)", where: "lib/*/libapp.so — ใช้ blutter หรือเน้นวิเคราะห์ขณะรัน" });
  if (has(/assets\/index\.android\.bundle$/)) {
    const b = files[names.find((n) => /index\.android\.bundle$/.test(n))];
    const hermes = b && b[0] === 0xc6 && b[1] === 0x1f && b[2] === 0xbc && b[3] === 0x03;
    out.push({ name: "React Native" + (hermes ? " (Hermes bytecode)" : " (JavaScript)"), where: hermes ? "assets/index.android.bundle — ใช้ hermes-dec" : "assets/index.android.bundle อ่านได้ตรง" });
  }
  if (has(/libil2cpp\.so$/)) out.push({ name: "Unity (IL2CPP)", where: "libil2cpp.so + global-metadata.dat — ใช้ Il2CppDumper แล้ว Ghidra" });
  else if (has(/libunity\.so$/)) out.push({ name: "Unity (Mono)", where: "assets/bin/Data/Managed/*.dll — เปิดด้วย ILSpy" });
  if (has(/assets\/www\/index\.html$/) || has(/assets\/public\/index\.html$/)) out.push({ name: "Cordova / Ionic / Capacitor", where: "assets/www หรือ assets/public — HTML + JS อ่านได้ตรง" });
  if (has(/libmonodroid\.so$/) || has(/^assemblies\//)) out.push({ name: "Xamarin / .NET MAUI", where: "assemblies/*.dll — ILSpy หรือ dnSpyEx" });
  if (!out.length) out.push({ name: "Java / Kotlin ปกติ", where: "classes*.dex — เปิดอ่านใน jadx-gui ได้เลย" });
  return out;
}

// ---------------- DEX ----------------
const LIBS = [
  ["okhttp3/", "OkHttp (HTTP client)"], ["retrofit2/", "Retrofit (REST API — หา @GET/@POST)"],
  ["androidx/room/", "Room (SQLite — หา @Entity)"], ["com/google/gson/", "Gson (JSON — @SerializedName)"],
  ["com/squareup/moshi/", "Moshi (JSON — @Json)"], ["kotlinx/serialization/", "kotlinx.serialization (JSON)"],
  ["com/google/firebase/", "Firebase"], ["com/google/android/gms/", "Google Play services"],
  ["io/realm/", "Realm (DB ใน files/)"], ["io/objectbox/", "ObjectBox (DB ใน files/)"],
  ["net/sqlcipher/", "SQLCipher (SQLite เข้ารหัส)"], ["androidx/datastore/", "DataStore (files/datastore)"],
  ["androidx/compose/", "Jetpack Compose (UI)"], ["io/ktor/", "Ktor client"], ["io/reactivex/", "RxJava"],
  ["kotlinx/coroutines/", "Kotlin Coroutines"], ["com/bumptech/glide/", "Glide (รูป)"],
  ["io/grpc/", "gRPC"], ["com/apollographql/", "Apollo GraphQL"], ["org/eclipse/paho/", "MQTT (Paho)"],
  ["com/facebook/react/", "React Native"], ["io/flutter/", "Flutter embedding"],
];

export function parseDex(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (String.fromCharCode(buf[0], buf[1], buf[2]) !== "dex") return { strings: [], types: [] };
  const sCount = dv.getUint32(0x38, true), sOff = dv.getUint32(0x3c, true);
  const tCount = dv.getUint32(0x40, true), tOff = dv.getUint32(0x44, true);
  const dec = new TextDecoder("utf-8", { fatal: false });
  const strings = new Array(sCount);
  for (let i = 0; i < sCount; i++) {
    let p = dv.getUint32(sOff + i * 4, true);
    while (buf[p] & 0x80) p++; // ข้าม uleb128 (ความยาว utf16)
    p++;
    let e = p;
    while (buf[e] !== 0) e++;
    strings[i] = dec.decode(buf.subarray(p, e));
  }
  const types = new Array(tCount);
  for (let i = 0; i < tCount; i++) types[i] = strings[dv.getUint32(tOff + i * 4, true)];
  // class_defs = คลาสที่อยู่ในไฟล์นี้จริง (types รวมคลาสของ Android ที่แค่ถูกเรียกใช้ด้วย)
  const cCount = dv.getUint32(0x60, true), cOff = dv.getUint32(0x64, true);
  const defined = new Array(cCount);
  for (let i = 0; i < cCount; i++) defined[i] = types[dv.getUint32(cOff + i * 32, true)];
  return { strings, types: defined };
}

export function analyzeDex(files) {
  const dexNames = Object.keys(files).filter((n) => /^classes\d*\.dex$/.test(n)).sort();
  const strings = new Set();
  const classes = [];
  for (const n of dexNames) {
    const d = parseDex(files[n]);
    for (const s of d.strings) strings.add(s);
    for (const t of d.types) if (t && t.startsWith("L")) classes.push(t.slice(1, -1));
  }
  const libs = LIBS.filter(([p]) => classes.some((c) => c.startsWith(p))).map(([, n]) => n);
  // package ของแอปเอง (นับจำนวนคลาสตาม prefix 3 ระดับ)
  const counts = {};
  for (const c of classes) {
    const parts = c.split("/");
    if (parts.length < 3) continue;
    const k = parts.slice(0, Math.min(3, parts.length - 1)).join(".");
    counts[k] = (counts[k] || 0) + 1;
  }
  const topPackages = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 25);
  const obfuscated = classes.filter((c) => /\/[a-z]{1,2}$/.test(c)).length / Math.max(1, classes.length);
  return { dexNames, strings: [...strings], classes, libs, topPackages, obfuscated };
}

export const SEARCH_PRESETS = [
  ["URL", "^https?://"],
  ["/api/ และ path", "(^|/)(api|v\\d)/|^/[a-z0-9_-]+/[a-z0-9_{}/-]+$"],
  ["path มี {param}", "\\{[a-zA-Z_]+\\}"],
  ["ฐานข้อมูล .db", "\\.db$|CREATE TABLE|SELECT .* FROM"],
  ["SharedPreferences", "_preferences$|prefs?$|SharedPreferences"],
  ["Header", "^(Authorization|Bearer|X-[A-Za-z-]+|Content-Type)"],
  ["MQTT/WebSocket", "^(wss?|mqtts?|tcp)://"],
];
