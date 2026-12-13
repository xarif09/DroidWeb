import { canStream, streamUrl } from "./media.js";
// ตัวจัดการไฟล์: 3 มุมมอง (รายการ / ไอคอน / คอลัมน์แบบ Finder), คัดลอก-ตัด-วาง, เปลี่ยนชื่อ, ดูตัวอย่าง/เล่นไฟล์บนหน้าเว็บ
// ใช้ได้ทั้งโหมดแอป (AgentDevice) และโหมด ADB (Device) ผ่านเมธอดชุดเดียวกัน: readdir / pull / push / sh
import { zipSync } from "fflate";

const TYPES = [
  [/\.(jpe?g|png|gif|webp|bmp|heic|heif|avif|svg)$/i, "image", "t-img", "รูปภาพ"],
  [/\.(mp4|mkv|mov|avi|webm|3gp|m4v)$/i, "movie", "t-vid", "วิดีโอ"],
  [/\.(mp3|m4a|aac|wav|flac|ogg|opus|amr)$/i, "music", "t-aud", "เสียง"],
  [/\.pdf$/i, "pdf", "t-pdf", "PDF"],
  [/\.(apk|apks|xapk)$/i, "apk", "t-apk", "แอป (APK)"],
  [/\.(zip|rar|7z|tar|gz)$/i, "zip", "t-zip", "ไฟล์บีบอัด"],
  [/\.(txt|md|json|xml|csv|log|ini|conf|html?|css|js|srt|yml|yaml|docx?|xlsx?|pptx?)$/i, "doc", "t-doc", "เอกสาร"],
];
const TEXT = /\.(txt|md|json|xml|csv|log|ini|conf|html?|css|js|srt|yml|yaml|sh|py|java|kt|c|h|cpp|properties|gradle)$/i;
const MIME = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", avif: "image/avif", svg: "image/svg+xml",
  mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime", mkv: "video/x-matroska", "3gp": "video/3gpp",
  mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", wav: "audio/wav", flac: "audio/flac", ogg: "audio/ogg", opus: "audio/ogg", pdf: "application/pdf" };
const FAV = [
  ["/sdcard", "ที่เก็บข้อมูลภายใน", "mobile"], ["/sdcard/Download", "ดาวน์โหลด", "download"], ["/sdcard/DCIM", "กล้อง", "image"],
  ["/sdcard/Pictures", "รูปภาพ", "image"], ["/sdcard/Movies", "วิดีโอ", "movie"], ["/sdcard/Music", "เพลง", "music"], ["/sdcard/Documents", "เอกสาร", "doc"],
];
const ext = (n) => (/\.([^.]+)$/.exec(n)?.[1] || "").toLowerCase();
const pj = (dir, n) => (dir.endsWith("/") ? dir : dir + "/") + n;
const parent = (p) => p.replace(/\/[^/]+\/?$/, "") || "/";
const base = (p) => p.split("/").filter(Boolean).pop() || "/";
const thumbCache = new Map(); // path|mtime -> URL ของรูปย่อ (อยู่ตลอดอายุหน้าเว็บ)
// รูปพรีวิวขนาดพอดีจอ ให้มือถือย่อมาให้ (ราว 0.2 MB แทนต้นฉบับหลาย MB) เก็บไว้ 40 รูปล่าสุด
const PREVIEW_PX = 1600, previews = new Map();
function screenSize(d, path, mtime) {
  const key = `${path}|${mtime}`;
  let p = previews.get(key);
  if (!p) {
    p = d.call("thumb", { path, px: PREVIEW_PX }).then((r) => "data:image/webp;base64," + r.data);
    previews.set(key, p);
    p.catch(() => previews.delete(key));
    if (previews.size > 40) previews.delete(previews.keys().next().value);
  }
  return p;
}
/** ย่อก่อนแสดง: รูปถ่ายที่ใหญ่พอให้คุ้ม และ HEIC ซึ่งเบราว์เซอร์เปิดเองไม่ได้ (GIF/SVG ต้องใช้ต้นฉบับ) */
const canPreview = (d, x) => !!(d.agent && d.sysinfo?.preview) && (/[.](heic|heif)$/i.test(x.name) || (/[.](jpe?g|png|webp|bmp|avif)$/i.test(x.name) && x.size > 300 * 1024));
let clip = null;              // { cut, dir, names } ของที่คัดลอก/ตัดไว้ (อยู่ข้ามการเปลี่ยนหน้า)

export function filesView(el, h) {
  const { S, $, esc, icon, fmtSize, toast, download, guard, q, LOC } = h;
  const d = S.dev;
  const store = (k, v) => { try { if (v === undefined) return localStorage.getItem("droidweb.fm." + k); localStorage.setItem("droidweb.fm." + k, v); } catch { return null; } };
  let view = store("view") || "list";
  let [sortBy, sortDir] = (store("sort") || "name:1").split(":"); sortDir = Number(sortDir) || 1;
  let hidden = store("hidden") === "1";
  let cwd = sessionStorage.getItem("droidweb.cwd") || "/sdcard";
  let cols = [], active = 0, sel = new Set(), last = -1, picking = false, filter = "", gen = 0;
  const hist = [], fwd = [];
  const urls = [];
  S.stoppers.push(() => urls.forEach((u) => URL.revokeObjectURL(u)));

  el.innerHTML = `<div class="fx" id="fx" tabindex="-1">
  <div class="fx-top">
    <button class="icon-btn" id="fxBack" title="ย้อนกลับ">${icon("back")}</button>
    <button class="icon-btn" id="fxFwd" title="ไปข้างหน้า">${icon("forward")}</button>
    <button class="icon-btn" id="fxUp" title="ขึ้นหนึ่งระดับ">${icon("up")}</button>
    <div class="crumbs" id="fxCrumbs"></div>
    <input id="fxFind" class="fx-find" placeholder="กรองชื่อ · Enter = ค้นในโฟลเดอร์ย่อย" type="search">
    <button class="icon-btn" id="fxDeep" title="ค้นในโฟลเดอร์ย่อย">${icon("search")}</button>
  </div>
  <div class="fx-tools">
    <div class="seg" id="fxView">
      <button data-v="list" title="มุมมองรายการ">${icon("viewList")}</button>
      <button data-v="icons" title="มุมมองไอคอน">${icon("viewGrid")}</button>
      <button data-v="cols" title="มุมมองคอลัมน์ (แบบ Finder)">${icon("viewCols")}</button>
    </div>
    <select id="fxSort" title="เรียงตาม"><option value="name">เรียงตามชื่อ</option><option value="mtime">เรียงตามวันที่</option><option value="size">เรียงตามขนาด</option><option value="kind">เรียงตามชนิด</option></select>
    <button class="icon-btn" id="fxDir" title="สลับลำดับ น้อยไปมาก / มากไปน้อย">${icon("sort")}</button>
    <label class="fx-chk" title="แสดงไฟล์ที่ชื่อขึ้นต้นด้วยจุด"><input type="checkbox" id="fxHid"> ไฟล์ซ่อน</label>
    <span class="fx-gap"></span>
    <button class="icon-btn" id="fxPick" title="เลือกหลายรายการ">${icon("checklist")}</button>
    <button class="icon-btn" id="fxPaste" title="วาง" hidden>${icon("paste")}</button>
    <button class="icon-btn" id="fxMk" title="โฟลเดอร์ใหม่">${icon("newFolder")}</button>
    <button class="icon-btn" id="fxNew" title="ไฟล์ข้อความใหม่">${icon("noteAdd")}</button>
    <button class="icon-btn" id="fxRe" title="รีเฟรช">${icon("refresh")}</button>
    <label class="btn" title="อัปโหลดไฟล์เข้าโฟลเดอร์นี้">${icon("upload")}<span>อัปโหลด</span><input type="file" id="fxUpl" multiple hidden></label>
    <input type="file" id="fxUplDir" webkitdirectory hidden>
  </div>
  <div id="fxProg" class="fm-prog" hidden><div class="fm-bar-fill" id="fxProgBar"></div><span id="fxProgTxt"></span></div>
  <div class="fx-body">
    <div class="fx-side" id="fxSide">${FAV.map(([p, t, ic]) => `<a href="#" data-p="${p}">${icon(ic)}<span>${t}</span></a>`).join("")}</div>
    <div class="fx-main" id="fxMain"></div>
  </div>
  <div class="fx-status"><span id="fxStat"></span></div>
  <div class="fx-sel" id="fxSel" hidden><b id="fxSelN" data-noi18n></b><span>รายการที่เลือก</span><span class="fx-gap"></span>
    <button class="icon-btn" data-c="view" title="ดูตัวอย่าง / เล่น">${icon("eye")}</button>
    <button class="icon-btn" data-c="dl" title="ดาวน์โหลด">${icon("download")}</button>
    <button class="icon-btn" data-c="copy" title="คัดลอก">${icon("copy")}</button>
    <button class="icon-btn" data-c="cut" title="ตัด (ย้าย)">${icon("cut")}</button>
    <button class="icon-btn" data-c="ren" title="เปลี่ยนชื่อ">${icon("edit")}</button>
    <button class="icon-btn" data-c="info" title="ข้อมูล">${icon("info")}</button>
    <button class="icon-btn danger" data-c="rm" title="ลบ">${icon("del")}</button>
    <button class="icon-btn" data-c="clr" title="ยกเลิกการเลือก">${icon("close")}</button></div>
  <div class="fm-drop" id="fxDrop">${icon("upload")}<div>วางไฟล์เพื่ออัปโหลดเข้า <b id="fxDropTo" data-noi18n></b></div></div>
  <div class="ctx fx-ctx" id="fxCtx" hidden></div>
  <div class="fx-modal" id="fxModal" hidden></div></div>`;
  const fx = $("#fx"), main = $("#fxMain");
  $("#fxSort").value = sortBy; $("#fxHid").checked = hidden;

  // ---------- ข้อมูล ----------
  const kind = (x) => (x.dir ? ["folder", "t-dir", "โฟลเดอร์"] : (TYPES.find(([re]) => re.test(x.name)) || [0, "file", "t-file", "ไฟล์"]).slice(1));
  const when = (x) => (x.mtime ? new Date(x.mtime * 1000).toLocaleString(LOC(), { dateStyle: "short", timeStyle: "short" }) : "");
  const list = async (path) => (await d.readdir(path)).filter((x) => x.name !== "." && x.name !== "..")
    .map((x) => ({ name: x.name, dir: x.type === 4 || x.type === 10, size: Number(x.size) || 0, mtime: Number(x.mtime) || 0 }));
  const shown = (c) => {
    const f = filter.toLowerCase();
    const cmp = { name: (a, b) => a.name.localeCompare(b.name, "th", { numeric: true }), mtime: (a, b) => a.mtime - b.mtime, size: (a, b) => a.size - b.size,
      kind: (a, b) => ext(a.name).localeCompare(ext(b.name)) || a.name.localeCompare(b.name, "th", { numeric: true }) }[sortBy];
    return c.ents.filter((x) => (hidden || !x.name.startsWith(".")) && (!f || x.name.toLowerCase().includes(f))).sort((a, b) => b.dir - a.dir || sortDir * cmp(a, b));
  };
  const cur = () => cols[active] || cols[0];
  const picked = () => { const c = cur(); return c ? c.ents.filter((x) => sel.has(x.name)) : []; };
  const prog = (txt, frac) => { $("#fxProg").hidden = !txt; $("#fxProgTxt").textContent = txt || ""; $("#fxProgBar").style.width = Math.round((frac || 0) * 100) + "%"; };

  // คำสั่งไฟล์: โหมดแอปใช้คำสั่งของแอป (แอปรุ่นเก่าที่ยังไม่มีคำสั่งนั้นจะถอยไปใช้ shell), โหมด ADB ใช้ shell
  const sh = async (cmd) => { const o = (await d.sh(cmd)).trim(); if (o) throw new Error(o); };
  const viaApp = async (op, args, fallback) => {
    if (!d.agent) return fallback();
    try { return await d.call(op, args); } catch (e) { if (/unknown op/.test(e.message)) return fallback(); throw e; }
  };
  const fs = {
    mv: (a, b) => viaApp("mv", { from: a, to: b }, () => sh(`mv -n ${q(a)} ${q(b)}`)),
    cp: (a, b) => viaApp("cp", { from: a, to: b }, () => sh(`cp -r ${q(a)} ${q(b)}`)),
    rm: (p) => (d.agent ? d.rm(p) : d.adb.rm(p, { recursive: true, force: true })),
    mkdir: (p) => (d.agent ? d.mkdir(p) : sh(`mkdir -p ${q(p)}`)),
    du: (p) => viaApp("du", { path: p }, async () => ({ size: (parseInt(await d.sh(`du -sk ${q(p)}`), 10) || 0) * 1024 })),
  };
  const freeName = (name, taken) => {
    if (!taken.has(name)) return name;
    const m = /^(.*?)(\.[^.]*)?$/.exec(name);
    for (let i = 2; ; i++) { const n = `${m[1]} (${i})${m[2] || ""}`; if (!taken.has(n)) return n; }
  };

  // ---------- นำทาง ----------
  const nav = (path, push = true) => guard(async () => {
    const g = ++gen;
    let next;
    try {
    if (view === "cols") {
      const root = path === "/sdcard" || path.startsWith("/sdcard/") ? "/sdcard" : "/";
      const parts = path.slice(root.length).split("/").filter(Boolean);
      const paths = [root, ...parts.map((_, i) => pj(root, parts.slice(0, i + 1).join("/")))];
      const lists = await Promise.all(paths.map(list));
      next = paths.map((p, i) => ({ path: p, ents: lists[i], pick: parts[i] || null }));
    } else next = [{ path, ents: await list(path), pick: null }];
    } catch (e) { if (!cols.length && path !== "/sdcard") return nav("/sdcard", false); throw e; }   // โฟลเดอร์ที่จำไว้หายไปแล้ว
    if (g !== gen) return;
    if (push && cwd !== path) { hist.push(cwd); fwd.length = 0; }
    cwd = path; cols = next; active = cols.length - 1; sel.clear(); last = -1;
    sessionStorage.setItem("droidweb.cwd", cwd);
    render();
  });
  const refresh = () => guard(async () => {
    const g = ++gen;
    const lists = await Promise.all(cols.map((c) => list(c.path).catch(() => null)));
    if (g !== gen) return;
    const cut = lists.findIndex((l, i) => !l || (i > 0 && !lists[i - 1].some((x) => x.dir && x.name === cols[i - 1].pick)));
    lists.forEach((l, i) => { if (l) cols[i].ents = l; });
    if (cut > 0) { cols.length = cut; cols[cut - 1].pick = null; cwd = cols[cut - 1].path; active = Math.min(active, cut - 1); }
    else if (cut === 0) return nav("/sdcard", false);
    const names = new Set(cur().ents.map((x) => x.name));
    for (const n of [...sel]) if (!names.has(n)) sel.delete(n);
    render();
  });

  // ---------- วาด ----------
  const thumbable = (x) => !x.dir && (d.agent ? /\.(jpe?g|png|gif|webp|bmp|heic|heif|avif|mp4|mkv|mov|webm|3gp|m4v)$/i.test(x.name) : /\.(jpe?g|png|gif|webp|bmp)$/i.test(x.name) && x.size <= 3 * 1048576);
  const item = (x, ci, mode) => {
    const [ic, cls] = kind(x), c = cols[ci];
    const on = ci === active && sel.has(x.name), pk = c.pick === x.name && !on;
    const th = thumbable(x) ? ` data-th="${esc(pj(c.path, x.name))}|${x.mtime}"` : "";
    const head = `<div class="it ${mode} ${cls}${on ? " on" : ""}${pk ? " pick" : ""}${clip?.cut && clip.dir === c.path && clip.names.includes(x.name) ? " cutting" : ""}" data-n="${esc(x.name)}" data-c="${ci}" draggable="true" title="${esc(x.name)}" data-noi18n>
      <div class="th"${th}>${icon(ic, "big")}</div><div class="nm">${esc(x.name)}</div>`;
    if (mode === "row") return head + `<div class="meta">${x.dir ? "" : fmtSize(x.size)}</div><div class="meta dt">${when(x)}</div></div>`;
    if (mode === "col") return head + (x.dir ? icon("chevron", "sm") : "") + `</div>`;
    return head + `<div class="meta">${x.dir ? "" : fmtSize(x.size)}</div></div>`;
  };
  const emptyBox = `<div class="fx-empty">${icon("folder", "big")}<div>โฟลเดอร์ว่าง หรือไม่มีสิทธิ์อ่าน</div></div>`;
  let slide = 0;
  const render = () => {
    const parts = cwd.split("/").filter(Boolean);
    $("#fxCrumbs").innerHTML = `<a href="#" data-p="/">/</a>` + parts.map((p, i) => `${icon("chevron", "sm")}<a href="#" data-p="/${esc(parts.slice(0, i + 1).join("/"))}"${p === "sdcard" ? "" : " data-noi18n"}>${esc(p === "sdcard" ? "ที่เก็บข้อมูลภายใน" : p)}</a>`).join("");
    $("#fxDropTo").textContent = cwd;
    $("#fxSide").querySelectorAll("a").forEach((a) => a.classList.toggle("on", a.dataset.p === cwd));
    $("#fxView").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === view));
    $("#fxBack").disabled = !hist.length; $("#fxFwd").disabled = !fwd.length; $("#fxUp").disabled = cwd === "/";
    $("#fxPaste").hidden = !clip; $("#fxPick").classList.toggle("on", picking);
    $("#fxDir").classList.toggle("flip", sortDir < 0);
    if (view === "cols") {
      const one = picked().length === 1 && !picked()[0].dir ? picked()[0] : null;
      main.className = "fx-main fx-cols";
      // วาดใหม่แล้วต้องอยู่ที่เดิม: จำตำแหน่งเลื่อนของแต่ละคอลัมน์ตามโฟลเดอร์
      const tops = new Map([...main.querySelectorAll(".fx-col[data-path]")].map((n) => [n.dataset.path, n.scrollTop])), left = main.scrollLeft;
      main.innerHTML = cols.map((c, ci) => `<div class="fx-col${ci === active ? " act" : ""}" data-col="${ci}" data-path="${esc(c.path)}">${shown(c).map((x) => item(x, ci, "col")).join("") || emptyBox}</div>`).join("")
        + (one ? `<div class="fx-col fx-prev">${preview(one, cur().path)}</div>` : "");
      main.querySelectorAll(".fx-col[data-path]").forEach((n) => { n.scrollTop = tops.get(n.dataset.path) || 0; });
      main.scrollTo({ left, behavior: "instant" });
      // เลื่อนไปคอลัมน์ขวาสุด ; คลิกไฟล์ให้รอก่อน ไม่งั้นไฟล์ขยับหนีเมาส์ระหว่างดับเบิลคลิก
      clearTimeout(slide);
      slide = setTimeout(() => { main.scrollLeft = main.scrollWidth; }, one ? 450 : 0);
    } else {
      const c = cols[0], rows = c ? shown(c) : [];
      main.className = "fx-main " + (view === "icons" ? "fx-icons" : "fx-list");
      const hd = (k, t, cls = "") => `<div class="${cls}" data-s="${k}"><span>${t}</span><span data-noi18n>${sortBy === k ? (sortDir > 0 ? " ▲" : " ▼") : ""}</span></div>`;
      main.innerHTML = (view === "list" ? `<div class="fx-head"><div></div>${hd("name", "ชื่อ")}${hd("size", "ขนาด", "meta")}${hd("mtime", "แก้ไขล่าสุด", "meta dt")}</div>` : "")
        + (rows.map((x) => item(x, 0, view === "icons" ? "ico" : "row")).join("") || emptyBox);
    }
    const c = cur(), n = c ? shown(c).length : 0;
    $("#fxStat").innerHTML = `<span data-noi18n>${n}</span> <span>รายการ</span>` + (c && n < c.ents.length ? ` · <span>ซ่อนอยู่</span> <span data-noi18n>${c.ents.length - n}</span>` : "");
    showSel(); fillThumbs();
  };
  const preview = (x, dir) => {
    const [ic, , label] = kind(x);
    return `<div class="pv"><div class="th big"${thumbable(x) ? ` data-th="${esc(pj(dir, x.name))}|${x.mtime}"` : ""}>${icon(ic, "big")}</div>
      <b data-noi18n>${esc(x.name)}</b><div class="muted small"><span>${label}</span> · <span data-noi18n>${fmtSize(x.size)}</span></div><div class="muted small" data-noi18n>${when(x)}</div>
      <div class="row"><button class="sm" data-pv="view">${icon("eye")}เปิดดู</button><button class="ghost sm" data-pv="dl">${icon("download")}ดาวน์โหลด</button></div></div>`;
  };
  const showSel = () => {
    main.querySelectorAll(".it").forEach((t) => t.classList.toggle("on", Number(t.dataset.c) === active && sel.has(t.dataset.n)));
    $("#fxSel").hidden = !sel.size; $("#fxSelN").textContent = sel.size;
    const one = sel.size === 1;
    $("#fxSel").querySelector('[data-c="ren"]').hidden = !one; $("#fxSel").querySelector('[data-c="info"]').hidden = !one; $("#fxSel").querySelector('[data-c="view"]').hidden = !one;
  };

  // รูปย่อ: โหมดแอปให้มือถือย่อรูป/วิดีโอให้ (เร็วและรองรับ HEIC), โหมด ADB ดึงเฉพาะรูปเล็ก
  let thumbGen = 0;
  const fillThumbs = async () => {
    const g = ++thumbGen;
    const todo = [...main.querySelectorAll("[data-th]")].slice(0, 300);
    const put = (t, u) => { if (t.isConnected) { t.innerHTML = `<img src="${u}" alt="" loading="lazy">`; t.classList.add("has"); } };
    const jobs = todo.filter((t) => { const u = thumbCache.get(t.dataset.th); if (u) put(t, u); return !u; });
    const work = async () => {
      for (;;) {
        const t = jobs.shift(); if (!t || g !== thumbGen || !main.isConnected) return;
        const key = t.dataset.th, path = key.slice(0, key.lastIndexOf("|"));
        try {
          let u;
          if (d.agent) {
            try { u = "data:image/webp;base64," + (await d.call("thumb", { path, px: 256 })).data; }
            catch (e) { if (!/unknown op/.test(e.message) || !/\.(jpe?g|png|gif|webp|bmp)$/i.test(path)) continue; }
          }
          if (!u) u = URL.createObjectURL(new Blob([await d.pull(path)]));
          thumbCache.set(key, u); put(t, u);
        } catch { /* ข้ามไฟล์ที่ทำรูปย่อไม่ได้ */ }
      }
    };
    await Promise.all(Array.from({ length: d.agent ? 6 : 3 }, work));
  };

  // ---------- หน้าต่างเล็ก ----------
  const modal = $("#fxModal");
  const closeModal = () => { modal.hidden = true; modal.innerHTML = ""; modal.onclick = null; };
  const dialog = (html, wide) => { modal.innerHTML = `<div class="fx-dlg${wide ? " wide" : ""}">${html}</div>`; modal.hidden = false; modal.onclick = (e) => { if (e.target === modal) closeModal(); }; return modal.firstChild; };
  const ask = (title, value = "", okText = "ตกลง") => new Promise((res) => {
    const b = dialog(`<h3>${title}</h3><input id="fxAsk" data-noi18n><div class="row end"><button class="ghost" data-x>ยกเลิก</button><button data-ok>${okText}</button></div>`);
    const inp = b.querySelector("input"); inp.value = value; inp.focus();
    const dot = value.lastIndexOf("."); inp.setSelectionRange(0, dot > 0 ? dot : value.length);
    const done = (v) => { closeModal(); res(v); };
    b.querySelector("[data-ok]").onclick = () => done(inp.value.trim());
    b.querySelector("[data-x]").onclick = () => done(null);
    inp.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") done(inp.value.trim()); if (e.key === "Escape") done(null); };
    modal.onclick = (e) => { if (e.target === modal) done(null); };
  });
  const sure = (title, text, okText) => new Promise((res) => {
    const b = dialog(`<h3>${title}</h3><p>${text}</p><div class="row end"><button class="ghost" data-x>ยกเลิก</button><button class="danger-btn" data-ok>${okText}</button></div>`);
    const done = (v) => { closeModal(); res(v); };
    b.querySelector("[data-ok]").onclick = () => done(true); b.querySelector("[data-x]").onclick = () => done(false);
    modal.onclick = (e) => { if (e.target === modal) done(false); };
    b.querySelector("[data-ok]").focus();
  });
  const badName = (n) => !n || n === "." || n === ".." || /[/\\\0]/.test(n);

  // ---------- การกระทำ ----------
  const pullOne = (dir, x) => d.pull(pj(dir, x.name), (got) => prog(`ดาวน์โหลด ${x.name} ${fmtSize(got)}`, x.size ? got / x.size : 0));
  const zipDir = async (dir, x) => {
    const out = {}; let total = 0;
    const walk = async (p, rel) => {
      for (const f of await list(p)) {
        if (f.dir) await walk(pj(p, f.name), rel + f.name + "/");
        else {
          total += f.size; if (total > 1024 * 1048576) throw new Error("โฟลเดอร์นี้ใหญ่เกิน 1 GB — เข้าไปเลือกดาวน์โหลดเป็นส่วน ๆ แทน");
          out[rel + f.name] = [await d.pull(pj(p, f.name), (got) => prog(`ดาวน์โหลด ${rel}${f.name} ${fmtSize(got)}`, f.size ? got / f.size : 0)), { level: 0 }];
        }
      }
    };
    await walk(pj(dir, x.name), "");
    prog("กำลังรวมเป็นไฟล์ zip…", 1);
    return zipSync(out);
  };
  const dl = (items, dir = cur().path) => guard(async () => {
    try { for (const x of items) download(x.dir ? x.name + ".zip" : x.name, x.dir ? await zipDir(dir, x) : await pullOne(dir, x)); } finally { prog(""); }
  });
  const rm = async (items) => {
    if (!items.length) return;
    const dir = cur().path;
    if (!await sure("ลบถาวร?", items.length === 1 ? `<span data-noi18n>${esc(items[0].name)}</span>` : `<span data-noi18n>${items.length}</span> <span>รายการ</span>`, "ลบ")) return;
    guard(async () => { for (const x of items) await fs.rm(pj(dir, x.name)); toast(`ลบ ${items.length} รายการแล้ว`, "ok"); refresh(); });
  };
  const rename = async (x) => {
    const dir = cur().path, n = await ask("เปลี่ยนชื่อ", x.name, "เปลี่ยนชื่อ");
    if (n === null || n === x.name) return;
    if (badName(n)) return toast("ชื่อนี้ใช้ไม่ได้", "error");
    if (cur().ents.some((e) => e.name === n)) return toast("มีชื่อนี้อยู่แล้วในโฟลเดอร์นี้", "error");
    guard(async () => { await fs.mv(pj(dir, x.name), pj(dir, n)); sel.clear(); sel.add(n); if (cur().pick === x.name) { cols.length = active + 1; cur().pick = null; cwd = dir; } refresh(); });
  };
  const setClip = (cut) => { clip = { cut, dir: cur().path, names: picked().map((x) => x.name) }; toast(cut ? "ตัดแล้ว — ไปที่โฟลเดอร์ปลายทางแล้วกดวาง" : "คัดลอกแล้ว — ไปที่โฟลเดอร์ปลายทางแล้วกดวาง"); render(); };
  const transfer = (names, from, to, cut) => guard(async () => {
    if (cut && from === to) return;
    if (names.some((n) => to === pj(from, n) || to.startsWith(pj(from, n) + "/"))) throw new Error("วางโฟลเดอร์ลงในตัวมันเองไม่ได้");
    const taken = new Set((await list(to)).map((x) => x.name));
    try {
      for (const [i, n] of names.entries()) {
        const t = freeName(n, taken); taken.add(t);
        prog(`${cut ? "กำลังย้าย" : "กำลังคัดลอก"} ${n} (${i + 1}/${names.length})`, i / names.length);
        await (cut ? fs.mv : fs.cp)(pj(from, n), pj(to, t));
      }
    } finally { prog(""); }
    toast(cut ? `ย้าย ${names.length} รายการแล้ว` : `คัดลอก ${names.length} รายการแล้ว`, "ok");
    if (cut && clip?.cut) clip = null;
    refresh();
  });
  const paste = () => clip && transfer(clip.names, clip.dir, cwd, clip.cut);
  const mk = async () => {
    const n = await ask("โฟลเดอร์ใหม่", "โฟลเดอร์ใหม่", "สร้าง");
    if (n === null) return; if (badName(n)) return toast("ชื่อนี้ใช้ไม่ได้", "error");
    guard(async () => { await fs.mkdir(pj(cwd, n)); refresh(); });
  };
  const newFile = async () => {
    const n = await ask("ไฟล์ข้อความใหม่", "ไฟล์ใหม่.txt", "สร้าง");
    if (n === null) return; if (badName(n)) return toast("ชื่อนี้ใช้ไม่ได้", "error");
    guard(async () => {
      if ((await list(cwd)).some((x) => x.name === n)) throw new Error("มีชื่อนี้อยู่แล้วในโฟลเดอร์นี้");
      await d.push(pj(cwd, n), new File([""], n)); refresh();
    });
  };
  const upload = async (files) => {
    if (!files.length) return;
    const to = cwd, made = new Set();
    try {
      for (const [i, f] of files.entries()) {
        const rel = f.webkitRelativePath || f.name;
        const dir = rel.includes("/") ? pj(to, rel.slice(0, rel.lastIndexOf("/"))) : null;
        if (dir && !d.agent && !made.has(dir)) { made.add(dir); await fs.mkdir(dir); }
        await d.push(pj(to, rel), f, (s, t) => prog(`อัปโหลด ${f.name} (${i + 1}/${files.length})`, t ? s / t : 1));
      }
    } finally { prog(""); }
    toast(`อัปโหลด ${files.length} ไฟล์แล้ว`, "ok"); refresh();
  };
  const info = (x) => {
    const dir = cur().path, path = pj(dir, x.name), [, , label] = kind(x);
    const b = dialog(`<h3 data-noi18n>${esc(x.name)}</h3><table class="fx-info">
      <tr><td>ชนิด</td><td>${label}</td></tr><tr><td>ขนาด</td><td id="fxDu">${x.dir ? "…" : fmtSize(x.size) + ` (${x.size.toLocaleString()} B)`}</td></tr>
      <tr><td>แก้ไขล่าสุด</td><td data-noi18n>${when(x) || "-"}</td></tr><tr><td>ที่อยู่</td><td data-noi18n><code>${esc(path)}</code></td></tr></table>
      <div class="row end"><button class="ghost" data-cp>คัดลอกที่อยู่</button><button data-x>ปิด</button></div>`);
    b.querySelector("[data-x]").onclick = closeModal;
    b.querySelector("[data-cp]").onclick = () => guard(async () => { await navigator.clipboard.writeText(path); toast("คัดลอกที่อยู่แล้ว", "ok"); });
    if (x.dir) fs.du(path).then((r) => { const t = b.querySelector("#fxDu"); if (t) t.innerHTML = fmtSize(r.size) + (r.files !== undefined ? ` · ${r.files} <span>ไฟล์</span>` : ""); }).catch(() => { const t = b.querySelector("#fxDu"); if (t) t.textContent = "-"; });
  };

  // ดูตัวอย่าง / เล่นไฟล์บนหน้าเว็บ (ดึงไฟล์มาที่เบราว์เซอร์ ไม่ได้เปิดบนจอมือถือ)
  const quick = (x, dir = cur().path) => guard(async () => {
    const [ic, cls, label] = kind(x), e = ext(x.name), isText = TEXT.test(x.name);
    const playable = cls === "t-img" || cls === "t-vid" || cls === "t-aud" || cls === "t-pdf" || isText;
    const sibs = (cols.find((c) => c.path === dir) ? shown(cols.find((c) => c.path === dir)) : []).filter((s) => !s.dir);
    const at = sibs.findIndex((s) => s.name === x.name);
    const b = dialog(`<div class="ql-bar"><b data-noi18n>${esc(x.name)}</b><span class="muted small" data-noi18n>${fmtSize(x.size)}</span><span class="fx-gap"></span>
      <button class="icon-btn" data-q="prev" title="ไฟล์ก่อนหน้า" ${at > 0 ? "" : "disabled"}>${icon("back")}</button><button class="icon-btn" data-q="next" title="ไฟล์ถัดไป" ${at >= 0 && at < sibs.length - 1 ? "" : "disabled"}>${icon("forward")}</button>
      <button class="ghost sm" data-q="full" hidden>ดูขนาดเต็ม</button><button class="icon-btn" data-q="dl" title="ดาวน์โหลด">${icon("download")}</button><button class="icon-btn" data-q="x" title="ปิด">${icon("close")}</button></div>
      <div class="ql-body" id="qlBody"><div class="muted" id="qlMsg">กำลังโหลด…</div></div>`, true);
    let url = null, alive = true, release = null;
    const end = () => { alive = false; if (url) URL.revokeObjectURL(url); release?.(); closeModal(); document.removeEventListener("keydown", key, true); };
    const step = (k) => { const n = sibs[at + k]; if (n) { end(); quick(n, dir); } };
    const key = (ev) => { if (ev.key === "Escape") end(); else if (ev.key === "ArrowLeft") step(-1); else if (ev.key === "ArrowRight") step(1); else return; ev.stopPropagation(); ev.preventDefault(); };
    document.addEventListener("keydown", key, true);
    modal.onclick = (ev) => { if (ev.target === modal) end(); };
    b.querySelector(".ql-bar").onclick = (ev) => { const a = ev.target.closest("[data-q]")?.dataset.q; if (a === "x") end(); if (a === "dl") dl([x], dir); if (a === "prev") step(-1); if (a === "next") step(1); };
    const body = b.querySelector("#qlBody"), msg = (t) => { body.innerHTML = `<div class="ql-none">${icon(ic, "big")}<div>${t}</div></div>`; };
    if (!playable) return msg(`<span>${label}</span> — <span>เปิดดูบนหน้าเว็บไม่ได้ กดปุ่มดาวน์โหลดด้านบนแทน</span>`);
    if (isText && x.size > 2 * 1048576) return msg("ไฟล์ข้อความใหญ่เกิน 2 MB — กดปุ่มดาวน์โหลดด้านบนแทน");
    if (cls === "t-img" && canPreview(d, x)) {
      const path = pj(dir, x.name), small = thumbCache.get(`${path}|${x.mtime}`);
      if (small) body.innerHTML = `<img src="${small}" alt="" class="ql-blur">`;   // มีรูปย่ออยู่แล้ว: เห็นทันทีระหว่างรอ
      const u = await screenSize(d, path, x.mtime).catch(() => null);
      if (!alive) return;
      if (u) {
        body.innerHTML = `<img src="${u}" alt="">`;
        // โหลดรูปข้าง ๆ ไว้ก่อน กดลูกศรแล้วขึ้นทันที
        for (const n of [sibs[at + 1], sibs[at - 1]]) if (n && canPreview(d, n)) screenSize(d, pj(dir, n.name), n.mtime).catch(() => {});
        if (/^(heic|heif)$/.test(e)) return;
        const full = b.querySelector('[data-q="full"]');
        full.hidden = false;
        await new Promise((r) => (full.onclick = r));
        if (!alive) return;
        full.disabled = true;
        const big = await d.pull(path, (got) => { if (alive) full.textContent = Math.round(got * 100 / x.size) + "%"; });
        if (!alive) return;
        full.hidden = true;
        url = URL.createObjectURL(new Blob([big], { type: MIME[e] || "" }));
        body.innerHTML = `<img src="${url}" alt="">`;
        return;
      }
      body.innerHTML = `<div class="muted" id="qlMsg">กำลังโหลด…</div>`;
    }
    if (/^(heic|heif)$/.test(e)) return msg("เบราว์เซอร์เปิดรูป HEIC ไม่ได้ — กดปุ่มดาวน์โหลดด้านบนแทน");
    const bad = () => msg("เบราว์เซอร์เล่นไฟล์ชนิดนี้ไม่ได้ — กดปุ่มดาวน์โหลดด้านบนแทน");
    // วิดีโอ/เพลง: เล่นแบบสตรีม (ดึงทีละช่วง เริ่มเล่นทันที กรอได้) ถ้าทำไม่ได้จึงค่อยดึงทั้งไฟล์
    if ((cls === "t-vid" || cls === "t-aud") && x.size > 0 && (await canStream(d))) {
      if (!alive) return;
      const s = streamUrl(d, pj(dir, x.name), x.size, MIME[e] || "");
      release = s.release;
      body.innerHTML = cls === "t-vid" ? `<video src="${s.url}" controls autoplay playsinline></video>` : `<div class="ql-none">${icon("music", "big")}<audio src="${s.url}" controls autoplay></audio></div>`;
      const m = body.querySelector("video, audio");
      const started = await new Promise((r) => { m.addEventListener("loadedmetadata", () => r(true), { once: true }); m.addEventListener("error", () => r(false), { once: true }); });
      if (!alive) return;
      if (started) { m.addEventListener("error", bad); return; }
      // สตรีมไม่ขึ้น (เช่นเบราว์เซอร์ไม่ยอม): ถอยไปดึงทั้งไฟล์แบบเดิม
      release(); release = null;
      body.innerHTML = `<div class="muted" id="qlMsg">กำลังโหลด…</div>`;
    }
    const bytes = await d.pull(pj(dir, x.name), (got) => { const m = b.querySelector("#qlMsg"); if (m) m.textContent = `${fmtSize(got)} / ${fmtSize(x.size)}`; });
    if (!alive) return;
    if (isText) { body.innerHTML = `<pre class="ql-text" data-noi18n></pre>`; body.firstChild.textContent = new TextDecoder().decode(bytes); return; }
    url = URL.createObjectURL(new Blob([bytes], { type: MIME[e] || "" }));
    if (cls === "t-img") body.innerHTML = `<img src="${url}" alt="">`;
    else if (cls === "t-vid") body.innerHTML = `<video src="${url}" controls autoplay playsinline></video>`;
    else if (cls === "t-aud") body.innerHTML = `<div class="ql-none">${icon("music", "big")}<audio src="${url}" controls autoplay></audio></div>`;
    else body.innerHTML = `<iframe src="${url}" title="PDF"></iframe>`;
    body.querySelector("img, video, audio")?.addEventListener("error", bad);
  });
  // ---------- ค้นหาลึกลงไปในโฟลเดอร์ย่อยของโฟลเดอร์ที่เปิดอยู่ ----------
  const deep = () => guard(async () => {
    const word = $("#fxFind").value.trim();
    if (!word) { $("#fxFind").focus(); return toast("พิมพ์คำที่จะค้นในช่องค้นหาก่อน"); }
    const from = cwd;
    const b = dialog(`<h3>ค้นหา “<span data-noi18n>${esc(word)}</span>”</h3><div class="small muted" data-noi18n>${esc(from)}</div><div class="fx-found" id="fxFound"><div class="muted">กำลังค้นหา…</div></div>
      <div class="row end"><button data-x>ปิด</button></div>`);
    b.querySelector("[data-x]").onclick = closeModal;
    let found, more = false;
    if (d.agent && d.sysinfo?.find) {
      const r = await d.call("find", { path: from, q: word, max: 300 });
      found = r.entries.map((x) => ({ name: x.name, dir: x.dir, size: x.size, mtime: Math.floor(x.mtime / 1000), parent: x.parent })); more = r.more;
    } else {   // โหมด ADB หรือแอปรุ่นเก่า: ใช้คำสั่ง find ของเครื่อง (ได้เฉพาะชื่อและตำแหน่ง)
      const out = await d.sh(`find ${q(from)} -iname ${q("*" + word + "*")} 2>/dev/null | head -n 300`);
      found = out.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("/") && l !== from).map((l) => ({ name: base(l), dir: false, size: 0, mtime: 0, parent: parent(l), unknown: true }));
      more = found.length >= 300;
    }
    const box = b.querySelector("#fxFound"); if (!box) return;
    box.innerHTML = found.map((x, i) => { const [ic, cls] = kind(x); return `<a href="#" class="it row ${cls}" data-i="${i}"><div class="th">${icon(ic)}</div><div class="nm"><span data-noi18n>${esc(x.name)}</span><div class="small muted" data-noi18n>${esc(x.parent)}</div></div><div class="meta">${x.dir || x.unknown ? "" : fmtSize(x.size)}</div></a>`; }).join("")
      || `<div class="muted">ไม่พบชื่อที่ตรงกัน</div>`;
    if (more) box.insertAdjacentHTML("beforeend", `<div class="small muted">แสดงเฉพาะ 300 รายการแรก — พิมพ์คำให้เจาะจงขึ้น</div>`);
    box.onclick = (e) => {
      const a = e.target.closest("[data-i]"); if (!a) return;
      e.preventDefault();
      const x = found[+a.dataset.i];
      closeModal(); $("#fxFind").value = ""; filter = "";
      if (x.dir) return nav(pj(x.parent, x.name));
      nav(x.parent).then(() => { const hit = cur()?.ents.find((y) => y.name === x.name); if (hit) hit.dir ? nav(pj(x.parent, x.name)) : quick(hit); });
    };
  });
  const open = (x, ci = active) => { if (x.dir) nav(pj(cols[ci].path, x.name)); else quick(x, cols[ci].path); };

  // ---------- เลือก / คลิก ----------
  const colPick = (ci, x) => {
    active = ci; sel.clear(); sel.add(x.name); cols.length = ci + 1; last = shown(cols[ci]).indexOf(x);
    if (!x.dir) { cols[ci].pick = null; cwd = cols[ci].path; sessionStorage.setItem("droidweb.cwd", cwd); return render(); }
    cols[ci].pick = x.name;
    const path = pj(cols[ci].path, x.name);
    guard(async () => {
      const g = ++gen, ents = await list(path);
      if (g !== gen) return;
      if (cwd !== path) { hist.push(cwd); fwd.length = 0; }
      cols.push({ path, ents, pick: null }); cwd = path; sessionStorage.setItem("droidweb.cwd", cwd); render();
    });
    render();
  };
  main.onclick = (e) => {
    const s = e.target.closest("[data-s]");
    if (s) { if (sortBy === s.dataset.s) sortDir = -sortDir; else { sortBy = s.dataset.s; sortDir = 1; } store("sort", sortBy + ":" + sortDir); $("#fxSort").value = sortBy; return render(); }
    const pv = e.target.closest("[data-pv]");
    if (pv) { const x = picked()[0]; if (x) pv.dataset.pv === "dl" ? dl([x]) : quick(x); return; }
    const t = e.target.closest(".it");
    if (e.target.closest(".fx-prev")) return;
    if (!t) { const col = e.target.closest("[data-col]"); if (col) active = Number(col.dataset.col); sel.clear(); picking = false; return render(); }
    const ci = Number(t.dataset.c), c = cols[ci], rows = shown(c), x = c.ents.find((v) => v.name === t.dataset.n), idx = rows.indexOf(x);
    const touch = e.pointerType === "touch" || e.pointerType === "pen";
    if (ci !== active) { active = ci; sel.clear(); }
    if (picking || e.ctrlKey || e.metaKey) { sel.has(x.name) ? sel.delete(x.name) : sel.add(x.name); last = idx; return view === "cols" ? render() : showSel(); }
    if (e.shiftKey && last >= 0) { rows.slice(Math.min(last, idx), Math.max(last, idx) + 1).forEach((v) => sel.add(v.name)); return view === "cols" ? render() : showSel(); }
    if (view === "cols") return colPick(ci, x);
    if (touch) return open(x, ci);
    sel.clear(); sel.add(x.name); last = idx; showSel();
  };
  main.ondblclick = (e) => {
    const t = e.target.closest(".it"); if (!t || picking) return;
    const ci = Number(t.dataset.c), x = cols[ci].ents.find((v) => v.name === t.dataset.n);
    if (view === "cols" && x.dir) return; // คลิกเดียวเปิดคอลัมน์ไปแล้ว
    open(x, ci);
  };

  // ---------- เมนูคลิกขวา / แตะค้าง ----------
  const ctx = $("#fxCtx");
  const hideCtx = () => (ctx.hidden = true);
  const act = {
    open: () => open(picked()[0]), view: () => quick(picked()[0]), dl: () => dl(picked()), copy: () => setClip(false), cut: () => setClip(true),
    dup: () => transfer(picked().map((x) => x.name), cur().path, cur().path, false), ren: () => rename(picked()[0]), info: () => info(picked()[0]),
    path: () => guard(async () => { await navigator.clipboard.writeText(pj(cur().path, picked()[0].name)); toast("คัดลอกที่อยู่แล้ว", "ok"); }),
    rm: () => rm(picked()), clr: () => { sel.clear(); picking = false; render(); }, pick: () => { picking = true; render(); },
    paste, mk, newFile, upl: () => $("#fxUpl").click(), uplDir: () => $("#fxUplDir").click(), re: refresh,
    all: () => { shown(cur()).forEach((x) => sel.add(x.name)); showSel(); },
  };
  main.oncontextmenu = (e) => {
    e.preventDefault();
    const t = e.target.closest(".it"), m = (c, ic, text, cls = "") => `<button data-c="${c}" class="${cls}">${icon(ic)}${text}</button>`;
    if (t) {
      const ci = Number(t.dataset.c);
      if (ci !== active || !sel.has(t.dataset.n)) { active = ci; sel.clear(); sel.add(t.dataset.n); view === "cols" ? render() : showSel(); }
      const x = picked()[0], many = sel.size > 1, cnt = many ? ` (${sel.size})` : "";
      ctx.innerHTML = (many ? "" : x.dir ? m("open", "folder", "เปิด") : m("view", "eye", "เปิดดู / เล่น"))
        + m("dl", "download", (!many && x.dir ? "ดาวน์โหลดเป็น zip" : "ดาวน์โหลด") + cnt) + "<hr>"
        + m("copy", "copy", "คัดลอก" + cnt) + m("cut", "cut", "ตัด (ย้าย)" + cnt) + m("dup", "fileCopy", "ทำสำเนา" + cnt)
        + (many ? "" : m("ren", "edit", "เปลี่ยนชื่อ") + m("path", "copy", "คัดลอกที่อยู่") + m("info", "info", "ข้อมูล"))
        + m("pick", "checklist", "เลือกหลายรายการ") + "<hr>" + m("rm", "del", "ลบ" + cnt, "danger");
    } else {
      const col = e.target.closest("[data-col]"); if (col) active = Number(col.dataset.col);
      ctx.innerHTML = (clip ? m("paste", "paste", `วาง (${clip.names.length})`) + "<hr>" : "") + m("mk", "newFolder", "โฟลเดอร์ใหม่") + m("newFile", "noteAdd", "ไฟล์ข้อความใหม่")
        + m("upl", "upload", "อัปโหลดไฟล์") + m("uplDir", "folderUp", "อัปโหลดทั้งโฟลเดอร์") + "<hr>" + m("all", "selectAll", "เลือกทั้งหมด") + m("re", "refresh", "รีเฟรช");
    }
    ctx.hidden = false;
    const w = ctx.offsetWidth, hh = ctx.offsetHeight;
    ctx.style.left = Math.max(4, Math.min(e.clientX, innerWidth - w - 4)) + "px"; ctx.style.top = Math.max(4, Math.min(e.clientY, innerHeight - hh - 4)) + "px";
  };
  ctx.onclick = (e) => { const b = e.target.closest("[data-c]"); if (!b) return; hideCtx(); act[b.dataset.c]?.(); };
  $("#fxSel").onclick = (e) => { const b = e.target.closest("[data-c]"); if (b) act[b.dataset.c]?.(); };
  const onDoc = (e) => { if (!e.target.closest("#fxCtx")) hideCtx(); };
  document.addEventListener("click", onDoc); window.addEventListener("scroll", hideCtx, true);
  S.stoppers.push(() => { document.removeEventListener("click", onDoc); window.removeEventListener("scroll", hideCtx, true); });

  // ---------- แป้นพิมพ์ ----------
  fx.onkeydown = (e) => {
    if (e.target.closest("input, select, textarea") || !modal.hidden) return;
    const c = cur(); if (!c) return;
    const rows = shown(c), k = e.key, mod = e.ctrlKey || e.metaKey;
    const done = () => { e.preventDefault(); };
    if (mod && k.toLowerCase() === "a") { rows.forEach((x) => sel.add(x.name)); showSel(); return done(); }
    if (mod && k.toLowerCase() === "c" && sel.size) { setClip(false); return done(); }
    if (mod && k.toLowerCase() === "x" && sel.size) { setClip(true); return done(); }
    if (mod && k.toLowerCase() === "v" && clip) { paste(); return done(); }
    if (k === "Delete" && sel.size) { rm(picked()); return done(); }
    if (k === "F2" && sel.size === 1) { rename(picked()[0]); return done(); }
    if (k === "Enter" && sel.size === 1) { open(picked()[0]); return done(); }
    if (k === " " && sel.size === 1 && !picked()[0].dir) { quick(picked()[0]); return done(); }
    if (k === "Backspace") { if (cwd !== "/") nav(parent(cwd)); return done(); }
    if (k === "Escape") { act.clr(); return done(); }
    if (k === "ArrowDown" || k === "ArrowUp") {
      const i = Math.max(0, Math.min(rows.length - 1, (last < 0 ? (k === "ArrowDown" ? -1 : rows.length) : last) + (k === "ArrowDown" ? 1 : -1)));
      const x = rows[i]; if (!x) return done();
      if (view === "cols") { colPick(active, x); } else { sel.clear(); sel.add(x.name); last = i; showSel(); }
      main.querySelector(`.it[data-c="${active}"][data-n="${CSS.escape(x.name)}"]`)?.scrollIntoView({ block: "nearest" });
      return done();
    }
    if (view === "cols" && k === "ArrowLeft" && active > 0) { const p = cols[active - 1]; colPick(active - 1, p.ents.find((x) => x.name === p.pick)); return done(); }
    if (view === "cols" && k === "ArrowRight" && cols[active + 1]) { const n = shown(cols[active + 1])[0]; if (n) colPick(active + 1, n); return done(); }
  };
  main.addEventListener("pointerdown", () => { if (!document.activeElement?.closest?.("#fx input, #fx select")) fx.focus({ preventScroll: true }); });

  // ---------- แถบเครื่องมือ ----------
  const side = (e) => { const a = e.target.closest("[data-p]"); if (!a) return; e.preventDefault(); nav(a.dataset.p); };
  $("#fxCrumbs").onclick = side; $("#fxSide").onclick = side;
  $("#fxUp").onclick = () => nav(parent(cwd));
  $("#fxBack").onclick = () => { const p = hist.pop(); if (p) { fwd.push(cwd); nav(p, false); } };
  $("#fxFwd").onclick = () => { const p = fwd.pop(); if (p) { hist.push(cwd); nav(p, false); } };
  $("#fxRe").onclick = refresh; $("#fxMk").onclick = mk; $("#fxNew").onclick = newFile; $("#fxPaste").onclick = paste;
  $("#fxPick").onclick = () => { picking = !picking; if (!picking) sel.clear(); render(); };
  $("#fxFind").oninput = (e) => { filter = e.target.value.trim(); render(); };
  $("#fxFind").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); deep(); } };
  $("#fxDeep").onclick = () => deep();
  $("#fxSort").onchange = (e) => { sortBy = e.target.value; store("sort", sortBy + ":" + sortDir); render(); };
  $("#fxDir").onclick = () => { sortDir = -sortDir; store("sort", sortBy + ":" + sortDir); render(); };
  $("#fxHid").onchange = (e) => { hidden = e.target.checked; store("hidden", hidden ? "1" : "0"); render(); };
  $("#fxView").onclick = (e) => { const b = e.target.closest("[data-v]"); if (!b || b.dataset.v === view) return; view = b.dataset.v; store("view", view); nav(cwd, false); };
  $("#fxUpl").onchange = (e) => { const f = [...e.target.files]; e.target.value = ""; guard(() => upload(f)); };
  $("#fxUplDir").onchange = (e) => { const f = [...e.target.files]; e.target.value = ""; guard(() => upload(f)); };

  // ---------- ลากวาง: ไฟล์จาก PC = อัปโหลด, ลากรายการไปวางบนโฟลเดอร์ = ย้าย ----------
  const drop = $("#fxDrop");
  let depth = 0, drag = null;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  main.ondragstart = (e) => {
    const t = e.target.closest(".it"); if (!t) return;
    const ci = Number(t.dataset.c);
    if (ci !== active || !sel.has(t.dataset.n)) { active = ci; sel.clear(); sel.add(t.dataset.n); showSel(); }
    drag = { dir: cols[ci].path, names: [...sel] };
    e.dataTransfer.setData("application/x-droidweb", "1"); e.dataTransfer.effectAllowed = "move";
  };
  main.ondragend = () => { drag = null; main.querySelectorAll(".dropon").forEach((t) => t.classList.remove("dropon")); };
  const dropDir = (e) => { const t = e.target.closest(".it.t-dir"); return t && drag && !(drag.dir === cols[Number(t.dataset.c)].path && drag.names.includes(t.dataset.n)) ? t : null; };
  fx.ondragenter = (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; drop.classList.add("on"); };
  fx.ondragleave = () => { if (--depth <= 0) { depth = 0; drop.classList.remove("on"); } };
  fx.ondragover = (e) => {
    if (hasFiles(e)) return e.preventDefault();
    main.querySelectorAll(".dropon").forEach((t) => t.classList.remove("dropon"));
    const t = dropDir(e); if (t) { e.preventDefault(); t.classList.add("dropon"); }
  };
  fx.ondrop = (e) => {
    depth = 0; drop.classList.remove("on");
    if (hasFiles(e)) { e.preventDefault(); const f = [...e.dataTransfer.files]; return guard(() => upload(f)); }
    const t = dropDir(e); if (!t) return;
    e.preventDefault();
    transfer(drag.names, drag.dir, pj(cols[Number(t.dataset.c)].path, t.dataset.n), true);
  };

  // หน้าหลักฝากชื่อไฟล์ไว้ (คลิกรูปในแกดเจ็ต): เปิดโฟลเดอร์แล้วเปิดไฟล์นั้นดูทันที
  nav(cwd, false).then(() => {
    const n = sessionStorage.getItem("droidweb.openfile");
    if (!n) return;
    sessionStorage.removeItem("droidweb.openfile");
    const hit = cur()?.ents.find((y) => y.name === n);
    if (hit && !hit.dir) quick(hit);
  });
}
