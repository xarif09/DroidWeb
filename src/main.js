import "./style.css";
import { connectUsb, connectTcp, helperStatus, helperHello, helperPeers, wdStatus, wdInstall, wdPair, scanLan, setHelperCode, LAN_PAGE, Device, webUsbSupported, q, relayCfg, relayBase, relayHealth, relayNewRoom, relayWatch, connectRelay, joinLink, parseJoin, helperRelay, selfRelay, HERE, personalLink, parseLink } from "./adb.js";
import { connectAgent } from "./agent.js";
const HELPER_APK = "https://github.com/xarif09/DroidWeb/releases/download/helper-latest/droidweb-helper.apk";
const MOBILE = /Android|iPhone|iPad/i.test(navigator.userAgent);
import qrcode from "qrcode-generator";
import { icon } from "./icons.js";
import { initI18n, setLang, getLang, tr, missing } from "./i18n.js";
const LOC = () => (getLang() === "en" ? "en-GB" : "th-TH");

// ---------------- state ----------------
const S = {
  dev: null,
  view: "overview",
  stoppers: [],     // ฟังก์ชันหยุดงานเบื้องหลังเมื่อเปลี่ยนหน้า
  helper: null,     // ข้อมูล helper บน PC (null = ไม่พบ)
  lan: [], net: [], peers: [], self: null, wd: null,          // เครื่องที่สแกนเจอในเครือข่ายเดียวกัน
  scanning: false,
  via: null,        // "usb" | "wifi"
};
const known = {
  list: () => { try { return JSON.parse(localStorage.getItem("droidweb.known") || "[]"); } catch { return []; } },
  save(host, port, name) {
    const l = known.list().filter((k) => !(k.host === host && k.port === port));
    l.unshift({ host, port, name });
    try { localStorage.setItem("droidweb.known", JSON.stringify(l.slice(0, 20))); } catch {}
  },
  remove(host, port) { try { localStorage.setItem("droidweb.known", JSON.stringify(known.list().filter((k) => !(k.host === host && k.port === port)))); } catch {} },
  find: (host, port) => known.list().find((k) => k.host === host && k.port === port),
};
const autoWifi = () => localStorage.getItem("droidweb.autowifi") !== "0";


// ---------------- helpers ----------------
const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtSize = (n) => { n = Number(n); return n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : n < 1073741824 ? (n / 1048576).toFixed(1) + " MB" : (n / 1073741824).toFixed(1) + " GB"; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function toast(msg, kind = "info") {
  const t = document.createElement("div");
  t.className = "toast " + kind;
  t.textContent = tr(String(msg));
  $("#toasts").append(t);
  setTimeout(() => t.remove(), kind === "error" ? 7000 : 3500);
}
function download(name, data, type = "application/octet-stream") {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
async function guard(fn, btn) {
  if (btn) btn.disabled = true;
  try { return await fn(); }
  catch (e) { console.error(e); toast(e?.message || String(e), "error"); }
  finally { if (btn) btn.disabled = false; }
}
/** การ์ด "เชื่อมมือถือ": มือถือติดตั้งแอป DroidWeb Helper แล้วกดอนุญาตครั้งเดียว ใช้ได้ทั้งวงเดียวกันและคนละเครือข่าย (ผ่าน relay) */
function relayCard() {
  if (LAN_PAGE) return "";
  const c = relayCfg.get();
  const st = S.relay || {};
  if (!c.url || !c.room) return `<div class="card" id="relaycard"><h3>เชื่อมมือถือด้วยแอป (ง่ายที่สุด)</h3>
    <p>ยังไม่ได้ตั้งค่า relay บน PC เครื่องนี้ ใส่ที่อยู่และรหัสของ relay หนึ่งครั้ง:</p>
    <div class="row"><input id="rlu" placeholder="ที่อยู่ relay เช่น https://example.ts.net/droidweb" style="flex:2;min-width:220px" value="${esc(c.url || "")}">
    <input id="rlk" type="password" placeholder="รหัส relay" style="flex:1;min-width:140px" autocomplete="off"><button id="rlsave">บันทึกและสร้าง QR</button></div>
    <p class="small muted">ค่าเหล่านี้เก็บในเบราว์เซอร์นี้เท่านั้น ไม่ถูกส่งไปที่อื่นนอกจาก relay ของคุณ</p></div>`;
  if (st.online) return `<div class="card" id="relaycard"><h3>เชื่อมมือถือด้วยแอป (ง่ายที่สุด)</h3>
    <p><span class="tag ok">มือถือพร้อมใช้งาน</span> <b data-noi18n>${esc(st.name || "")}</b></p>
    <div class="row"><button id="rlapp">เชื่อมต่อ</button><button id="rlgo" class="ghost" title="ต้องเปิด ADB ผ่าน Wi-Fi ในแอปก่อน">โหมดขั้นสูง (ADB)</button><button id="rllink" class="ghost" title="เปิดจากเครื่องอื่นได้โดยไม่ต้องสแกนใหม่">คัดลอกลิงก์ประจำตัว</button><button id="rlreset" class="ghost">เปลี่ยนมือถือ</button></div></div>`;
  return `<div class="card" id="relaycard"><h3>เชื่อมมือถือด้วยแอป (ง่ายที่สุด)</h3>
    <div class="row" style="align-items:flex-start"><div class="qr" data-noi18n>${qrSvg(joinLink(c.url, c.room))}</div>
    <div style="flex:1;min-width:200px"><ol class="steps"><li>สแกน QR นี้ด้วยกล้องมือถือ</li>
    <li>กด “ติดตั้งแอป” แล้วเปิดแอป</li>
    <li>กด “อนุญาต” ในแอป — เสร็จ หน้านี้จะเชื่อมต่อให้เอง</li></ol>
    <p>${st.relay ? '<span class="tag warn">กำลังรอมือถือ…</span>' : '<span class="tag warn">กำลังต่อ relay…</span>'}</p>
    <p class="small muted">ไม่ต้องเปิดตัวเลือกสำหรับนักพัฒนา · มือถือใช้ Wi-Fi หรือเน็ตมือถือที่ไหนก็ได้ · QR นี้คือกุญแจเข้าถึงมือถือเครื่องนั้น อย่าส่งต่อ</p>
    <button id="rlreset" class="ghost sm">สร้าง QR ใหม่</button></div></div></div>`;
}
/** หน้านี้เปิดจาก server ของผู้ใช้เอง (relay เสิร์ฟหน้าเว็บ) */
const SELF = () => relayCfg.get().url === HERE;
const copyLink = async () => { const c = relayCfg.get(); await navigator.clipboard.writeText(personalLink(c.url, c.room)); toast("คัดลอกลิงก์แล้ว — เปิดลิงก์นี้จากเครื่องไหนก็ใช้มือถือเครื่องนี้ได้ทันที อย่าส่งให้คนอื่น", "ok"); };
let relayAutoTried = false;
async function connectApp() {
  const c = relayCfg.get();
  if (S.dev) await S.dev.close();
  await onDevice(await connectAgent(c.url, c.room, S.relay?.name), "app");
}
function bindRelay() {
  const c = relayCfg.get();
  if ($("#rlsave")) $("#rlsave").onclick = (e) => guard(async () => {
    const url = relayBase($("#rlu").value), key = $("#rlk").value.trim();
    if (!url || !key) throw new Error("ใส่ที่อยู่ relay และรหัส relay ก่อน");
    await relayHealth(url);
    relayCfg.set({ url, room: await relayNewRoom(url, key) });
    go(S.view);
  }, e.target);
  if (!c.url || !c.room || !$("#relaycard")) return;
  if ($("#rllink")) $("#rllink").onclick = () => guard(copyLink);
  if ($("#rlreset")) $("#rlreset").onclick = (e) => {
    if (!confirm(tr("สร้าง QR ใหม่? มือถือที่เชื่อมไว้จะต้องสแกนใหม่"))) return;
    guard(async () => {
      const r = S.helper && !S.helper.needCode ? await helperRelay(true).catch(() => null) : null;
      relayCfg.set(r?.configured ? { url: r.url, room: r.room } : (await selfRelay()) || { url: c.url });
      S.relay = null; relayAutoTried = false;
      go(S.view);
    }, e.target);
  };
  if ($("#rlapp")) $("#rlapp").onclick = (e) => guard(connectApp, e.target);
  if ($("#rlgo")) $("#rlgo").onclick = (e) => guard(async () => {
    if (S.dev) await S.dev.close();
    toast("กำลังต่อผ่านอินเทอร์เน็ต … ถ้าเป็นครั้งแรก ให้กด “อนุญาต” บนมือถือ");
    await onConnected(await connectRelay(c.url, c.room, S.relay?.name), "net");
  }, e.target);
  // เฝ้าสถานะมือถือ: วาดใหม่เมื่อสถานะเปลี่ยน และเชื่อมต่อให้เองครั้งแรกที่มือถือออนไลน์
  const view = S.view;
  const stop = relayWatch(c.url, c.room, (st) => {
    const prev = JSON.stringify(S.relay || {});
    S.relay = { ...(S.relay || {}), ...st };
    if (JSON.stringify(S.relay) === prev || S.view !== view || S.dev) return;
    if (S.relay.online && !relayAutoTried) { relayAutoTried = true; guard(connectApp); return; }
    if (!S.relay.online) relayAutoTried = false;
    go(view);
  });
  S.stoppers.push(stop);
}
/** หน้าที่มือถือเห็นหลังสแกน QR: ติดตั้งแอป แล้วแอปรับช่วงต่อ */
function joinView(el) {
  const j = S.join;
  if (!j) return VIEWS.overview(el);
  const link = `droidweb://relay?u=${encodeURIComponent(j.u)}&r=${encodeURIComponent(j.r)}`;
  const intent = `intent://relay?u=${encodeURIComponent(j.u)}&r=${encodeURIComponent(j.r)}#Intent;scheme=droidweb;package=io.github.xarif09.droidweb.helper;end`;
  el.innerHTML = `<h2>เชื่อมมือถือเครื่องนี้กับ PC</h2><div class="card">
    <ol class="steps"><li>กด “ติดตั้งแอป” แล้วเปิดไฟล์ที่ดาวน์โหลดเพื่อติดตั้ง</li><li>ติดตั้งเสร็จ กด “เปิด” แล้วกด “อนุญาต” ในแอป — เสร็จ</li></ol>
    <div class="row"><a class="btn" id="jinst" href="${HELPER_APK}">ติดตั้งแอป</a><a class="btn ghost" id="jopen" href="${esc(intent)}">มีแอปแล้ว — เปิดแอป</a></div>
    <p class="small muted">ครั้งแรก Android จะถามให้อนุญาตเบราว์เซอร์ติดตั้งแอป · ไม่ต้องเปิดตัวเลือกสำหรับนักพัฒนา</p></div>`;
  // ฝากลิงก์เชื่อมต่อไว้ในคลิปบอร์ด: แอปที่เพิ่งติดตั้งจะอ่านเองตอนเปิดครั้งแรก ผู้ใช้จึงไม่ต้องกลับมาหน้านี้
  const stash = () => { try { navigator.clipboard?.writeText(link).catch(() => {}); } catch {} };
  $("#jinst").addEventListener("click", stash);
  $("#jopen").addEventListener("click", stash);
}
/** การ์ด QR สำหรับเปิด DroidWeb จากมือถือ (แสดงเฉพาะบน PC ที่มี helper) */
function qrCard() {
  const h = S.helper && !S.helper.needCode ? S.helper : null;
  return h && !LAN_PAGE && !MOBILE ? `<details class="card"><summary><b>เปิดหน้า DroidWeb บนมือถือ (วง Wi-Fi เดียวกัน)</b></summary>${h.lanUrls?.length ? `
    <div class="row" style="align-items:flex-start;margin-top:12px"><div class="qr" data-noi18n>${qrSvg(h.lanUrls[0])}</div>
    <div style="flex:1;min-width:200px"><p>สแกนด้วยกล้องมือถือที่อยู่ Wi-Fi วงเดียวกับ PC เพื่อเปิดหน้านี้บนมือถือโดยไม่ต้องพิมพ์ลิงก์</p>
    <p>สแกนแล้ว PC จะรู้จักมือถือเครื่องนั้นทันทีโดยไม่ต้องสแกนทั้งเครือข่าย และถ้าเครื่องนั้นเปิด ADB ผ่าน Wi-Fi ไว้ PC จะเชื่อมต่อให้เอง</p>
    <p class="small"><code>${esc(h.lanUrls[0])}</code></p>
    <p class="small muted">ลิงก์มีรหัสเข้าใช้อยู่ในตัว อย่าส่งต่อให้คนอื่น · ถ้ามือถือเปิดไม่ขึ้น ให้อนุญาต Node.js ใน Windows Firewall สำหรับเครือข่ายส่วนตัว</p></div></div>`
    : `<p>helper ตอนนี้รับเฉพาะ PC เครื่องนี้ ถ้าต้องการให้มือถือสแกน QR แล้วเปิดใช้ได้ ให้ปิด helper แล้วรันใหม่ในโหมด LAN:</p><pre class="code">npm run lan</pre>`}</details>` : "";
}
function needDev(el) {
  if (S.dev) return false;
  if (SELF()) { el.innerHTML = relayCard() + `<p class="muted small" style="text-align:center">นักพัฒนา: ต่อสาย USB แล้วกด “เชื่อมต่อ USB” ที่มุมขวาบนก็ได้</p>`; bindRelay(); return true; }
  el.innerHTML = `${relayCard()}<div class="empty"><div class="empty-ic">${icon("cable")}</div><h3>ยังไม่ได้เชื่อมต่ออุปกรณ์</h3><p>เชื่อมด้วยแอปตามการ์ดด้านบน หรือกด <b>เชื่อมต่อ USB</b> ที่มุมขวาบน (มือถือเปิด USB debugging) หรือไปที่ <a href="#" data-go="wifi">เชื่อมต่อผ่าน Wi-Fi</a></p>
    <p class="small">ใช้ได้กับ Chrome/Edge บน PC และ Chrome บนมือถือ Android (ต่อมือถืออีกเครื่องผ่านสาย OTG)</p></div>`;
  bindRelay();
  return true;
}
/** หน้าที่ต้องใช้สิทธิ์ ADB: ในโหมดง่าย (เชื่อมด้วยแอป) บอกผู้ใช้ตรง ๆ ว่าต้องใช้โหมดขั้นสูง */
function needAdb(el, what) {
  if (needDev(el)) return true;
  if (!S.dev.agent) return false;
  el.innerHTML = `<div class="empty"><div class="empty-ic">${icon("touch")}</div><h3>หน้านี้ต้องใช้โหมดขั้นสูง (ADB)</h3>
    <p>ตอนนี้เชื่อมต่อด้วยแอป ซึ่ง Android ไม่อนุญาตให้แอปทั่วไปทำสิ่งนี้ ใช้ได้เมื่อเชื่อมต่อผ่าน USB หรือเปิด ADB ผ่าน Wi-Fi ในแอป DroidWeb Helper แล้วกด “โหมดขั้นสูง (ADB)” ในหน้า Wi-Fi</p></div>`;
  return true;
}

// ---------------- navigation ----------------
const NAV = [
  ["จัดการมือถือ", [
    ["overview", "ภาพรวมเครื่อง", "mobile"], ["files", "ไฟล์", "folder"], ["apps", "แอป", "apps"], ["screen", "หน้าจอ", "screen"], ["wifi", "การเชื่อมต่อ", "wifi"],
  ]],
];

function renderNav() {
  $("#nav").innerHTML = NAV.map(([g, items]) => `<div class="nav-group">${g}</div>` +
    items.map(([id, label, ic]) => `<a href="#${id}" class="${S.view === id ? "active" : ""}">${icon(ic)}<span>${label}</span></a>`).join("")).join("");
  // แถบนำทางด้านล่าง (จอมือถือ): หน้าที่ใช้บ่อย + ปุ่มเปิดเมนูทั้งหมด
  const inBar = BOTTOM.some(([id]) => id === S.view);
  $("#bottomnav").innerHTML = BOTTOM.map(([id, label, ic]) => `<a href="#${id}" class="${S.view === id ? "active" : ""}"><span class="pill">${icon(ic)}</span><span>${label}</span></a>`).join("")
    + `<a href="#" data-menu class="${inBar ? "" : "active"}"><span class="pill">${icon("menu")}</span><span>เมนู</span></a>`;
}
const BOTTOM = [["wifi", "Wi-Fi", "wifi"], ["overview", "เครื่อง", "mobile"], ["files", "ไฟล์", "folder"], ["apps", "แอป", "apps"]];
const setDrawer = (open) => { $("#sidebar").classList.toggle("open", open); $("#scrim").classList.toggle("open", open); };
function go(view) {
  S.stoppers.forEach((f) => f()); S.stoppers = [];
  const same = S.view === view && !!$("#view").firstChild;
  S.view = view;
  if (view !== "join" && location.hash !== "#" + view) history.replaceState(null, "", "#" + view);
  renderNav();
  const el = $("#view");
  // วาดหน้าเดิมซ้ำ (เช่น สถานะเปลี่ยนระหว่างสแกน): เก็บสิ่งที่ผู้ใช้พิมพ์ค้างไว้ ตำแหน่งเลื่อน และช่องที่กำลังพิมพ์
  const keep = same ? { y: window.scrollY, focus: document.activeElement?.id, vals: [...el.querySelectorAll("input[id], textarea[id]")].map((i) => [i.id, i.type === "checkbox" ? i.checked : i.value, i.type]) } : null;
  el.innerHTML = "";
  (VIEWS[view] || VIEWS.overview)(el);
  setDrawer(false);
  if (keep) {
    for (const [id, v, type] of keep.vals) { const i = document.getElementById(id); if (i && type !== "checkbox" && v && !i.value) i.value = v; }
    if (keep.focus) document.getElementById(keep.focus)?.focus();
    window.scrollTo(0, keep.y);
  } else window.scrollTo(0, 0);
}
document.addEventListener("click", (e) => {
  const a = e.target.closest("[data-go]");
  if (a) { e.preventDefault(); go(a.dataset.go); }
  const m = e.target.closest("[data-menu]");
  if (m) { e.preventDefault(); setDrawer(!$("#sidebar").classList.contains("open")); return; }
  const n = e.target.closest("#nav a, #bottomnav a");
  if (n) { e.preventDefault(); go(n.getAttribute("href").slice(1)); }
});

function renderHeader() {
  const st = $("#conn");
  st.innerHTML = S.dev
    ? `<span class="dot on"></span><span>${esc(S.devName || S.dev.serial)} <span class="tag ${S.via === "usb" ? "" : "ok"}">${S.via === "wifi" ? "Wi-Fi " + esc(S.dev.serial) : S.via === "net" ? "อินเทอร์เน็ต" : S.via === "app" ? "ผ่านแอป" : "USB"}</span></span><button id="btn-disc" class="ghost">${icon("linkOff")}<span>ตัดการเชื่อมต่อ</span></button>`
    : `<span class="dot"></span><button id="btn-usb">${icon("usb")}<span>เชื่อมต่อ USB</span></button>
       ${SELF() ? "" : `<button id="btn-wifi" class="ghost" title="เครื่องในเครือข่ายเดียวกัน">${icon("wifi")}<span>Wi-Fi</span>${S.lan.length ? ` <span class="badge">${S.lan.length}</span>` : ""}</button>${LAN_PAGE ? "" : `<button id="btn-net" class="ghost" title="ติดตั้งแอปบนมือถือแล้วกดอนุญาต">${icon("globe")}<span>เชื่อมด้วยแอป</span></button>`}`}`;
  $("#btn-usb")?.addEventListener("click", (e) => guard(async () => { const adb = await connectUsb(); if (adb) await onConnected(adb, "usb"); }, e.target));
  $("#btn-wifi")?.addEventListener("click", () => go("wifi"));
  $("#btn-net")?.addEventListener("click", () => { go("wifi"); window.scrollTo(0, 0); $("#rlu")?.focus(); });
  $("#lang").innerHTML = `<button class="${getLang() === "th" ? "on" : ""}" data-l="th">ไทย</button><button class="${getLang() === "en" ? "on" : ""}" data-l="en">EN</button>`;
  $("#lang").querySelectorAll("button").forEach((b) => (b.onclick = () => b.dataset.l !== getLang() && setLang(b.dataset.l)));
  $("#btn-disc")?.addEventListener("click", async () => { await S.dev?.close(); });
  renderVersion();
}

/** เลขรุ่นมุมล่างซ้าย: หน้าเว็บ และแอป Helper บนมือถือที่เชื่อมอยู่ */
function renderVersion() {
  const f = document.querySelector(".side-foot"); if (!f) return;
  const dev = S.dev;
  f.innerHTML = `เว็บ DroidWeb v${esc(__WEB_VERSION__)}` + (dev?.agent ? `<br>แอปบนมือถือ ${dev._appVer ? "v" + esc(dev._appVer) : "…"}` : "");
  if (dev?.agent && dev._appVer === undefined) { dev._appVer = null; dev.info().then((i) => { dev._appVer = i.app || "?"; if (S.dev === dev) renderVersion(); }).catch(() => {}); }
}

const onConnected = (adb, via) => onDevice(new Device(adb), via);
async function onDevice(dev, via) {
  const adb = dev.adb;
  S.dev = dev;
  S.via = via;
  if (dev.agent) S.devName = dev.name;
  else try { S.devName = `${await S.dev.getProp("ro.product.manufacturer")} ${await S.dev.getProp("ro.product.model")}`; } catch { S.devName = adb.serial; }
  if (via === "wifi") { const [h, p] = adb.serial.split(":"); known.save(h, +p, S.devName); }
  toast("เชื่อมต่อแล้ว: " + S.devName + (via === "wifi" ? " (Wi-Fi)" : ""), "ok");
  if (via === "app" && (S.view === "wifi" || S.view === "join")) S.view = "overview";
  adb.disconnected.then(() => {
    if (S.dev?.adb !== adb) return;
    S.dev = null;
    renderHeader();
    toast("อุปกรณ์ตัดการเชื่อมต่อ");
    go(S.view);
  });
  renderHeader();
  go(S.view);
}

/** QR code เป็น SVG (จุดดำบนพื้นขาวเสมอ เพื่อให้กล้องอ่านได้ทั้งธีมสว่างและมืด) */
function qrSvg(text) {
  const qr = qrcode(0, "M"); qr.addData(text); qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 12, scalable: true });
}

// ================= VIEWS =================
const VIEWS = {};
VIEWS.join = joinView;

// ---------- Wi-Fi / เครือข่ายเดียวกัน ----------
async function connectWifi(host, port) {
  if (S.dev) await S.dev.close();
  toast(`กำลังต่อ ${host}:${port} … ถ้าเป็นครั้งแรก ให้กด “อนุญาต” บนมือถือ`);
  await onConnected(await connectTcp(host, port), "wifi");
}

/** ตรวจ helper แล้วสแกนหาเครื่องในเครือข่ายเดียวกัน; ถ้าเจอเครื่องที่เคยต่อไว้และเปิด auto จะต่อให้เลย */
async function detectLan({ auto = false, quiet = false } = {}) {
  if (S.scanning) return;
  S.scanning = true;
  if (S.view === "wifi") go("wifi");
  try {
    S.helper = await helperStatus();
    if (!S.helper || S.helper.needCode) { S.lan = []; return; }
    // PC ที่ตั้งค่า relay ไว้ใน .env: รับห้องมาเองโดยผู้ใช้ไม่ต้องกรอกอะไร
    if (!LAN_PAGE && !relayCfg.get().room) { const r = await helperRelay().catch(() => null); if (r?.configured) relayCfg.set({ url: r.url, room: r.room }); }
    if (S.view === "wifi" || (!S.dev && document.querySelector("#view .empty"))) go(S.view);
    // เปิดจากมือถือผ่าน QR/ลิงก์ LAN: แจ้งตัวกับ PC เพื่อให้ PC รู้ IP ของเครื่องนี้ทันที
    if (LAN_PAGE) S.self = await helperHello().catch(() => null);
    const r = await scanLan(5555);
    S.lan = r.devices; S.lanHosts = r.hosts; S.net = r.net || [];
    S.wd = await wdStatus().catch(() => null);
    renderHeader();
    if (!S.lan.length || S.dev) return;
    const hit = S.lan.find((d) => known.find(d.host, d.port));
    if (auto && hit && autoWifi()) {
      try { await connectWifi(hit.host, hit.port); } catch (e) { toast(e.message, "error"); }
    } else if (!quiet) {
      toast(`พบ ${S.lan.length} เครื่องในเครือข่ายเดียวกัน — กดปุ่ม Wi-Fi เพื่อเชื่อมต่อ`, "ok");
    }
  } catch (e) { console.warn(e); }
  finally { S.scanning = false; if (S.view === "wifi") go("wifi"); }
}

const KIND = { android: ["Android", "ok"], ios: ["iPhone / iPad", ""], phone: ["น่าจะเป็นมือถือ", "ok"], maybe: ["อาจเป็นมือถือ", ""], router: ["เราเตอร์", ""], tv: ["ทีวี / กล่องทีวี", ""], pc: ["คอมพิวเตอร์", ""] };
const KIND_ORDER = ["android", "phone", "maybe", "ios", "tv", "pc", "", "router"];
function netRows() {
  return [...S.net].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)).map((d) => {
    const [label, cls] = KIND[d.kind] || ["ไม่ทราบ", ""];
    const qr = S.peers.some((p) => p.ip === d.ip);
    return `<tr><td><span class="tag ${cls}">${label}</span>${qr ? ' <span class="tag ok">สแกน QR แล้ว</span>' : ""}</td><td><code>${esc(d.ip)}</code></td>
      <td data-noi18n>${esc(d.name || "-")}</td><td>${d.random ? '<span class="muted">MAC แบบสุ่ม</span>' : `<span data-noi18n>${esc(d.vendor || "-")}</span>`} <span class="muted mono" data-noi18n>${esc(d.mac)}</span></td>
      <td>${d.adb ? `<button class="sm" data-h="${esc(d.ip)}" data-p="5555">เชื่อมต่อ</button>` : d.wirelessDebug ? '<span class="tag ok">เปิด Wireless debugging อยู่</span>' : d.kind === "ios" ? '<span class="muted">ไม่รองรับ iOS</span>' : '<span class="tag">ADB ปิด</span>'}</td></tr>`;
  }).join("");
}

/** (หน้าบน PC) คอยดูว่ามีมือถือสแกน QR เข้ามาหรือยัง ถ้าเครื่องนั้นเปิด ADB ผ่าน Wi-Fi อยู่ก็เชื่อมต่อให้เลย */
const peerTried = new Set();
async function pollPeers() {
  let list;
  try { list = (await helperPeers()).peers; } catch { return; }
  const before = JSON.stringify(S.peers);
  for (const p of list) if (!S.peers.some((x) => x.ip === p.ip)) toast(`${p.os || "อุปกรณ์"} ${p.ip} สแกน QR เข้ามาแล้ว`, "ok");
  S.peers = list;
  const ready = list.find((p) => p.adb && !peerTried.has(p.ip));
  if (ready && !S.dev && autoWifi()) {
    peerTried.add(ready.ip);
    try { await connectWifi(ready.ip, 5555); } catch (e) { toast(e.message, "error"); }
    return;
  }
  // วาดใหม่เมื่อข้อมูลเปลี่ยน (เว้นตอนผู้ใช้กำลังพิมพ์ในช่องกรอก)
  if (before !== JSON.stringify(list) && S.view === "wifi" && !/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName || "")) go("wifi");
}

VIEWS.wifi = (el) => {
  if (S.helper?.needCode) {
    el.innerHTML = `<h2>เชื่อมต่อผ่าน Wi-Fi</h2>
  <div class="card"><h3>ใส่รหัสเข้าใช้</h3>
      <p>ดูรหัส 6 หลักในหน้าต่างที่รัน <code>npm run lan</code> บน PC (รหัสเปลี่ยนทุกครั้งที่เริ่มใหม่)</p>
      <div class="row"><input id="code" inputmode="numeric" maxlength="6" placeholder="รหัส 6 หลัก" style="width:10em"><button id="codeok">ยืนยัน</button></div></div>`;
    $("#codeok").onclick = () => { setHelperCode($("#code").value); detectLan(); };
    return;
  }
  const h = S.helper;
  const me = S.self?.ip ? S.self : null;
  const rows = S.lan.map((d) => ({ ...d, qr: S.peers.some((p) => p.ip === d.host) }));
  for (const p of S.peers) if (!rows.some((d) => d.host === p.ip)) rows.push({ host: p.ip, port: 5555, kind: "peer", os: p.os });
  if (h && !LAN_PAGE && h.lan) { const t = setInterval(pollPeers, 3000); S.stoppers.push(() => clearInterval(t)); if (!S.peers.length) pollPeers(); }
  for (const k of known.list()) if (!rows.some((d) => d.host === k.host && d.port === k.port)) rows.push({ ...k, kind: "offline" });
  el.innerHTML = `<h2>เชื่อมต่อผ่าน Wi-Fi</h2>${S.dev ? "" : relayCard()}${qrCard()}
  ${me ? `<div class="card"><h3>มือถือเครื่องนี้</h3>
    <p>PC “${esc(me.hostname)}” เห็นเครื่องนี้แล้วที่ <code>${esc(me.ip)}</code> ${me.adb ? '<span class="tag ok">ADB ผ่าน Wi-Fi เปิดอยู่</span>' : '<span class="tag warn">ADB ผ่าน Wi-Fi ยังปิด</span>'}</p>
    ${me.adb ? `<p class="small muted">หน้า Wi-Fi บน PC จะเชื่อมต่อเครื่องนี้ให้เอง (กด “อนุญาต” บนมือถือเมื่อมีหน้าต่างถาม) หรือจะควบคุมเครื่องนี้จากหน้านี้เลยก็ได้</p>
      <div class="row"><button id="selfc">เชื่อมต่อเครื่องนี้</button><button id="selfr" class="ghost">ตรวจอีกครั้ง</button></div>`
    : `<p>เลือกวิธีเปิด ADB ผ่าน Wi-Fi ให้เครื่องนี้:</p>
      ${/Android/i.test(navigator.userAgent) ? `<h4>แบบที่ 1 — ติดตั้งแอป DroidWeb Helper (ไม่ต้องใช้สาย)</h4>
      <ol class="steps"><li>กดปุ่มด้านล่างเพื่อดาวน์โหลด แล้วเปิดไฟล์เพื่อติดตั้ง (ต้องอนุญาต “ติดตั้งแอปที่ไม่รู้จัก” ให้เบราว์เซอร์)</li>
      <li>เปิดแอป กด “เริ่มจับคู่” แล้วทำตามขั้นตอนในแอป (ต้องเป็น Android 11 ขึ้นไป)</li>
      <li>กลับมาหน้านี้แล้วกด “ตรวจอีกครั้ง”</li></ol>
      <div class="row"><a class="btn" href="${HELPER_APK}" data-noi18n>⬇ DroidWeb Helper (.apk)</a></div>
      <h4>แบบที่ 2 — ใช้สาย USB ครั้งเดียว (ไม่ต้องติดตั้งอะไร)</h4>` : ""}
      <ol class="steps"><li>เสียบสาย USB จากมือถือเครื่องนี้เข้ากับ PC</li><li>บน PC กด <b>เชื่อมต่อ USB</b> แล้วกด <b>เปิดโหมด Wi-Fi</b> ในหน้า Wi-Fi</li>
      <li>ถอดสายได้เลย — PC จะเชื่อมต่อเครื่องนี้ผ่าน Wi-Fi ให้เองทันที</li></ol>
      <div class="row"><button id="selfr" class="ghost">ตรวจอีกครั้ง</button></div>`}</div>` : ""}
  <div class="card">${h
    ? `<b>พบ DroidWeb helper บน PC “${esc(h.hostname)}”</b> <span class="tag ok">พร้อม</span>
       <p class="small muted">เครือข่ายของ PC: ${h.interfaces.map((i) => `${esc(i.name)} <code>${esc(i.address)}</code>`).join(" · ") || "ไม่พบการ์ดเครือข่ายภายใน"}</p>`
    : MOBILE ? `<h3>ใช้ Wi-Fi จากมือถือต้องเปิดผ่าน PC</h3>
       <p>เบราว์เซอร์บนมือถือต่อไปหามือถือเครื่องอื่นผ่าน Wi-Fi เองไม่ได้ ต้องให้ PC ในวงเดียวกันเป็นตัวกลาง:</p>
       <ol class="steps"><li>บน PC รัน <code>npm run lan</code> ในโฟลเดอร์ DroidWeb</li>
       <li>หน้าต่างนั้นจะแสดงลิงก์ เช่น <code>http://192.168.1.160:8765/?k=123456</code></li>
       <li>เปิดลิงก์นั้นในเบราว์เซอร์ของมือถือเครื่องนี้ (ต้องอยู่ Wi-Fi วงเดียวกับ PC)</li></ol>
       <p class="small muted">หน้านี้ (เว็บออนไลน์) บนมือถือยังใช้ “เชื่อมต่อ USB” ผ่านสาย OTG ได้ตามปกติ</p>`
    : `<h3>ไม่พบ helper บนเครื่องนี้</h3>
       <p>เบราว์เซอร์เปิดการเชื่อมต่อ TCP ไปหามือถือเองไม่ได้ จึงต้องมีตัวช่วยเล็ก ๆ รันบน PC เครื่องที่เปิดหน้านี้ (ใช้ร่วมกับเว็บออนไลน์ได้):</p>
       <pre class="code">git clone https://github.com/xarif09/DroidWeb
cd DroidWeb
npm install
npm start</pre>
       <p class="small"><b>รัน helper แล้วแต่ยังไม่พบ?</b> ถ้า Chrome ถามสิทธิ์ “ค้นหาและเชื่อมต่ออุปกรณ์ในเครือข่ายภายใน” ให้กดอนุญาต หรือเปิด <a href="http://localhost:8765/#wifi">http://localhost:8765</a> แทน ซึ่งใช้ได้เสมอ</p>
       <p class="small muted">helper ฟังเฉพาะ <code>127.0.0.1:8765</code> รับคำขอเฉพาะจากหน้า DroidWeb และต่อได้เฉพาะ IP วงภายในที่พอร์ต ADB เท่านั้น</p>`}
    <div class="row"><button id="scan" ${S.scanning ? "disabled" : ""}>${S.scanning ? "กำลังสแกน…" : h ? "สแกนเครือข่ายอีกครั้ง" : "ตรวจหา helper อีกครั้ง"}</button>
    <label><input type="checkbox" id="auto" ${autoWifi() ? "checked" : ""}> เชื่อมต่ออัตโนมัติเมื่อพบเครื่องที่เคยต่อ</label></div></div>
  <div class="card"><h3>เครื่องในเครือข่ายเดียวกัน</h3>
    ${rows.length ? `<table class="tbl"><tbody>${rows.map((d) => { const k = known.find(d.host, d.port); return `<tr>
      <td><b>${esc(k?.name || (d.kind === "emulator" ? "Emulator" : d.kind === "peer" ? d.os || "อุปกรณ์" : "อุปกรณ์ Android"))}</b> <code>${esc(d.host)}${d.kind === "peer" ? "" : ":" + d.port}</code>
      ${d.kind === "peer" ? '<span class="tag warn">สแกน QR แล้ว · ADB ยังปิด</span>' : d.qr ? '<span class="tag ok">สแกน QR แล้ว</span>' : ""}
      ${d.kind === "peer" ? "" : d.kind === "offline" ? '<span class="tag">ไม่พบตอนนี้</span>' : d.kind === "emulator" ? '<span class="tag">emulator บน PC</span>' : '<span class="tag ok">ออนไลน์</span>'}${k ? ' <span class="tag">เคยเชื่อมต่อ</span>' : ""}</td>
      <td class="right nowrap"><button class="sm" data-h="${esc(d.host)}" data-p="${d.port}" ${h && d.kind !== "peer" ? "" : "disabled"}>เชื่อมต่อ</button>${k ? `<button class="ghost sm" data-fh="${esc(d.host)}" data-fp="${d.port}">ลืม</button>` : ""}</td></tr>`; }).join("")}</tbody></table>`
      : h ? `<p><b>${S.lanHosts ? `เห็น ${S.lanHosts} อุปกรณ์ในเครือข่ายนี้ แต่ไม่มีเครื่องใดเปิดรับ ADB ผ่าน Wi-Fi (พอร์ต 5555)` : "ยังไม่พบเครื่องที่เปิดรับ ADB ผ่าน Wi-Fi (พอร์ต 5555)"}</b></p>
        <ul class="small muted"><li>มือถือ Android ไม่เปิดพอร์ตนี้เอง แค่ต่อ Wi-Fi วงเดียวกันจึงยังสแกนไม่เจอ</li>
        <li>ต้องเสียบสาย USB กับ PC หนึ่งครั้ง แล้วกด “เปิดโหมด Wi-Fi” ในการ์ดด้านล่าง และต้องทำใหม่ทุกครั้งที่รีบูตมือถือ</li>
        <li>ไม่มีสาย? Android 11 ขึ้นไปใช้ “จับคู่แบบไร้สาย” ในการ์ดด้านล่างได้</li></ul>`
      : '<p class="muted">ต้องมี helper ก่อนจึงจะสแกนได้</p>'}
    ${S.net.length ? `<details ${S.lan.some((d) => d.kind === "lan") ? "" : "open"}><summary><b>อุปกรณ์ทั้งหมดที่พบในเครือข่าย (${S.net.length})</b> <span class="muted small">— พบได้โดยไม่ต้องตั้งค่าอะไรที่อุปกรณ์</span></summary>
      <div style="overflow-x:auto"><table class="tbl small"><thead><tr><th>ชนิด</th><th>IP</th><th>ชื่อเครื่อง</th><th>ผู้ผลิต / MAC</th><th>สถานะ ADB</th></tr></thead><tbody>${netRows()}</tbody></table></div>
      <p class="muted small">ชนิดเป็นการคาดเดาจากชื่อเครื่อง ผู้ผลิต และบริการที่อุปกรณ์ประกาศ · มือถือรุ่นใหม่ใช้ MAC แบบสุ่ม จึงบอกยี่ห้อจาก MAC ไม่ได้ · การพบเครื่องไม่ได้แปลว่าควบคุมได้ ต้องเปิด ADB ก่อน</p></details>` : ""}
    <div class="row"><input id="mh" placeholder="IP ของมือถือ เช่น 192.168.1.23" style="flex:1"><input id="mp" value="5555" size="5"><button id="mc" class="ghost" ${h ? "" : "disabled"}>เชื่อมต่อด้วย IP</button></div></div>
  ${h ? `<div class="card"><h3>จับคู่แบบไร้สาย — ไม่ต้องใช้สาย (Android 11 ขึ้นไป)</h3>
    <ol class="steps"><li>บนมือถือ: ตั้งค่า → ตัวเลือกสำหรับนักพัฒนา → เปิด <b>การแก้ไขข้อบกพร่องแบบไร้สาย</b> (Wireless debugging)</li>
    <li>แตะ <b>จับคู่อุปกรณ์ด้วยรหัสการจับคู่</b> แล้วเปิดหน้านั้นค้างไว้ จะเห็น IP พอร์ต และรหัส 6 หลัก</li>
    <li>กรอกค่าด้านล่างแล้วกดจับคู่ (กด “ค้นหาอัตโนมัติ” เพื่อเติม IP และพอร์ตให้)</li></ol>
    ${S.wd && !S.wd.adb ? `<p><span class="tag warn">PC ยังไม่มีโปรแกรม adb</span> ขั้นตอนจับคู่ต้องใช้โปรแกรม adb ทางการของ Google (platform-tools)</p>
      ${LAN_PAGE || !S.wd.canInstall ? '<p class="small muted">ติดตั้ง platform-tools บน PC ก่อน แล้วเปิด helper ใหม่</p>'
        : '<div class="row"><button id="wdi">ดาวน์โหลด platform-tools จาก Google</button><span class="small muted">ประมาณ 8 MB จาก dl.google.com เก็บในโฟลเดอร์ <code>tools/</code> ของ DroidWeb</span></div>'}` : ""}
    <div class="row"><input id="wh" placeholder="IP ของมือถือ" style="flex:2;min-width:140px" value="${esc(S.wdForm?.host || "")}"><input id="wp" placeholder="พอร์ตจับคู่" inputmode="numeric" style="flex:1;min-width:100px" value="${esc(S.wdForm?.pairPort || "")}">
      <input id="wc" placeholder="รหัส 6 หลัก" inputmode="numeric" maxlength="6" style="flex:1;min-width:100px"><button id="wfind" class="ghost">ค้นหาอัตโนมัติ</button></div>
    <div class="row"><input id="wcp" placeholder="พอร์ตเชื่อมต่อ (ไม่บังคับ)" inputmode="numeric" style="width:14em" value="${esc(S.wdForm?.connectPort || "")}">
      <button id="wgo" ${S.wd?.adb ? "" : "disabled"}>จับคู่และเชื่อมต่อ</button><span id="wst" class="small muted"></span></div>
    <p class="muted small">เครื่องที่เคยจับคู่แล้ว เว้นพอร์ตจับคู่และรหัสได้ · เมื่อสำเร็จ มือถือจะเปิด ADB ที่พอร์ต 5555 แล้วหน้านี้เชื่อมต่อให้ทันที (กด “อนุญาต” บนมือถือ) · ถ้าเปิดหน้านี้บนมือถือเครื่องเดียวกัน ให้ใช้โหมดแบ่งจอ เพราะหน้าจับคู่จะปิดเมื่อสลับแอป</p>
    <details id="wlogd" hidden><summary>รายละเอียด</summary><pre class="code" id="wlog"></pre></details></div>` : ""}
  <div class="card"><h3>เปิดโหมด Wi-Fi ให้มือถือ (ทำครั้งแรกผ่านสาย USB)</h3>
    <ol class="steps"><li>เชื่อมต่อมือถือด้วย <b>USB</b> ก่อน และให้มือถือต่อ Wi-Fi วงเดียวกับ PC</li>
    <li>กดปุ่มด้านล่าง → มือถือจะเปิดรับ ADB ที่พอร์ต 5555</li><li>ถอดสาย แล้วกด “เชื่อมต่อ” ในรายการด้านบน</li></ol>
    <div class="row"><button id="tcpip" ${S.dev && S.via === "usb" ? "" : "disabled"}>เปิดโหมด Wi-Fi (adb tcpip 5555)</button>
    <button id="tcpoff" class="ghost" ${S.dev ? "" : "disabled"}>ปิดโหมด Wi-Fi ของเครื่องนี้</button></div>
    <p class="muted small">โหมดนี้จะปิดเองเมื่อรีบูตมือถือ ต้องเสียบสายเปิดใหม่ · อุปกรณ์อื่นในวง Wi-Fi เดียวกันจะขอเชื่อมต่อได้ (มือถือจะถามอนุญาตกับคอมพิวเตอร์ที่ไม่เคยต่อ) จึงควรเปิดเฉพาะในเครือข่ายที่ไว้ใจ และปิดเมื่อเลิกใช้</p></div>`;
  $("#scan").onclick = () => detectLan();
  if ($("#selfr")) $("#selfr").onclick = () => detectLan({ quiet: true });
  if ($("#wgo")) {
    const form = () => ({ host: $("#wh").value.trim(), pairPort: $("#wp").value.trim(), code: $("#wc").value.trim(), connectPort: $("#wcp").value.trim() });
    const fill = (d) => { if (!d) return false; $("#wh").value = d.ip; if (d.pairPort) $("#wp").value = d.pairPort; if (d.connectPort) $("#wcp").value = d.connectPort; return true; };
    if (!$("#wh").value) fill(S.wd?.devices?.find((d) => d.pairPort) || S.wd?.devices?.[0] || (S.self?.ip && { ip: S.self.ip }));
    $("#wfind").onclick = (e) => guard(async () => {
      $("#wst").textContent = "กำลังค้นหา…";
      S.wd = await wdStatus();
      const d = S.wd.devices.find((x) => x.pairPort) || S.wd.devices[0];
      $("#wst").textContent = fill(d) ? (d.pairPort ? "พบมือถือที่เปิดหน้าจับคู่อยู่" : "พบมือถือที่เปิด Wireless debugging แต่ยังไม่ได้เปิดหน้าจับคู่") : "ไม่พบ — เปิด Wireless debugging และหน้าจับคู่บนมือถือค้างไว้ หรือกรอกเอง";
      $("#wgo").disabled = !S.wd.adb;
    }, e.target);
    if ($("#wdi")) $("#wdi").onclick = (e) => confirm("ดาวน์โหลด platform-tools (โปรแกรม adb ทางการ) จาก dl.google.com มาไว้ในโฟลเดอร์ tools/ ของ DroidWeb?") && guard(async () => {
      $("#wst").textContent = "กำลังดาวน์โหลด platform-tools…";
      S.wdForm = form();
      await wdInstall();
      S.wd = await wdStatus();
      toast("ติดตั้ง adb แล้ว", "ok"); go("wifi");
    }, e.target);
    $("#wgo").onclick = (e) => guard(async () => {
      const f = form();
      if (!f.host) throw new Error("ใส่ IP ของมือถือก่อน");
      if (f.code && !/^\d{6}$/.test(f.code)) throw new Error("รหัสจับคู่ต้องเป็นตัวเลข 6 หลัก");
      S.wdForm = f;
      $("#wst").textContent = "กำลังจับคู่… (อาจใช้เวลา 10–20 วินาที)";
      const showLog = (l) => { if (l?.length) { $("#wlog").textContent = l.join("\n\n"); $("#wlogd").hidden = false; } };
      try {
        const r = await wdPair(f);
        showLog(r.log);
        $("#wst").textContent = "จับคู่สำเร็จ กำลังเชื่อมต่อ…";
        await connectWifi(r.host, r.port);
      } catch (err) { showLog(err.log); $("#wst").textContent = ""; throw err; }
    }, e.target);
  }
  if ($("#selfc")) $("#selfc").onclick = (e) => guard(() => connectWifi(me.ip, 5555), e.target);
  $("#auto").onchange = (e) => localStorage.setItem("droidweb.autowifi", e.target.checked ? "1" : "0");
  el.querySelectorAll("[data-h]").forEach((b) => (b.onclick = () => guard(() => connectWifi(b.dataset.h, +b.dataset.p), b)));
  el.querySelectorAll("[data-fh]").forEach((b) => (b.onclick = () => { known.remove(b.dataset.fh, +b.dataset.fp); go("wifi"); }));
  bindRelay();
  $("#mc").onclick = (e) => { const host = $("#mh").value.trim(); if (host) guard(() => connectWifi(host, +$("#mp").value || 5555), e.target); };
  $("#tcpip").onclick = (e) => guard(async () => {
    const d = S.dev;
    const ip = ((await d.sh("ip -f inet addr show wlan0")).match(/inet ([\d.]+)/) || [])[1];
    if (!ip) throw new Error("มือถือยังไม่ได้ต่อ Wi-Fi — ต่อ Wi-Fi วงเดียวกับ PC ก่อน");
    known.save(ip, 5555, S.devName);
    await d.adb.tcpip.setPort(5555).catch(() => {});
    toast(`เปิดโหมด Wi-Fi แล้วที่ ${ip}:5555 — ถอดสายแล้วกด “เชื่อมต่อ”`, "ok");
    await sleep(2500);
    detectLan({ quiet: true });
  }, e.target);
  $("#tcpoff").onclick = (e) => confirm("ปิด ADB ผ่าน Wi-Fi ของเครื่องนี้? (การเชื่อมต่อ Wi-Fi จะหลุด)") && guard(async () => { await S.dev.adb.tcpip.disable().catch(() => {}); toast("ปิดโหมด Wi-Fi แล้ว"); }, e.target);
};

// ---------- ภาพรวม ----------
VIEWS.overview = async (el) => {
  if (needDev(el)) return;
  el.innerHTML = `<h2>ภาพรวมเครื่อง</h2><div class="grid" id="ov">กำลังอ่าน…</div>
  <div class="card"><h3>คำสั่งเครื่อง</h3><div class="row">
    <button id="b-root" class="ghost">adb root (emulator Google APIs)</button>
    <button id="b-reboot" class="ghost">รีบูต</button>
    <button id="b-ss" class="ghost">บันทึกภาพหน้าจอ</button></div>
    <p class="muted small">adb root ใช้ได้กับ emulator image แบบ <b>Google APIs</b> (ไม่ใช่ Google Play) หลังกดแล้ว adbd จะรีสตาร์ต ให้กดเชื่อมต่อใหม่</p></div>`;
  const d = S.dev;
  if (d.agent) return overviewApp(el, d);
  const props = {};
  for (const k of ["ro.product.manufacturer", "ro.product.model", "ro.build.version.release", "ro.build.version.sdk", "ro.product.cpu.abi", "ro.build.fingerprint", "ro.debuggable", "ro.secure"]) props[k] = await d.getProp(k);
  const [bat, df, size, ip, id] = await Promise.all([d.sh("dumpsys battery"), d.sh("df -h /data /sdcard"), d.sh("wm size"), d.sh("ip -f inet addr show wlan0"), d.sh("id")]);
  const level = (bat.match(/level: (\d+)/) || [])[1];
  const temp = (bat.match(/temperature: (\d+)/) || [])[1];
  const card = (t, v) => `<div class="stat"><div class="k">${t}</div><div class="v">${v}</div></div>`;
  $("#ov").innerHTML = [
    card("รุ่น", esc(props["ro.product.manufacturer"] + " " + props["ro.product.model"])),
    card("Android", `${esc(props["ro.build.version.release"])} (SDK ${esc(props["ro.build.version.sdk"])})`),
    card("CPU ABI", esc(props["ro.product.cpu.abi"])),
    card("แบตเตอรี่", level ? `${level}%${temp ? ` · ${(temp / 10).toFixed(1)}°C` : ""}` : "-"),
    card("หน้าจอ", esc((size.match(/(\d+x\d+)/g) || []).pop() || "-")),
    card("Wi-Fi IP", esc((ip.match(/inet ([\d.]+)/) || [])[1] || "-")),
    card("adbd", id.includes("uid=0") ? '<span class="tag ok">root</span>' : '<span class="tag">shell</span>'),
    card("Build", `<span class="small">${esc(props["ro.build.fingerprint"])}</span>`),
  ].join("") + `<div class="stat wide"><div class="k">พื้นที่</div><pre class="small">${esc(df)}</pre></div>`;
  $("#b-root").onclick = (e) => guard(async () => {
    const r = await d.adb.createSocketAndWait("root:");
    toast(r.trim() || "ส่งคำสั่ง root แล้ว รอเครื่องเชื่อมต่อใหม่");
  }, e.target);
  $("#b-reboot").onclick = (e) => confirm("รีบูตเครื่อง?") && guard(() => d.adb.power.reboot(), e.target);
  $("#b-ss").onclick = (e) => guard(async () => download(`screen-${Date.now()}.png`, new Blob([await d.exec("screencap -p")], { type: "image/png" })), e.target);
};

async function overviewApp(el, d) {
  el.querySelector(".card")?.remove();
  const i = d.sysinfo = await d.info();
  const card = (t, v) => `<div class="stat"><div class="k">${t}</div><div class="v">${v}</div></div>`;
  $("#ov").innerHTML = [
    card("รุ่น", esc(i.manufacturer + " " + i.model)),
    card("Android", `${esc(i.release)} (SDK ${esc(i.sdk)})`),
    card("CPU ABI", esc(i.abi || "-")),
    card("แบตเตอรี่", i.battery >= 0 ? `${i.battery}%${i.charging ? " ⚡" : ""}${i.temp ? ` · ${(i.temp / 10).toFixed(1)}°C` : ""}` : "-"),
    card("หน้าจอ", esc(i.screen || "-")),
    card("เครือข่าย", esc(i.network || "-")),
    card("พื้นที่ว่าง", `${fmtSize(i.storageFree)} / ${fmtSize(i.storageTotal)}`),
    card("การเข้าถึงไฟล์", i.storageAccess ? '<span class="tag ok">อนุญาตแล้ว</span>' : '<span class="tag warn">ยังไม่อนุญาต</span>'),
    card("การเชื่อมต่อ", '<span class="tag ok">แอป DroidWeb Helper</span>'),
    `<div class="stat"><div class="k">ใช้จากเครื่องอื่น</div><div><button class="ghost sm" id="ovlink">คัดลอกลิงก์ประจำตัว</button></div></div>`,
  ].join("") + (i.storageAccess ? "" : `<div class="stat wide"><div class="k">ยังดูไฟล์ไม่ได้</div><div>เปิดแอป DroidWeb Helper บนมือถือ แล้วกด “อนุญาตการเข้าถึงไฟล์”</div></div>`);
  if ($("#ovlink")) $("#ovlink").onclick = () => guard(copyLink);
}

// ---------- หน้าจอ ----------
// ---------- หน้าจอผ่านแอป (ไม่ใช้ ADB) ----------
function screenApp(el) {
  const d = S.dev;
  el.innerHTML = `<div class="scr-wrap">
  <div class="scr-bar">
    <h2>หน้าจอมือถือ</h2>
    <button id="sStart">${icon("screen")}<span>ดูหน้าจอ</span></button>
    <button class="ghost" id="sStop" hidden>${icon("close")}<span>หยุดดูหน้าจอ</span></button>
  </div>
  <div id="sMsg" class="muted"></div>
  <div class="scr-stage" id="stage" hidden>
    <img id="scr" alt="" draggable="false">
    <div class="scr-keys">
      <button class="icon-btn" data-k="back" title="ย้อนกลับ">${icon("back")}</button>
      <button class="icon-btn" data-k="home" title="หน้าหลัก">${icon("home")}</button>
      <button class="icon-btn" data-k="recents" title="แอปล่าสุด">${icon("recents")}</button>
      <button class="icon-btn" data-k="notifications" title="แถบแจ้งเตือน">${icon("bell")}</button>
    </div>
  </div>
  <p class="muted small" id="sHelp" hidden>คลิก = แตะ · คลิกค้าง = แตะค้าง · ลากเมาส์ = ปัด · หมุนลูกกลิ้งเมาส์ = เลื่อนขึ้นลง</p></div>`;
  let sess = null, url = null, info = null;
  const msg = (t, kind = "") => { $("#sMsg").className = kind === "err" ? "err" : "muted"; $("#sMsg").innerHTML = t; };
  const stop = () => {
    sess?.stop(); sess = null;
    if (url) { URL.revokeObjectURL(url); url = null; }
    if (!$("#sStart")) return;
    $("#sStart").hidden = false; $("#sStop").hidden = true; $("#stage").hidden = true; $("#sHelp").hidden = true;
  };
  S.stoppers.push(stop);
  $("#sStart").onclick = () => guard(async () => {
    msg(`${icon("mobile")} <b>ดูที่มือถือ:</b> กด “เริ่มเลย” ที่หน้าต่างแชร์หน้าจอ (ถ้าไม่เห็นหน้าต่าง ให้แตะแจ้งเตือน “PC ขอดูหน้าจอมือถือ”)`);
    try {
      sess = await d.screen((jpg) => {
        const img = $("#scr"); if (!img) return;
        const u = URL.createObjectURL(new Blob([jpg], { type: "image/jpeg" }));
        img.src = u; if (url) URL.revokeObjectURL(url); url = u;
      }, () => { if ($("#sMsg") && sess) { msg("หยุดแชร์หน้าจอแล้ว"); stop(); } });
    } catch (e) { msg(esc(e.message), "err"); return; }
    info = sess.info;
    $("#sStart").hidden = true; $("#sStop").hidden = false; $("#stage").hidden = false; $("#sHelp").hidden = false;
    msg(info.touch ? "" : `ดูหน้าจอได้แล้ว แต่ยังแตะจาก PC ไม่ได้ — บนมือถือเปิดแอป DroidWeb Helper แล้วกด “อนุญาตให้ PC แตะหน้าจอ” (ทำครั้งเดียว)`);
  }, $("#sStart"));
  $("#sStop").onclick = () => { stop(); d.call("screenstop").catch(() => {}); msg("หยุดแล้ว — มือถือเลิกแชร์หน้าจอแล้ว"); };
  // แปลงตำแหน่งเมาส์บนภาพเป็นพิกเซลจริงของจอมือถือ
  const img = $("#scr");
  const pos = (e) => { const r = img.getBoundingClientRect(); return [Math.round((e.clientX - r.left) / r.width * info.w), Math.round((e.clientY - r.top) / r.height * info.h)]; };
  const send = (a) => d.input(a).catch((e) => msg(esc(e.message), "err"));
  let down = null;
  img.onmousedown = (e) => { if (e.button !== 0 || !info) return; e.preventDefault(); down = { p: pos(e), t: performance.now() }; };
  img.onmouseup = (e) => {
    if (!down || !info) return;
    const [x, y] = down.p, [x2, y2] = pos(e), dt = performance.now() - down.t; down = null;
    if (Math.hypot(x2 - x, y2 - y) < info.w * 0.02) send(dt > 500 ? { t: "long", x, y } : { t: "tap", x, y });
    else send({ t: "swipe", x, y, x2, y2, ms: Math.max(120, Math.min(dt, 1500)) });
  };
  img.onmouseleave = () => (down = null);
  let wheelBusy = false;
  img.onwheel = (e) => {
    e.preventDefault(); if (!info || wheelBusy) return; wheelBusy = true; setTimeout(() => (wheelBusy = false), 350);
    const [x, y] = pos(e), dy = Math.round(info.h * 0.3) * Math.sign(e.deltaY);
    send({ t: "swipe", x, y, x2: x, y2: Math.max(1, Math.min(info.h - 1, y - dy)), ms: 250 });
  };
  el.querySelector(".scr-keys").onclick = (e) => { const b = e.target.closest("[data-k]"); if (b) send({ t: "key", k: b.dataset.k }); };
}

VIEWS.screen = (el) => {
  if (S.dev?.agent) return screenApp(el);
  if (needAdb(el, "ดูหน้าจอ")) return;
  el.innerHTML = `<h2>หน้าจอ & Layout</h2>
  <div class="screen-wrap">
    <div class="screen-col">
      <div class="row">
        <label><input type="checkbox" id="auto" checked> รีเฟรชอัตโนมัติ</label>
        <button class="ghost" data-key="4">◁ Back</button><button class="ghost" data-key="3">○ Home</button>
        <button class="ghost" data-key="187">▢ Recents</button><button class="ghost" data-key="26">Power</button>
        <button class="ghost" data-key="24">Vol+</button><button class="ghost" data-key="25">Vol−</button>
      </div>
      <div class="row"><input id="txt" placeholder="พิมพ์ข้อความส่งเข้ามือถือ (ภาษาอังกฤษ)" style="flex:1"><button id="send">ส่ง</button></div>
      <div class="screen"><img id="scr" alt=""><canvas id="ov"></canvas></div>
      <p class="muted small">คลิก = แตะ · ลาก = ปัด · ภาพมาจาก <code>screencap</code> (ช้ากว่า scrcpy แต่ไม่ต้องติดตั้งอะไร)</p>
    </div>
    <div class="screen-side card">
      <div class="row"><h3 style="margin:0;flex:1">Layout (uiautomator dump)</h3><button id="dump">Dump</button></div>
      <input id="nf" placeholder="กรอง text / resource-id / class">
      <div id="nodes" class="nodes muted small">กด Dump เพื่ออ่านโครงสร้างหน้าจอปัจจุบัน — ใช้หาข้อความ/resource-id ไปค้นต่อใน jadx</div>
    </div>
  </div>`;
  const d = S.dev, img = $("#scr"), cv = $("#ov");
  let alive = true, nat = { w: 1, h: 1 }, nodes = [];
  S.stoppers.push(() => (alive = false));
  const shot = async () => {
    const b = await d.exec("screencap -p");
    const url = URL.createObjectURL(new Blob([b], { type: "image/png" }));
    await new Promise((r) => { img.onload = r; img.onerror = r; img.src = url; });
    nat = { w: img.naturalWidth, h: img.naturalHeight };
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  (async () => { while (alive) { try { if ($("#auto")?.checked || !img.src) await shot(); } catch (e) { console.warn(e); } await sleep(400); } })();
  const pt = (e) => { const r = img.getBoundingClientRect(); return [Math.round((e.clientX - r.left) * nat.w / r.width), Math.round((e.clientY - r.top) * nat.h / r.height)]; };
  let down = null;
  cv.onmousedown = (e) => { down = { p: pt(e), t: Date.now() }; };
  cv.onmouseup = async (e) => {
    if (!down) return;
    const [x1, y1] = down.p, [x2, y2] = pt(e), dt = Math.max(100, Date.now() - down.t);
    down = null;
    if (Math.hypot(x2 - x1, y2 - y1) < 12) await d.sh(`input tap ${x1} ${y1}`);
    else await d.sh(`input swipe ${x1} ${y1} ${x2} ${y2} ${Math.min(dt, 1500)}`);
    if (!$("#auto").checked) shot();
  };
  el.querySelectorAll("[data-key]").forEach((b) => (b.onclick = () => guard(() => d.sh(`input keyevent ${b.dataset.key}`))));
  $("#send").onclick = (e) => guard(async () => {
    const t = $("#txt").value;
    if (!t) return;
    await d.sh(`input text ${q(t.replace(/ /g, "%s"))}`);
    $("#txt").value = "";
  }, e.target);
  const drawBox = (n) => {
    cv.width = img.clientWidth; cv.height = img.clientHeight;
    const c = cv.getContext("2d"); c.clearRect(0, 0, cv.width, cv.height);
    if (!n) return;
    const sx = cv.width / nat.w, sy = cv.height / nat.h;
    c.strokeStyle = "#ff3b6b"; c.lineWidth = 2;
    c.strokeRect(n.b[0] * sx, n.b[1] * sy, (n.b[2] - n.b[0]) * sx, (n.b[3] - n.b[1]) * sy);
  };
  const renderNodes = () => {
    const f = $("#nf").value.toLowerCase();
    const list = nodes.filter((n) => !f || (n.text + n.id + n.cls + n.desc).toLowerCase().includes(f));
    $("#nodes").innerHTML = list.slice(0, 400).map((n, i) => `<div class="node" data-i="${nodes.indexOf(n)}" style="padding-left:${n.depth * 8}px">
      <b>${esc(n.cls.split(".").pop())}</b> ${n.id ? `<code>${esc(n.id.split("/").pop())}</code>` : ""} ${n.text ? `“${esc(n.text)}”` : ""} ${n.desc ? `<i>${esc(n.desc)}</i>` : ""}${n.click ? ' <span class="tag">click</span>' : ""}</div>`).join("") || "ไม่พบ";
    $("#nodes").querySelectorAll(".node").forEach((x) => {
      x.onmouseenter = () => drawBox(nodes[+x.dataset.i]);
      x.onmouseleave = () => drawBox(null);
      x.onclick = () => { const n = nodes[+x.dataset.i]; navigator.clipboard?.writeText(n.id || n.text || n.cls); toast("คัดลอก: " + (n.id || n.text || n.cls)); };
    });
  };
  $("#nf").oninput = renderNodes;
  $("#dump").onclick = (e) => guard(async () => {
    const out = await d.sh("uiautomator dump /sdcard/window_dump.xml >/dev/null && cat /sdcard/window_dump.xml");
    const xml = new DOMParser().parseFromString(out.slice(out.indexOf("<?xml")), "text/xml");
    nodes = [];
    const walk = (node, depth) => {
      for (const c of node.children) {
        if (c.tagName === "node") {
          const b = (c.getAttribute("bounds").match(/\d+/g) || [0, 0, 0, 0]).map(Number);
          nodes.push({ depth, b, text: c.getAttribute("text") || "", id: c.getAttribute("resource-id") || "", cls: c.getAttribute("class") || "", desc: c.getAttribute("content-desc") || "", click: c.getAttribute("clickable") === "true", pkg: c.getAttribute("package") });
        }
        walk(c, depth + 1);
      }
    };
    walk(xml.documentElement, 0);
    renderNodes();
  }, e.target);
};

// ---------- ไฟล์ ----------
VIEWS.files = (el) => {
  if (needDev(el)) return;
  let cwd = sessionStorage.getItem("droidweb.cwd") || "/sdcard";
  const d = S.dev;
  const urls = [];
  S.stoppers.push(() => urls.forEach((u) => URL.revokeObjectURL(u)));
  el.innerHTML = `<div class="fm" id="fm">
  <div class="fm-bar">
    <button class="icon-btn" id="up" title="ขึ้นหนึ่งระดับ">${icon("up")}</button>
    <button class="icon-btn" id="home" title="หน้าแรก (ที่เก็บข้อมูลภายใน)">${icon("home")}</button>
    <div class="crumbs" id="crumbs"></div>
    <button class="icon-btn" id="reload" title="รีเฟรช">${icon("refresh")}</button>
    <button class="icon-btn" id="mkdir" title="โฟลเดอร์ใหม่">${icon("newFolder")}</button>
    <label class="btn" title="อัปโหลดไฟล์จาก PC">${icon("upload")}<span>อัปโหลด</span><input type="file" id="upl" multiple hidden></label>
  </div>
  <div class="fm-sel" id="sel" hidden><span id="selN"></span><button class="ghost sm" id="sDl">${icon("download")}ดาวน์โหลด</button><button class="ghost sm danger" id="sRm">${icon("del")}ลบ</button><button class="ghost sm" id="sClr">${icon("close")}ยกเลิก</button></div>
  <div id="prog" class="fm-prog" hidden><div class="fm-bar-fill" id="progBar"></div><span id="progTxt"></span></div>
  <div class="fm-grid" id="ls"></div>
  <p class="muted small fm-hint">ลากไฟล์มาวางเพื่ออัปโหลด · ดับเบิลคลิกเพื่อเปิด · คลิกขวาเพื่อดูเมนู</p>
  <div class="fm-drop" id="drop">${icon("upload")}<div>วางไฟล์เพื่ออัปโหลดเข้า <b id="dropTo"></b></div></div>
  <div class="ctx" id="ctx" hidden></div></div>`;
  const TYPES = [
    [/\.(jpe?g|png|gif|webp|bmp|heic|heif)$/i, "image", "t-img"], [/\.(mp4|mkv|mov|avi|webm|3gp)$/i, "movie", "t-vid"],
    [/\.(mp3|m4a|aac|wav|flac|ogg|opus|amr)$/i, "music", "t-aud"], [/\.pdf$/i, "pdf", "t-pdf"], [/\.(apk|apks|xapk)$/i, "apk", "t-apk"],
    [/\.(zip|rar|7z|tar|gz)$/i, "zip", "t-zip"], [/\.(txt|md|json|xml|csv|log|docx?|xlsx?|pptx?)$/i, "doc", "t-doc"],
  ];
  const kind = (x) => (x.dir ? ["folder", "t-dir"] : (TYPES.find(([re]) => re.test(x.name)) || [0, "file", "t-file"]).slice(1));
  const join = (n) => (cwd.endsWith("/") ? cwd : cwd + "/") + n;
  let ents = [], sel = new Set(), last = -1, loadGen = 0;
  const showSel = () => {
    $("#ls").querySelectorAll(".tile").forEach((t) => t.classList.toggle("on", sel.has(t.dataset.n)));
    $("#sel").hidden = !sel.size; $("#selN").textContent = `เลือก ${sel.size} รายการ`;
  };
  const prog = (txt, frac) => { $("#prog").hidden = !txt; $("#progTxt").textContent = txt || ""; $("#progBar").style.width = Math.round((frac || 0) * 100) + "%"; };
  const crumbs = () => {
    const parts = cwd.split("/").filter(Boolean);
    $("#crumbs").innerHTML = `<a href="#" data-p="/">/</a>` + parts.map((p, i) => `${icon("chevron", "sm")}<a href="#" data-p="/${esc(parts.slice(0, i + 1).join("/"))}">${esc(p === "sdcard" ? "ที่เก็บข้อมูลภายใน" : p)}</a>`).join("");
  };
  const thumbs = async (gen) => {
    // ภาพตัวอย่าง: ดึงเฉพาะรูปขนาดไม่เกิน 3 MB ทีละรูป สูงสุด 60 รูปต่อโฟลเดอร์
    const imgs = ents.filter((x) => !x.dir && /\.(jpe?g|png|gif|webp|bmp)$/i.test(x.name) && Number(x.size) <= 3 * 1048576).slice(0, 60);
    for (const x of imgs) {
      if (gen !== loadGen || !$("#ls")) return;
      try {
        const b = await d.pull(join(x.name));
        if (gen !== loadGen) return;
        const u = URL.createObjectURL(new Blob([b])); urls.push(u);
        const t = $("#ls").querySelector(`.tile[data-n="${CSS.escape(x.name)}"] .thumb`);
        if (t) { t.innerHTML = `<img src="${u}" alt="">`; t.classList.add("has"); }
      } catch { /* ข้ามรูปที่อ่านไม่ได้ */ }
    }
  };
  const load = async () => {
    const gen = ++loadGen;
    sessionStorage.setItem("droidweb.cwd", cwd);
    crumbs(); $("#dropTo").textContent = cwd;
    sel.clear(); showSel();
    $("#ls").innerHTML = `<div class="muted">กำลังอ่าน…</div>`;
    const raw = await d.readdir(cwd);
    if (gen !== loadGen) return;
    ents = raw.filter((x) => x.name !== "." && x.name !== "..").map((x) => ({ ...x, dir: x.type === 4 || x.type === 10 }))
      .filter((x) => !x.name.startsWith(".")).sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name, "th"));
    $("#ls").innerHTML = ents.map((x) => {
      const [ic, cls] = kind(x);
      return `<div class="tile ${cls}" data-n="${esc(x.name)}" tabindex="0" title="${esc(x.name)}">
        <div class="thumb">${icon(ic, "big")}</div><div class="nm">${esc(x.name)}</div>
        <div class="meta">${x.dir ? "" : fmtSize(x.size)}</div><div class="meta dt">${Number(x.mtime) ? new Date(Number(x.mtime) * 1000).toLocaleString(LOC(), { dateStyle: "short", timeStyle: "short" }) : ""}</div></div>`;
    }).join("") || `<div class="empty">${icon("folder", "big")}<div>โฟลเดอร์ว่าง หรือไม่มีสิทธิ์อ่าน</div></div>`;
    thumbs(gen);
  };
  const dl = (names) => guard(async () => {
    for (const n of names) {
      const x = ents.find((e) => e.name === n); if (!x || x.dir) continue;
      const b = await d.pull(join(n), (got) => prog(`ดาวน์โหลด ${n} ${fmtSize(got)}`, Number(x.size) ? got / Number(x.size) : 0));
      download(n, b);
    }
    prog("");
  });
  const open = (n) => { const x = ents.find((e) => e.name === n); if (!x) return; if (x.dir) { cwd = join(n); guard(load); } else dl([n]); };
  const rm = (names) => {
    if (!names.length || !confirm(`ลบ ${names.length === 1 ? names[0] : names.length + " รายการ"} ถาวร? กู้คืนไม่ได้`)) return;
    guard(async () => { for (const n of names) { if (d.agent) await d.rm(join(n)); else await d.adb.rm(join(n), { recursive: true, force: true }); } toast(`ลบ ${names.length} รายการแล้ว`, "ok"); load(); });
  };
  const upload = async (files) => {
    if (!files.length) return;
    for (const [i, f] of files.entries()) await d.push(join(f.name), f, (s, t) => prog(`อัปโหลด ${f.name} (${i + 1}/${files.length})`, s / t));
    prog(""); toast(`อัปโหลด ${files.length} ไฟล์แล้ว`, "ok"); load();
  };
  const ls = $("#ls");
  ls.onclick = (e) => {
    const t = e.target.closest(".tile"); if (!t) { sel.clear(); return showSel(); }
    const n = t.dataset.n, idx = ents.findIndex((x) => x.name === n);
    if (e.shiftKey && last >= 0) { const [a, b] = [Math.min(last, idx), Math.max(last, idx)]; ents.slice(a, b + 1).forEach((x) => sel.add(x.name)); }
    else if (e.ctrlKey || e.metaKey) sel.has(n) ? sel.delete(n) : sel.add(n);
    else { sel.clear(); sel.add(n); }
    last = idx; showSel();
  };
  ls.ondblclick = (e) => { const t = e.target.closest(".tile"); if (t) open(t.dataset.n); };
  ls.onkeydown = (e) => {
    const t = e.target.closest(".tile"); if (!t) return;
    if (e.key === "Enter") open(t.dataset.n);
    if (e.key === "Delete") rm(sel.size ? [...sel] : [t.dataset.n]);
  };
  const ctx = $("#ctx");
  const hideCtx = () => (ctx.hidden = true);
  ls.oncontextmenu = (e) => {
    const t = e.target.closest(".tile"); if (!t) return;
    e.preventDefault();
    const n = t.dataset.n; if (!sel.has(n)) { sel.clear(); sel.add(n); showSel(); }
    const x = ents.find((v) => v.name === n), many = sel.size > 1;
    ctx.innerHTML = (x.dir && !many ? `<button data-c="open">${icon("folder")}เปิด</button>` : `<button data-c="dl">${icon("download")}ดาวน์โหลด${many ? ` (${sel.size})` : ""}</button>`)
      + `<button data-c="rm" class="danger">${icon("del")}ลบ${many ? ` (${sel.size})` : ""}</button>`;
    const r = $("#fm").getBoundingClientRect();
    ctx.style.left = Math.min(e.clientX - r.left, r.width - 200) + "px"; ctx.style.top = (e.clientY - r.top) + "px"; ctx.hidden = false;
  };
  ctx.onclick = (e) => {
    const b = e.target.closest("[data-c]"); if (!b) return; hideCtx();
    ({ open: () => open([...sel][0]), dl: () => dl([...sel].filter((n) => !ents.find((x) => x.name === n)?.dir)), rm: () => rm([...sel]) })[b.dataset.c]();
  };
  const onDoc = (e) => { if (!e.target.closest("#ctx")) hideCtx(); };
  document.addEventListener("click", onDoc); S.stoppers.push(() => document.removeEventListener("click", onDoc));
  $("#crumbs").onclick = (e) => { const a = e.target.closest("[data-p]"); if (!a) return; e.preventDefault(); cwd = a.dataset.p; guard(load); };
  $("#up").onclick = () => { cwd = cwd.replace(/\/[^/]+\/?$/, "") || "/"; guard(load); };
  $("#home").onclick = () => { cwd = "/sdcard"; guard(load); };
  $("#reload").onclick = () => guard(load);
  $("#mkdir").onclick = () => { const n = prompt("ชื่อโฟลเดอร์ใหม่"); if (n) guard(async () => { if (d.agent) await d.mkdir(join(n)); else await d.sh(`mkdir -p ${q(join(n))}`); load(); }); };
  $("#upl").onchange = (e) => guard(() => upload([...e.target.files]));
  $("#sDl").onclick = () => dl([...sel].filter((n) => !ents.find((x) => x.name === n)?.dir));
  $("#sRm").onclick = () => rm([...sel]);
  $("#sClr").onclick = () => { sel.clear(); showSel(); };
  const fm = $("#fm"), drop = $("#drop");
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  fm.ondragenter = (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; drop.classList.add("on"); };
  fm.ondragleave = () => { if (--depth <= 0) { depth = 0; drop.classList.remove("on"); } };
  fm.ondragover = (e) => { if (hasFiles(e)) e.preventDefault(); };
  fm.ondrop = (e) => { e.preventDefault(); depth = 0; drop.classList.remove("on"); guard(() => upload([...e.dataTransfer.files])); };
  guard(load);
};

// ---------- แอป ----------
const HELPER_APPS = "content://io.github.xarif09.droidweb.helper.apps/";
/** ถามแอป DroidWeb Helper ผ่าน adb (ถ้าติดตั้งอยู่) — คืน null เมื่อไม่มีแอปหรือเป็นรุ่นเก่า */
async function helperQuery(what, all) {
  try { const o = JSON.parse(await S.dev.sh(`content read --uri '${HELPER_APPS}${what}?all=${all ? 1 : 0}'`)); return o.ok ? o : null; } catch { return null; }
}
async function listPackages(all) {
  const byName = (a, b) => (a.label || a.pkg).localeCompare(b.label || b.pkg, "th");
  if (S.dev.agent) return (await S.dev.apps(all)).sort(byName);
  const out = await S.dev.sh(`pm list packages -f ${all ? "" : "-3"}`);
  const list = out.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("package:")).map((l) => {
    const s = l.slice(8), i = s.lastIndexOf("=");
    return { path: s.slice(0, i), pkg: s.slice(i + 1) };
  });
  const extra = new Map(((await helperQuery("list", all))?.apps || []).map((a) => [a.pkg, a]));
  S.appNames = extra.size > 0;
  return list.map((p) => ({ ...p, ...(extra.get(p.pkg) || {}) })).sort(byName);
}
/** ไอคอนแอป (WebP base64 ต่อ package) — คืน {} เมื่อดึงไม่ได้ */
async function appIcons(all) {
  try { return S.dev.agent ? await S.dev.icons(all) : (await helperQuery("icons", all))?.icons || {}; } catch { return {}; }
}

async function installApks(files, onStatus) {
  const d = S.dev;
  if (files.length === 1) {
    const p = `/data/local/tmp/droidweb_${Date.now()}.apk`;
    await d.push(p, files[0], (s, t) => onStatus(`ส่ง ${files[0].name} ${Math.round(s * 100 / t)}%`));
    onStatus("กำลังติดตั้ง…");
    const r = await d.sh(`pm install -r ${p}; rm ${p}`);
    if (!r.includes("Success")) throw new Error(r.trim());
    return r;
  }
  // split APK = install-multiple
  const total = files.reduce((a, f) => a + f.size, 0);
  const cr = await d.sh(`pm install-create -r -S ${total}`);
  const sid = (cr.match(/\[(\d+)\]/) || [])[1];
  if (!sid) throw new Error(cr);
  for (const [i, f] of files.entries()) {
    const p = `/data/local/tmp/droidweb_${i}.apk`;
    await d.push(p, f, (s, t) => onStatus(`ส่ง ${f.name} ${Math.round(s * 100 / t)}%`));
    const w = await d.sh(`pm install-write -S ${f.size} ${sid} ${i}_${q(f.name)} ${p}; rm ${p}`);
    if (!w.includes("Success")) throw new Error(w);
  }
  const r = await d.sh(`pm install-commit ${sid}`);
  if (!r.includes("Success")) throw new Error(r.trim());
  return r;
}

VIEWS.apps = (el) => {
  if (needDev(el)) return;
  el.innerHTML = `<div class="row"><input id="flt" placeholder="ค้นหาแอป" style="flex:1"><label><input type="checkbox" id="all"> รวมแอประบบ</label>
  <label class="btn" title="เลือกหลายไฟล์พร้อมกันได้สำหรับ split APK">ติดตั้ง APK<input type="file" id="inst" accept=".apk" multiple hidden></label></div>
  <div id="st" class="muted small"></div><div id="hint" class="muted small"></div>
  <div class="apps" id="pk"><div class="muted">กำลังอ่าน…</div></div>`;
  let pkgs = [], icons = {}, gen = 0;
  const render = () => {
    const f = $("#flt").value.toLowerCase();
    const btn = (a, p, t, cls = "ghost") => `<button class="${cls} sm" data-a="${a}" data-p="${esc(p)}">${t}</button>`;
    $("#pk").innerHTML = pkgs.filter((p) => (p.pkg + " " + (p.label || "")).toLowerCase().includes(f)).map((p) => `<div class="app">
      ${icons[p.pkg] ? `<img class="app-ic" src="data:image/webp;base64,${icons[p.pkg]}" alt="">` : `<div class="app-ic ph" data-noi18n>${esc((p.label || p.pkg.split(".").pop() || "?")[0].toUpperCase())}</div>`}
      <div class="app-nm"><b data-noi18n>${esc(p.label || p.pkg)}</b><div class="muted small" data-noi18n>${esc(p.pkg)}${p.version ? " · " + esc(p.version) : ""}${p.size ? " · " + fmtSize(p.size) : ""}</div></div>
      <div class="app-act">${S.dev.agent ? btn("apk", p.pkg, "ดาวน์โหลด APK") : btn("open", p.pkg, "เปิด") + btn("stop", p.pkg, "หยุด") + btn("info", p.pkg, "ข้อมูล") + btn("rm", p.pkg, "ถอน", "ghost danger")}</div></div>`).join("") || `<div class="muted">ไม่พบแอป</div>`;
  };
  const load = async () => {
    const g = ++gen, all = $("#all").checked;
    pkgs = await listPackages(all); render();
    $("#hint").textContent = S.dev.agent || S.appNames ? "" : "ติดตั้งแอป DroidWeb Helper บนมือถือเพื่อแสดงชื่อและรูปแอปเหมือนบนมือถือ";
    const ic = await appIcons(all);
    if (g === gen && $("#pk")) { icons = ic; render(); }
  };
  $("#flt").oninput = render;
  $("#all").onchange = () => guard(load);
  $("#pk").onclick = (e) => {
    const b = e.target.closest("[data-a]"); if (!b) return;
    const p = b.dataset.p, d = S.dev;
    ({
      apk: () => guard(async () => { const a = pkgs.find((x) => x.pkg === p); download(p + ".apk", await d.pull(a.path, (n) => ($("#st").textContent = `ดาวน์โหลด ${fmtSize(n)}`))); $("#st").textContent = ""; }, b),
      open: () => guard(() => d.sh(`monkey -p ${q(p)} -c android.intent.category.LAUNCHER 1`), b),
      stop: () => guard(() => d.sh(`am force-stop ${q(p)}`), b),
      info: () => guard(async () => {
        const o = await d.sh(`dumpsys package ${q(p)}`);
        const g = (re) => (o.match(re) || [])[1] || "-";
        alert(`${p}\nversionName: ${g(/versionName=(\S+)/)}\nversionCode: ${g(/versionCode=(\d+)/)}\ntargetSdk: ${g(/targetSdk=(\d+)/)}\nติดตั้ง: ${g(/firstInstallTime=(.+)/)}\nอัปเดต: ${g(/lastUpdateTime=(.+)/)}\nflags: ${g(/pkgFlags=\[(.+?)\]/)}`);
      }, b),
      rm: () => confirm(`ถอนการติดตั้ง ${p}? ข้อมูลของแอปจะถูกลบด้วย`) && guard(async () => { toast((await d.sh(`pm uninstall ${q(p)}`)).trim()); load(); }, b),
    })[b.dataset.a]();
  };
  $("#inst").onchange = (e) => guard(async () => {
    const r = await installApks([...e.target.files], (s) => ($("#st").textContent = s));
    $("#st").textContent = ""; toast("ติดตั้งสำเร็จ " + r.trim(), "ok"); e.target.value = ""; load();
  });
  guard(load);
};

// ---------------- boot ----------------
if ("serviceWorker" in navigator && !import.meta.env.DEV) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
$("#menu").innerHTML = icon("menu");
$("#menu").onclick = () => setDrawer(!$("#sidebar").classList.contains("open"));
$("#scrim").onclick = () => setDrawer(false);
if (LAN_PAGE) $("#warn").innerHTML = `หน้านี้เปิดผ่าน PC ในวง LAN — ใช้ได้เฉพาะการเชื่อมต่อผ่าน <b>Wi-Fi</b> (USB ต้องเปิดจาก https หรือ localhost)`;
else if (!webUsbSupported()) $("#warn").innerHTML = `เบราว์เซอร์นี้ไม่รองรับ WebUSB — ใช้ <b>Chrome</b> หรือ <b>Edge</b> บน PC (ยังใช้หน้าวิเคราะห์ APK จากไฟล์ได้)`;
initI18n(() => { renderHeader(); go(S.view); });
window.__dw = { S, go, missing }; // ไว้ตรวจ/ดีบักจาก console
renderHeader();
const linked = parseLink(location.hash);
if (linked) { relayCfg.set({ url: linked.u, room: linked.r }); history.replaceState(null, "", location.pathname + location.search); }
if (SELF()) { renderHeader(); $("#warn").innerHTML = ""; }
S.join = parseJoin(location.hash);
go(S.join ? "join" : location.hash.slice(1) || (LAN_PAGE ? "wifi" : "overview"));
detectLan({ auto: true });
// หน้านี้ถูกเปิดจาก server ของผู้ใช้เอง (relay): ออก QR ให้ทันทีโดยไม่ต้องตั้งค่าอะไร
if (!S.join && !relayCfg.get().room) selfRelay().then((r) => { if (r) { relayCfg.set(r); renderHeader(); $("#warn").innerHTML = ""; if (!S.dev) go(S.view); } });
window.addEventListener("hashchange", () => { const v = location.hash.slice(1); if (v && v !== S.view) go(v); });
