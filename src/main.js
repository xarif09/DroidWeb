import "./style.css";
import { connectUsb, connectTcp, helperStatus, helperHello, helperPeers, wdStatus, wdInstall, wdPair, scanLan, setHelperCode, LAN_PAGE, Device, webUsbSupported, q, relayCfg, relayBase, relayHealth, relayNewRoom, relayWatch, connectRelay, joinLink, parseJoin, joinHash, helperRelay, selfRelay, DEFAULT_RELAY, HERE, personalLink, parseLink } from "./adb.js";
import { connectAgent } from "./agent.js";
import { WebAgent } from "./webagent.js";
import { ScreenView, canH264 } from "./screenview.js";
import { filesView } from "./files.js";
const HELPER_APK = "https://github.com/xarif09/DroidWeb/releases/download/helper-latest/droidweb-helper.apk";
const MOBILE = /Android|iPhone|iPad/i.test(navigator.userAgent);
/** หน้านี้เปิดอยู่ในแอป DroidWeb Helper บนมือถือเอง: แอปมีแถบบน ปุ่มสแกน QR และหน้าตั้งค่าของตัวเอง */
const IN_APP = /DroidWebApp\//.test(navigator.userAgent);
if (IN_APP) document.documentElement.classList.add("in-app");
const APP_VIEWS = ["overview", "files", "apps"];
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
/** หัวหน้า: ชื่อหน้า + คำอธิบายบรรทัดเดียว */
const head = (title, lead) => `<h2>${title}</h2><p class="lead">${lead}</p>`;
/** การ์ดจับคู่: มือถือติดตั้งแอป DroidWeb Helper แล้วสแกน QR ครั้งเดียว ใช้ได้ทั้งวงเดียวกันและคนละเครือข่าย (ผ่าน relay) */
function relayCard() {
  if (LAN_PAGE) return "";
  const c = relayCfg.get();
  const st = S.relay || {};
  if (IN_APP) return `<div class="card" id="relaycard"><h3>กำลังเชื่อมต่อกับแอป…</h3>
    <p class="muted">ถ้ารอนานเกินไป กด “ตั้งค่า” ด้านบน แล้วดูว่าการจับคู่ไม่ได้หยุดชั่วคราวอยู่</p>
    <div class="row"><button id="rlapp">ลองอีกครั้ง</button></div></div>`;
  if (!c.room && S.autoPair) return `<div class="card"><h3>จับคู่มือถือ</h3><p class="muted">กำลังสร้าง QR…</p></div>`;
  // หน้าเว็บที่มี relay ประจำ: ผู้ใช้ไม่ต้องรู้จัก relay เลย ถ้าติดต่อไม่ได้ก็แค่ลองใหม่
  if (!c.room && DEFAULT_RELAY) return `<div class="card"><h3>จับคู่มือถือ</h3><p>สร้าง QR ไม่สำเร็จ ตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง</p>
    <div class="row"><button id="rlauto">ลองอีกครั้ง</button></div></div>`;
  if (!c.url || !c.room) return `<div class="card" id="relaycard"><h3>ตั้งค่า relay ก่อน</h3>
    <p>ใส่ที่อยู่และรหัสของ relay หนึ่งครั้ง แล้วหน้านี้จะแสดง QR ให้มือถือสแกน</p>
    <div class="row"><input id="rlu" placeholder="ที่อยู่ relay เช่น https://example.ts.net/droidweb" style="flex:2;min-width:220px" value="${esc(c.url || "")}">
    <input id="rlk" type="password" placeholder="รหัส relay" style="flex:1;min-width:140px" autocomplete="off"><button id="rlsave">บันทึกและสร้าง QR</button></div>
    <p class="small muted">ค่าเหล่านี้เก็บในเบราว์เซอร์นี้เท่านั้น ไม่ถูกส่งไปที่อื่นนอกจาก relay ของคุณ</p></div>`;
  if (st.online) return `<div class="card" id="relaycard"><h3>มือถือที่จับคู่ไว้</h3>
    <p><b data-noi18n>${esc(st.name || "")}</b> <span class="tag ok">พร้อมใช้งาน</span></p>
    <div class="row"><button id="rlapp">เชื่อมต่อ</button></div></div>`;
  return `<div class="card" id="relaycard"><h3>จับคู่มือถือ</h3>
    <div class="row" style="align-items:flex-start"><div class="qr" data-noi18n>${qrSvg(joinLink(c.url, c.room))}</div>
    <div style="flex:1;min-width:200px"><ol class="steps"><li>สแกน QR นี้ด้วยกล้องของมือถือ</li>
    <li>มีแอปอยู่แล้ว แอปจะเปิดให้เอง กด <b>อนุญาต</b></li>
    <li>ยังไม่มีแอป เลือก <b>ติดตั้งแอป</b> หรือ <b>ใช้บนเว็บ</b> ได้จากหน้าที่เปิดขึ้น</li></ol>
    <p>${st.relay ? '<span class="tag warn">กำลังรอมือถือ…</span>' : '<span class="tag warn">กำลังต่อ relay…</span>'}</p>
    <p class="small muted">QR นี้คือกุญแจเข้าถึงมือถือเครื่องนั้น อย่าส่งต่อ</p></div></div></div>`;
}
/** จัดการการจับคู่ที่มีอยู่: ใช้จากเครื่องอื่น และจับคู่เครื่องใหม่ */
function pairTools() {
  const c = relayCfg.get();
  if (LAN_PAGE || IN_APP || !c.url || !c.room) return "";
  return `<div class="card"><h3>จัดการการจับคู่</h3>
    <div class="opt"><div><b>ใช้จากเครื่องอื่น</b><div class="small muted">ลิงก์ประจำตัว: เปิดจาก PC หรือมือถือเครื่องไหนก็ใช้มือถือเครื่องนี้ได้ทันที อย่าส่งให้คนอื่น</div></div><button id="rllink" class="ghost">คัดลอกลิงก์</button></div>
    <div class="opt"><div><b>จับคู่เครื่องใหม่</b><div class="small muted">ออก QR ใหม่ มือถือที่จับคู่ไว้จะใช้ไม่ได้จนกว่าจะสแกนอีกครั้ง</div></div><button id="rlreset" class="ghost">สร้าง QR ใหม่</button></div></div>`;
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
/** ขอห้องเองแล้วแสดง QR โดยผู้ใช้ไม่ต้องกรอกอะไร */
async function autoPair() {
  if (S.autoPair || S.join || IN_APP || relayCfg.get().room) return;
  S.autoPair = true;
  if (!S.dev) go(S.view);
  const r = await selfRelay();
  S.autoPair = false;
  if (r && !relayCfg.get().room) relayCfg.set(r);
  if (SELF()) $("#warn").innerHTML = "";
  renderHeader();
  if (!S.dev) go(S.view);
}
function bindRelay() {
  const c = relayCfg.get();
  if ($("#rlauto")) $("#rlauto").onclick = autoPair;
  if ($("#rlsave")) $("#rlsave").onclick = (e) => guard(async () => {
    const url = relayBase($("#rlu").value), key = $("#rlk").value.trim();
    if (!url || !key) throw new Error("ใส่ที่อยู่ relay และรหัส relay ก่อน");
    await relayHealth(url);
    relayCfg.set({ url, room: await relayNewRoom(url, key) });
    go(S.view);
  }, e.target);
  if (!c.url || !c.room) return;
  if ($("#rllink")) $("#rllink").onclick = () => guard(copyLink);
  if ($("#rlreset")) $("#rlreset").onclick = (e) => {
    if (!confirm(tr("สร้าง QR ใหม่? มือถือที่เชื่อมไว้จะต้องสแกนใหม่"))) return;
    guard(async () => {
      if (S.dev?.agent) await S.dev.close();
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
  if (!$("#relaycard")) return;
  const view = S.view;
  const stop = relayWatch(c.url, c.room, (st) => {
    const prev = JSON.stringify(S.relay || {});
    S.relay = { ...(S.relay || {}), ...st };
    if (JSON.stringify(S.relay) === prev || S.view !== view || S.dev) return;
    if (S.relay.online && !relayAutoTried && view !== "wifi") { relayAutoTried = true; guard(connectApp); return; }
    if (!S.relay.online) relayAutoTried = false;
    go(view);
  });
  S.stoppers.push(stop);
}
/** หน้าที่มือถือเห็นหลังสแกน QR เมื่อแอปไม่ได้เปิดขึ้นมาเอง: เปิดแอป / ติดตั้งแอป / ใช้บนเว็บ */
function joinView(el) {
  const j = S.join;
  if (!j) return VIEWS.overview(el);
  if (S.webAgent) return webModeView(el);
  const android = /Android/i.test(navigator.userAgent), noApp = new URLSearchParams(location.search).has("noapp");
  const query = `relay?u=${encodeURIComponent(j.u)}&r=${encodeURIComponent(j.r)}`;
  const back = location.origin + location.pathname + "?noapp=1" + joinHash(j.u, j.r);
  const intent = `intent://${query}#Intent;scheme=droidweb;package=io.github.xarif09.droidweb.helper;S.browser_fallback_url=${encodeURIComponent(back)};end`;
  const openBtn = (main) => `<a class="btn ${main ? "" : "ghost"}" id="jopen" href="${esc(intent)}">เปิดแอป DroidWeb</a>`;
  const instBtn = (main) => `<a class="btn ${main ? "" : "ghost"}" id="jinst" href="${HELPER_APK}">ติดตั้งแอป</a>`;
  el.innerHTML = `${head("เชื่อมมือถือเครื่องนี้กับ PC", android ? (noApp ? "ยังไม่มีแอป DroidWeb Helper ในเครื่องนี้" : "มีแอปอยู่แล้ว กด “เปิดแอป DroidWeb” ได้เลย") : "แอปมีเฉพาะ Android เครื่องนี้ใช้บนเว็บได้")}
    ${android ? `<div class="card"><h3>ใช้ผ่านแอป <span class="tag ok">ครบทุกอย่าง</span></h3>
    <p>ไฟล์ทั้งเครื่อง แอป ดูและแตะหน้าจอจาก PC และเชื่อมต่อให้เองครั้งต่อไป</p>
    <div class="row">${noApp ? instBtn(true) + openBtn(false) : openBtn(true) + instBtn(false)}</div>
    <p class="small muted">ติดตั้งเสร็จ กด “เปิด” แล้วกด “อนุญาต” ในแอป · ครั้งแรก Android จะถามให้อนุญาตเบราว์เซอร์ติดตั้งแอป</p></div>` : ""}
    <div class="card"><h3>ใช้บนเว็บ <span class="tag">ไม่ต้องติดตั้ง</span></h3>
    <p>รับส่งไฟล์และข้อความกับ PC ได้ขณะเปิดหน้านี้ไว้ PC เห็นเฉพาะไฟล์ที่คุณเลือก</p>
    <div class="row"><button id="jweb" class="${android ? "ghost" : ""}">ใช้บนเว็บ</button></div>
    <p class="small muted">กดเฉพาะเมื่อ QR มาจาก PC ของคุณเอง</p></div>`;
  // ฝากลิงก์เชื่อมต่อไว้ในคลิปบอร์ด: แอปที่เพิ่งติดตั้งจะอ่านเองตอนเปิดครั้งแรก ผู้ใช้จึงไม่ต้องกลับมาหน้านี้
  if ($("#jinst")) $("#jinst").addEventListener("click", () => { try { navigator.clipboard?.writeText("droidweb://" + query).catch(() => {}); } catch {} });
  $("#jweb").onclick = () => {
    S.webAgent = new WebAgent(j.u, j.r, {
      onChange: () => { if (S.view === "join") drawWebMode(); },
      onFile: (name, blob) => { toast(`ได้รับ ${name}`, "ok"); download(name, blob); },
    });
    navigator.wakeLock?.request("screen").catch(() => {});
    go("join");
  };
}
/** โหมดเว็บ: โครงหน้าวาดครั้งเดียว ส่วนที่เปลี่ยนวาดใหม่ใน drawWebMode (ข้อความที่กำลังพิมพ์จึงไม่หาย) */
function webModeView(el) {
  const w = S.webAgent;
  el.innerHTML = `${head("ใช้บนเว็บ", "เปิดหน้านี้ค้างไว้ขณะรับส่ง")}
    <p id="wSt"></p>
    <div class="card"><h3>ส่งไฟล์ไป PC</h3><div class="row"><button id="wPickB">เลือกไฟล์หรือรูป</button><input type="file" id="wPick" multiple hidden></div><div id="wOut"></div></div>
    <div class="card"><h3>ส่งข้อความไป PC</h3><div class="htx"><textarea id="wTxt" rows="2" placeholder="พิมพ์หรือวางข้อความ / ลิงก์"></textarea><button id="wTxtGo" class="sm">ส่งไป PC</button></div></div>
    <div class="card"><h3>ได้รับจาก PC</h3><div id="wIn"></div></div>
    <p class="small muted">ดูหน้าจอ ดูไฟล์ทั้งเครื่อง และรายการแอป ต้องใช้แอป DroidWeb Helper</p>
    <div class="row"><button id="wEnd" class="ghost">เลิกใช้บนเว็บ</button></div>`;
  $("#wPickB").onclick = () => $("#wPick").click();
  $("#wPick").onchange = (e) => { w.share([...e.target.files]); e.target.value = ""; };
  $("#wTxtGo").onclick = () => { const t = $("#wTxt").value; if (!t.trim()) return $("#wTxt").focus(); w.sendText(t); $("#wTxt").value = ""; toast("ส่งแล้ว — ดูได้ที่หน้าหลักบน PC", "ok"); };
  $("#wEnd").onclick = () => { w.stop(); S.webAgent = null; go("join"); };
  $("#wOut").onclick = (e) => { const b = e.target.closest("[data-rm]"); if (b) w.unshare(b.dataset.rm); };
  $("#wIn").onclick = (e) => {
    const s = e.target.closest("[data-save]"), c = e.target.closest("[data-copy]");
    if (s) { const f = w.received[+s.dataset.save]; download(f.name, f.blob); }
    if (c) guard(async () => { await navigator.clipboard.writeText(w.texts[+c.dataset.copy]); toast("คัดลอกแล้ว", "ok"); });
  };
  drawWebMode();
}
function drawWebMode() {
  const w = S.webAgent;
  if (!w || !$("#wSt")) return;
  const put = (sel, html) => { const n = $(sel); if (n._html !== html) { n._html = html; n.innerHTML = html; } };
  put("#wSt", w.state === "replaced" ? '<span class="tag warn">แอปหรือแท็บอื่นเชื่อมต่อแทนหน้านี้แล้ว</span>'
    : w.state !== "online" ? '<span class="tag warn">กำลังเชื่อมต่อ…</span>'
    : w.seen ? '<span class="tag ok">เชื่อมกับ PC แล้ว</span>' : '<span class="tag warn">กำลังรอ PC…</span>');
  put("#wOut", [...w.shared].map(([p, f]) => `<div class="hmsg"><span class="nm" data-noi18n>${esc(f.name)}</span><span class="small muted" data-noi18n>${fmtSize(f.size)}</span><button class="ghost sm" data-rm="${esc(p)}">เอาออก</button></div>`).join("")
    || '<p class="small muted">ไฟล์ที่เลือกจะขึ้นในหน้าหลักและหน้าไฟล์บน PC ให้กดดาวน์โหลด</p>');
  put("#wIn", (w.receiving ? `<div class="hmsg"><span class="nm" data-noi18n>${esc(w.receiving.name)}</span><span class="small muted" data-noi18n>${fmtSize(w.receiving.size)}…</span></div>` : "")
    + w.texts.map((t, i) => `<div class="hmsg"><span class="nm" data-noi18n>${esc(t)}</span><button class="ghost sm" data-copy="${i}">คัดลอก</button></div>`).join("")
    + w.received.map((f, i) => `<div class="hmsg"><span class="nm" data-noi18n>${esc(f.name)}</span><span class="small muted" data-noi18n>${fmtSize(f.blob.size)}</span><button class="ghost sm" data-save="${i}">บันทึกไฟล์</button></div>`).join("")
    || '<p class="small muted">ยังไม่มี — ส่งไฟล์หรือข้อความจากหน้าหลักบน PC</p>');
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
  el.innerHTML = relayCard() + pairTools() + (IN_APP ? "" : `<p class="muted small" style="text-align:center">นักพัฒนา: เชื่อมต่อด้วยสาย USB หรือ ADB ได้ที่ <a href="#" data-go="wifi">ขั้นสูง (ADB)</a></p>`);
  bindRelay();
  return true;
}
/** หน้าที่ต้องใช้สิทธิ์ ADB: ในโหมดง่าย (เชื่อมด้วยแอป) บอกผู้ใช้ตรง ๆ ว่าต้องใช้โหมดขั้นสูง */
function needAdb(el, what) {
  if (needDev(el)) return true;
  if (!S.dev.agent) return false;
  el.innerHTML = `<div class="empty"><div class="empty-ic">${icon("touch")}</div><h3>หน้านี้ต้องใช้โหมดขั้นสูง (ADB)</h3>
    <p>ตอนนี้เชื่อมต่อด้วยแอป ซึ่ง Android ไม่อนุญาตให้แอปทั่วไปทำสิ่งนี้ เชื่อมต่อด้วยสาย USB หรือ ADB ได้ที่ <a href="#" data-go="wifi">ขั้นสูง (ADB)</a></p></div>`;
  return true;
}

// ---------------- navigation ----------------
const NAV = [
  ["ใช้งาน", [["overview", "หน้าหลัก", "home"], ["files", "ไฟล์", "folder"], ["apps", "แอป", "apps"], ["screen", "หน้าจอ", "screen"]]],
  ["เชื่อมต่อ", [["pair", "จับคู่มือถือ", "qr"], ["wifi", "ขั้นสูง", "cable"]]],
  ["", [["settings", "ตั้งค่า", "settings"]]],
];

function renderNav() {
  $("#nav").innerHTML = NAV.map(([g, items]) => `<div class="nav-group">${g}</div>` +
    items.map(([id, label, ic]) => `<a href="#${id}" class="${S.view === id ? "active" : ""}">${icon(ic)}<span>${label}</span></a>`).join("")).join("");
  // แถบนำทางด้านล่าง (จอมือถือ): หน้าที่ใช้บ่อย + ปุ่มเปิดเมนูทั้งหมด
  const inBar = BOTTOM.some(([id]) => id === S.view);
  $("#bottomnav").innerHTML = BOTTOM.map(([id, label, ic]) => `<a href="#${id}" class="${S.view === id ? "active" : ""}"><span class="pill">${icon(ic)}</span><span>${label}</span></a>`).join("")
    + (IN_APP ? "" : `<a href="#" data-menu class="${inBar ? "" : "active"}"><span class="pill">${icon("menu")}</span><span>เพิ่มเติม</span></a>`);
}
// จอมือถือ: หน้าใช้งานอยู่แถบล่าง ส่วนเชื่อมต่อและตั้งค่าอยู่ใน "เพิ่มเติม" (ในแอป: แอปมีปุ่มของตัวเองบนแถบบน)
const BOTTOM = [["overview", "หน้าหลัก", "home"], ["files", "ไฟล์", "folder"], ["apps", "แอป", "apps"]].concat(IN_APP ? [] : [["screen", "หน้าจอ", "screen"]]);
const setDrawer = (open) => { $("#sidebar").classList.toggle("open", open); $("#scrim").classList.toggle("open", open); };
function go(view) {
  S.stoppers.forEach((f) => f()); S.stoppers = [];
  if (IN_APP && !APP_VIEWS.includes(view)) view = "overview";
  const same = S.view === view && !!$("#view").firstChild;
  const moved = S.view !== view;
  S.view = view;
  if (moved) renderHeader();
  if (view !== "join" && location.hash !== "#" + view) history.replaceState(null, "", "#" + view);
  renderNav();
  const el = $("#view");
  // วาดหน้าเดิมซ้ำ (เช่น สถานะเปลี่ยนระหว่างสแกน): เก็บสิ่งที่ผู้ใช้พิมพ์ค้างไว้ ตำแหน่งเลื่อน และช่องที่กำลังพิมพ์
  const keep = same ? { y: window.scrollY, focus: document.activeElement?.id, vals: [...el.querySelectorAll("input[id], textarea[id]")].map((i) => [i.id, i.type === "checkbox" ? i.checked : i.value, i.type]), open: [...el.querySelectorAll("details[id]")].map((d) => [d.id, d.open]) } : null;
  el.innerHTML = "";
  (VIEWS[view] || VIEWS.overview)(el);
  setDrawer(false);
  if (keep) {
    for (const [id, v, type] of keep.vals) { const i = document.getElementById(id); if (i && type !== "checkbox" && v && !i.value) i.value = v; }
    for (const [id, open] of keep.open) { const d = document.getElementById(id); if (d) d.open = open; }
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

/** เหตุผลที่ต่อตรงใน Wi-Fi ได้/ไม่ได้ (AgentDevice.lanWhy) */
const LAN_WHY = {
  on: "อยู่เครือข่ายเดียวกัน — PC กับมือถือคุยกันตรงใน Wi-Fi",
  search: "กำลังตรวจว่าอยู่เครือข่ายเดียวกันหรือไม่ ระหว่างนี้ใช้อินเทอร์เน็ต",
  old: "แอปบนมือถือยังต่อตรงไม่ได้ — อัปเดต DroidWeb Helper ก่อน",
  unsupported: "เบราว์เซอร์นี้ต่อตรงใน Wi-Fi ไม่ได้ จึงใช้อินเทอร์เน็ต — ใช้ Chrome หรือ Edge จะเร็วกว่า",
  blocked: "เบราว์เซอร์ไม่อนุญาตให้ต่อตรงใน Wi-Fi — กดไอคอนหน้าที่อยู่เว็บ แล้วอนุญาต “เครือข่ายภายใน”",
  phone: "มือถือไม่ได้ต่อ Wi-Fi อยู่ จึงใช้อินเทอร์เน็ต — ต่อ Wi-Fi เดียวกับ PC แล้วจะสลับให้เอง",
  apart: "PC กับมือถือยังหากันไม่เจอใน Wi-Fi จึงใช้อินเทอร์เน็ต — อาจอยู่คนละวง หรือเราเตอร์แยกเครื่องไว้ (Guest/AP Isolation) กำลังตรวจซ้ำให้เรื่อย ๆ",
};

function renderHeader() {
  const st = $("#conn");
  st.innerHTML = S.dev
    ? `<span class="dot on"></span><span>${esc(S.devName || S.dev.serial)} <span class="tag ${S.via === "usb" ? "" : "ok"}"${S.via === "app" ? ` id="btn-lan" role="button" tabindex="0" title="กดเพื่อดูเหตุผลและตรวจเครือข่ายใหม่"` : ""}>${S.via === "wifi" ? "Wi-Fi " + esc(S.dev.serial) : S.via === "net" ? "อินเทอร์เน็ต" : S.via === "app" ? (S.dev.lan ? "ตรงใน Wi-Fi" : "ผ่านแอป") : "USB"}</span></span><button id="btn-disc" class="ghost">${icon("linkOff")}<span>ตัดการเชื่อมต่อ</span></button>`
    : `<span class="dot"></span><span class="muted">ยังไม่ได้เชื่อมต่อ</span>${S.view === "pair" ? "" : `<button id="btn-pair">${icon("qr")}<span>จับคู่มือถือ</span></button>`}`;
  $("#btn-pair")?.addEventListener("click", () => go(LAN_PAGE ? "wifi" : "pair"));
  $("#btn-lan")?.addEventListener("click", () => { toast(LAN_WHY[S.dev.lanWhy] || LAN_WHY.on); if (!S.dev.lan) S.dev.checkLan(); });
  $("#btn-disc")?.addEventListener("click", async () => { await S.dev?.close(); });
}

/** ต่อมือถือด้วยสาย USB (WebUSB) */
const usbConnect = (btn) => guard(async () => { const adb = await connectUsb(); if (adb) await onConnected(adb, "usb"); }, btn);

const onConnected = (adb, via) => onDevice(new Device(adb), via);
async function onDevice(dev, via) {
  const adb = dev.adb;
  S.dev = dev;
  S.via = via;
  if (dev.agent) {
    S.devName = dev.name;
    let was = null;
    dev.onLan = () => {
      if (S.dev !== dev) return;
      renderHeader();
      const now = dev.lan ? "on" : dev.lanWhy;
      if (!IN_APP && now !== was && (now === "on" || now === "blocked")) toast(LAN_WHY[now], now === "on" ? "ok" : undefined);
      if (now !== "search") was = now;
    };
    dev.startLan(dev.sysinfo, IN_APP);
  }
  else try { S.devName = `${await S.dev.getProp("ro.product.manufacturer")} ${await S.dev.getProp("ro.product.model")}`; } catch { S.devName = adb.serial; }
  if (via === "wifi") { const [h, p] = adb.serial.split(":"); known.save(h, +p, S.devName); }
  toast("เชื่อมต่อแล้ว: " + S.devName + (via === "wifi" ? " (Wi-Fi)" : ""), "ok");
  if (via === "app" && ["wifi", "join", "pair"].includes(S.view)) S.view = "overview";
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

// ---------- จับคู่มือถือ ----------
const VIA = () => (S.via === "wifi" ? "ADB ผ่าน Wi-Fi" : S.via === "net" ? "ADB ผ่านอินเทอร์เน็ต" : S.via === "app" ? "ผ่านแอป" : "USB");
VIEWS.pair = (el) => {
  el.innerHTML = head("จับคู่มือถือ", "สแกน QR ครั้งเดียว จากนั้นจัดการมือถือได้จากทุกที่ที่มีอินเทอร์เน็ต")
    + (LAN_PAGE ? `<div class="card"><p>หน้านี้เปิดผ่าน PC ในวง LAN จึงใช้ได้เฉพาะ <a href="#" data-go="wifi">ขั้นสูง (ADB)</a></p></div>`
      : S.dev ? `<div class="card"><h3>เชื่อมต่ออยู่</h3><p><b data-noi18n>${esc(S.devName || "")}</b> <span class="tag ok">${VIA()}</span></p>
        <div class="row"><button id="pdisc" class="ghost">${icon("linkOff")}<span>ตัดการเชื่อมต่อ</span></button></div></div>` : relayCard())
    + pairTools();
  if ($("#pdisc")) $("#pdisc").onclick = () => S.dev?.close();
  bindRelay();
};

// ---------- ตั้งค่า ----------
VIEWS.settings = (el) => {
  const app = S.dev?.agent ? S.dev.sysinfo?.app : null;
  el.innerHTML = head("ตั้งค่า", "ภาษาของหน้าเว็บ และรุ่นของ DroidWeb") + `
  <div class="card"><h3>ภาษา</h3><div id="lang" class="lang" data-noi18n>
    <button class="${getLang() === "th" ? "on" : ""}" data-l="th">ไทย</button><button class="${getLang() === "en" ? "on" : ""}" data-l="en">English</button></div></div>
  <div class="card"><h3>เกี่ยวกับ</h3>
    <div class="opt"><div><b>หน้าเว็บ DroidWeb</b></div><span data-noi18n>v${esc(__WEB_VERSION__)}</span></div>
    <div class="opt"><div><b>แอปบนมือถือ</b><div class="small muted">อัปเดตในแอป: ตั้งค่า → เกี่ยวกับแอป → ตรวจหาอัปเดต</div></div><span>${app ? `<span data-noi18n>v${esc(app)}</span>` : '<span class="muted">ยังไม่ได้เชื่อมต่อ</span>'}</span></div>
    <div class="row" style="margin-top:14px"><a class="btn ghost" href="${HELPER_APK}">ดาวน์โหลดแอปมือถือ (.apk)</a><a class="btn ghost" href="https://github.com/xarif09/DroidWeb" target="_blank" rel="noopener">ซอร์สโค้ด</a></div></div>`;
  $("#lang").querySelectorAll("button").forEach((b) => (b.onclick = () => b.dataset.l !== getLang() && setLang(b.dataset.l)));
  appUpdateNote(S.dev).then((t) => { if (t && S.view === "settings" && el.isConnected) el.querySelector(".card:last-child .row").insertAdjacentHTML("beforebegin", `<p class="small" style="margin-top:8px">${t}</p>`); });
};

// ---------- ขั้นสูง (ADB): USB / เครือข่ายเดียวกัน ----------
const usbCard = () => (LAN_PAGE ? "" : `<div class="card"><h3>สาย USB</h3>${webUsbSupported()
  ? `<p>เปิด USB debugging บนมือถือ เสียบสาย แล้วกดปุ่มนี้</p><div class="row"><button id="usbgo" ${S.dev ? "disabled" : ""}>${icon("usb")}<span>เชื่อมต่อ USB</span></button></div>`
  : `<p class="muted">เบราว์เซอร์นี้ไม่รองรับ WebUSB — ใช้ Chrome หรือ Edge</p>`}</div>`);
/** มือถือที่จับคู่ด้วยแอปไว้แล้ว และเปิด ADB ผ่าน Wi-Fi ในแอป: ต่อ ADB ผ่าน relay ได้จากทุกที่ */
function relayAdbCard() {
  const c = relayCfg.get();
  if (LAN_PAGE || S.dev || !c.url || !c.room) return "";
  const on = !!S.relay?.online;
  return `<div class="card" id="relaycard"><h3>ADB ผ่านอินเทอร์เน็ต</h3>
    <p>ใช้กับมือถือที่จับคู่ไว้ ${on ? `<b data-noi18n>${esc(S.relay.name || "")}</b> <span class="tag ok">ออนไลน์</span>` : '<span class="tag">มือถือออฟไลน์</span>'} — ต้องเปิด “ADB ผ่าน Wi-Fi” ในแอปก่อน (ตั้งค่า → ขั้นสูง)</p>
    <div class="row"><button id="rlgo" class="ghost" ${on ? "" : "disabled"}>เชื่อมต่อ ADB</button></div></div>`;
}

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
      toast(`พบ ${S.lan.length} เครื่องในเครือข่ายเดียวกัน — เปิดหน้า “ขั้นสูง (ADB)” เพื่อเชื่อมต่อ`, "ok");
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
    el.innerHTML = `${head("ขั้นสูง (ADB)", "สำหรับนักพัฒนา: เชื่อมต่อด้วยสาย USB หรือ ADB ผ่าน Wi-Fi ทำได้มากกว่าการจับคู่ด้วยแอป แต่ตั้งค่ายากกว่า")}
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
  el.innerHTML = `${head("ขั้นสูง (ADB)", "สำหรับนักพัฒนา: เชื่อมต่อด้วยสาย USB หรือ ADB ผ่าน Wi-Fi ทำได้มากกว่าการจับคู่ด้วยแอป แต่ตั้งค่ายากกว่า")}${usbCard()}${relayAdbCard()}${qrCard()}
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
  ${h ? `<details class="card" id="d-wd"><summary><b>จับคู่แบบไร้สาย — ไม่ต้องใช้สาย (Android 11 ขึ้นไป)</b></summary>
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
    <details id="wlogd" hidden><summary>รายละเอียด</summary><pre class="code" id="wlog"></pre></details></details>` : ""}
  <details class="card" id="d-tcp" ${S.dev && S.via === "usb" ? "open" : ""}><summary><b>เปิดโหมด Wi-Fi ให้มือถือ (ทำครั้งแรกผ่านสาย USB)</b></summary>
    <ol class="steps"><li>เชื่อมต่อมือถือด้วย <b>USB</b> ก่อน และให้มือถือต่อ Wi-Fi วงเดียวกับ PC</li>
    <li>กดปุ่มด้านล่าง → มือถือจะเปิดรับ ADB ที่พอร์ต 5555</li><li>ถอดสาย แล้วกด “เชื่อมต่อ” ในรายการด้านบน</li></ol>
    <div class="row"><button id="tcpip" ${S.dev && S.via === "usb" ? "" : "disabled"}>เปิดโหมด Wi-Fi (adb tcpip 5555)</button>
    <button id="tcpoff" class="ghost" ${S.dev ? "" : "disabled"}>ปิดโหมด Wi-Fi ของเครื่องนี้</button></div>
    <p class="muted small">โหมดนี้จะปิดเองเมื่อรีบูตมือถือ ต้องเสียบสายเปิดใหม่ · อุปกรณ์อื่นในวง Wi-Fi เดียวกันจะขอเชื่อมต่อได้ (มือถือจะถามอนุญาตกับคอมพิวเตอร์ที่ไม่เคยต่อ) จึงควรเปิดเฉพาะในเครือข่ายที่ไว้ใจ และปิดเมื่อเลิกใช้</p></details>`;
  if ($("#usbgo")) $("#usbgo").onclick = (e) => usbConnect(e.currentTarget);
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

// ---------- รุ่นล่าสุดของแอปมือถือ ----------
/** เลข build ล่าสุดของแอป (จากชื่อ release "DroidWeb Helper 0.1.N") — คืน 0 เมื่อถามไม่ได้ */
let latestAppP = null;
function latestApp() {
  return (latestAppP ??= (async () => {
    try {
      const c = sessionStorage.getItem("droidweb.latestapp");
      if (c) return +c;
      const r = await fetch("https://api.github.com/repos/xarif09/DroidWeb/releases/tags/helper-latest", { headers: { Accept: "application/vnd.github+json" } });
      const n = +(/0\.1\.(\d+)/.exec((await r.json()).name || "") || [])[1] || 0;
      if (n) sessionStorage.setItem("droidweb.latestapp", String(n));
      return n;
    } catch { return 0; }
  })());
}
/** ข้อความ "มีรุ่นใหม่" ถ้าแอปที่เชื่อมอยู่เก่ากว่ารุ่นล่าสุด ไม่งั้นคืน "" */
async function appUpdateNote(d) {
  const mine = +(/^0\.1\.(\d+)$/.exec(d?.sysinfo?.app || "") || [])[1] || 0;
  const latest = mine ? await latestApp() : 0;
  return latest > mine ? `<span class="tag warn">แอปมือถือมีรุ่นใหม่</span> <span data-noi18n>v0.1.${latest}</span> — <span>อัปเดตในแอป: ตั้งค่า → เกี่ยวกับแอป → ตรวจหาอัปเดต</span>` : "";
}

// ---------- หน้าหลัก: แกดเจ็ต ----------
const HOME_TILES = [
  ["files", "/sdcard", "ไฟล์", "folder", "#f0b429"], ["files", "/sdcard/DCIM/Camera", "รูปถ่าย", "image", "#1e8e3e"],
  ["files", "/sdcard/Movies", "วิดีโอ", "movie", "#d93025"], ["files", "/sdcard/Music", "เพลง", "music", "#a142f4"],
  ["files", "/sdcard/Download", "ดาวน์โหลด", "download", "#1a73e8"], ["files", "/sdcard/Documents", "เอกสาร", "doc", "#5f6368"],
  ["apps", "", "แอป", "apps", "#34a853"], ["screen", "", "หน้าจอ", "screen", "#e8710a"],
];
const homeThumbs = new Map(); // path|mtime -> data URL (อยู่ตลอดอายุหน้าเว็บ)
const meter = (label, value, pct, warn) => `<div class="hm"><div class="hm-t"><span>${label}</span><b>${value}</b></div><div class="hm-bar"><i class="${warn ? "warn" : ""}" style="width:${Math.max(2, Math.min(100, pct))}%"></i></div></div>`;
/** รายการไฟล์ล่าสุดของโฟลเดอร์ (ใหม่สุดก่อน) — โฟลเดอร์ที่ไม่มีหรืออ่านไม่ได้คืน [] */
async function recentIn(d, dir, test, n) {
  try {
    return (await d.readdir(dir)).filter((e) => Number(e.type) !== 4 && !e.name.startsWith(".") && test.test(e.name))
      .map((e) => ({ name: e.name, path: dir + "/" + e.name, size: Number(e.size), mtime: Number(e.mtime) }))
      .sort((a, b) => b.mtime - a.mtime).slice(0, n);
  } catch { return []; }
}
/** ข้อมูลเครื่องในรูปแบบเดียวกันทั้งโหมดแอปและ ADB */
async function homeInfo(d) {
  if (d.agent) {
    const i = (d.sysinfo = await d.info());
    return { name: `${i.manufacturer} ${i.model}`, facts: [`Android ${i.release}`, i.abi, i.screen, i.network].filter(Boolean), battery: i.battery, charging: i.charging, temp: i.temp, free: i.storageFree, total: i.storageTotal, files: i.storageAccess };
  }
  const [man, model, rel, abi, bat, df, size, ip] = await Promise.all([d.getProp("ro.product.manufacturer"), d.getProp("ro.product.model"), d.getProp("ro.build.version.release"), d.getProp("ro.product.cpu.abi"),
    d.sh("dumpsys battery"), d.sh("df -k /sdcard"), d.sh("wm size"), d.sh("ip -f inet addr show wlan0")]);
  const n = (df.trim().split("\n").pop().match(/\s(\d+)\s+(\d+)\s+(\d+)\s/) || []).map(Number);
  return { name: `${man} ${model}`, facts: [`Android ${rel}`, abi, (size.match(/(\d+x\d+)/g) || []).pop(), (ip.match(/inet ([\d.]+)/) || [])[1]].filter(Boolean),
    battery: +((bat.match(/level: (\d+)/) || [])[1] ?? -1), charging: /(AC|USB|Wireless) powered: true/.test(bat), temp: +((bat.match(/temperature: (\d+)/) || [])[1] || 0),
    free: (n[3] || 0) * 1024, total: (n[1] || 0) * 1024, files: true };
}

VIEWS.overview = async (el) => {
  if (needDev(el)) return;
  const d = S.dev;
  const tiles = HOME_TILES.filter(([v]) => !(IN_APP && v === "screen"));
  el.innerHTML = `<div class="home"><div class="hcol hcol-r">
    <section class="hw hw-tiles">${tiles.map(([v, p, label, ic, color]) => `<a href="#" class="ht" data-v="${v}" data-p="${p}"><span class="ht-ic" style="--c:${color}">${icon(ic)}</span><span>${label}</span></a>`).join("")}</section>
    <section class="hw hw-photos"><h3>รูปและวิดีโอล่าสุด <a href="#" class="hmore" data-v="files" data-p="/sdcard/DCIM/Camera">ดูทั้งหมด</a></h3><div class="hph" id="hPh"><span class="muted small">กำลังอ่าน…</span></div></section>
    </div><div class="hcol hcol-l">
    <section class="hw hw-dev" id="hDev"><div class="muted">กำลังอ่าน…</div></section>
    ${IN_APP ? "" : `<section class="hw hw-send" id="hSend"><h3>ส่งไฟล์เข้ามือถือ</h3>
      <label class="hdrop" id="hDrop">${icon("upload")}<span>ลากไฟล์มาวาง หรือคลิกเพื่อเลือก</span><span class="small muted" id="hSendSt">เก็บที่โฟลเดอร์ Download</span><input type="file" id="hPick" multiple hidden></label></section>`}
    ${d.agent && d.sysinfo?.clip ? `<section class="hw hw-text"><h3>ข้อความ ↔ มือถือ</h3>
      <div class="htx"><textarea id="hTxt" rows="2" placeholder="พิมพ์หรือวางข้อความ / ลิงก์ ที่จะส่งไปมือถือ"></textarea><button id="hTxtGo" class="sm">ส่งไปคลิปบอร์ดมือถือ</button></div>
      <div id="hInbox"></div></section>` : ""}
    <section class="hw hw-dl"><h3>ดาวน์โหลดล่าสุด <a href="#" class="hmore" data-v="files" data-p="/sdcard/Download">ดูทั้งหมด</a></h3><div id="hDl"><span class="muted small">กำลังอ่าน…</span></div></section>
  </div></div>`;
  const open = (v, p, f) => { if (p) sessionStorage.setItem("droidweb.cwd", p); if (f) sessionStorage.setItem("droidweb.openfile", f); go(v); };
  el.querySelector(".home").onclick = (e) => { const a = e.target.closest("[data-v]"); if (a) { e.preventDefault(); open(a.dataset.v, a.dataset.p, a.dataset.f); } };
  const alive = () => S.dev === d && S.view === "overview" && el.isConnected;

  // --- เครื่อง ---
  guard(async () => {
    const i = await homeInfo(d);
    if (!alive()) return;
    const used = i.total - i.free;
    $("#hDev").innerHTML = `<div class="hdev-top">${icon("mobile")}<div><h2 data-noi18n>${esc(i.name)}</h2><div class="small muted" data-noi18n>${i.facts.map(esc).join(" · ")}</div></div></div>
      ${i.battery >= 0 ? meter(`แบตเตอรี่${i.charging ? " ⚡" : ""}`, `${i.battery}%${i.temp ? ` · ${(i.temp / 10).toFixed(1)}°C` : ""}`, i.battery, i.battery <= 20) : ""}
      ${d.sysinfo?.web ? '<p class="small muted">เชื่อมผ่านเบราว์เซอร์ของมือถือ: เห็นเฉพาะไฟล์ที่เลือกจากมือถือ ติดตั้งแอปเพื่อใช้ครบทุกอย่าง</p>' : ""}
      ${i.total ? meter("พื้นที่เก็บข้อมูล", `ว่าง ${fmtSize(i.free)} จาก ${fmtSize(i.total)}`, used * 100 / i.total, used / i.total > 0.9) : ""}
      ${i.files ? "" : `<p class="small"><span class="tag warn">ยังดูไฟล์ไม่ได้</span> ในแอปบนมือถือ: ตั้งค่า → สิทธิ์ของแอป → ไฟล์ → อนุญาต</p>`}
      ${d.agent ? "" : `<div class="row hdev-act"><button id="b-ss" class="ghost sm">บันทึกภาพหน้าจอ</button><button id="b-reboot" class="ghost sm">รีบูต</button><button id="b-root" class="ghost sm" title="ใช้ได้กับ emulator image แบบ Google APIs">adb root</button></div>`}`;
    appUpdateNote(d).then((t) => { if (t && alive()) $("#hDev").insertAdjacentHTML("beforeend", `<p class="small">${t}</p>`); });
    if (d.agent) return;
    $("#b-root").onclick = (e) => guard(async () => toast((await d.adb.createSocketAndWait("root:")).trim() || "ส่งคำสั่ง root แล้ว รอเครื่องเชื่อมต่อใหม่"), e.target);
    $("#b-reboot").onclick = (e) => confirm("รีบูตเครื่อง?") && guard(() => d.adb.power.reboot(), e.target);
    $("#b-ss").onclick = (e) => guard(async () => download(`screen-${Date.now()}.png`, new Blob([await d.exec("screencap -p")], { type: "image/png" })), e.target);
  });

  // --- รูปและวิดีโอล่าสุด ---
  let phKey = "", dlKey = "";
  const loadPh = async () => {
    const list = await recentIn(d, "/sdcard/DCIM/Camera", /\.(jpe?g|png|webp|heic|heif|gif|mp4|mov|mkv|3gp)$/i, 12);
    if (!alive()) return;
    const k = list.map((f) => f.path + f.mtime).join();
    if (k && k === phKey) return;
    phKey = k;
    $("#hPh").innerHTML = list.map((f) => `<a href="#" class="hp" data-v="files" data-p="/sdcard/DCIM/Camera" data-f="${esc(f.name)}" title="${esc(f.name)}" data-k="${esc(f.path)}|${f.mtime}">${icon(/\.(mp4|mov|mkv|3gp)$/i.test(f.name) ? "movie" : "image")}</a>`).join("") || `<span class="muted small">ยังไม่มีรูปในโฟลเดอร์กล้อง</span>`;
    if (!d.agent) return;
    for (const a of [...$("#hPh").querySelectorAll(".hp")]) {
      if (!alive()) return;
      const key = a.dataset.k;
      let u = homeThumbs.get(key);
      if (!u) try { u = "data:image/webp;base64," + (await d.call("thumb", { path: key.slice(0, key.lastIndexOf("|")), px: 256 })).data; homeThumbs.set(key, u); } catch { continue; }
      a.innerHTML = `<img src="${u}" alt="" draggable="false">`;
    }
  };
  guard(loadPh);

  // --- ดาวน์โหลดล่าสุด: คลิกเพื่อดึงมาเก็บที่ PC ---
  const loadDl = async () => {
    const list = await recentIn(d, "/sdcard/Download", /./, 6);
    if (!alive()) return;
    const k = list.map((f) => f.path + f.mtime).join();
    if (k && k === dlKey) return;
    dlKey = k;
    $("#hDl").innerHTML = list.map((f, i) => `<a href="#" class="hf" data-i="${i}" title="ดาวน์โหลดมาที่เครื่องนี้">${icon("file")}<span class="nm" data-noi18n>${esc(f.name)}</span><span class="small muted">${fmtSize(f.size)}</span>${icon("download")}</a>`).join("") || `<span class="muted small">โฟลเดอร์ Download ว่าง</span>`;
    $("#hDl").onclick = (e) => {
      const a = e.target.closest(".hf"); if (!a) return;
      e.preventDefault(); e.stopPropagation();
      const f = list[+a.dataset.i];
      guard(async () => { toast(`กำลังดาวน์โหลด ${f.name}`); download(f.name, await d.pull(f.path)); });
    };
  };
  loadDl();
  // มือถือที่ใช้ผ่านเว็บ: ไฟล์โผล่มาเมื่อผู้ใช้เลือกทีหลัง จึงต้องคอยดู
  if (d.sysinfo?.web) {
    const t = setInterval(() => { loadPh().catch(() => {}); loadDl().catch(() => {}); }, 5000);
    S.stoppers.push(() => clearInterval(t));
  }

  // --- ข้อความ: PC -> คลิปบอร์ดมือถือ, และข้อความที่กด "แชร์" มาจากมือถือ ---
  if ($("#hTxtGo")) {
    $("#hTxtGo").onclick = (e) => guard(async () => {
      const t = $("#hTxt").value;
      if (!t.trim()) return $("#hTxt").focus();
      await d.call("clipset", { text: t });
      $("#hTxt").value = ""; toast(d.sysinfo.web ? "ส่งแล้ว — ดูที่หน้าเว็บบนมือถือ" : "ส่งแล้ว — วางบนมือถือได้เลย", "ok");
    }, e.target);
    let seen = "";
    const inbox = async () => {
      let items;
      try { items = (await d.call("inbox")).items || []; } catch { return; }
      const key = JSON.stringify(items);
      if (!alive() || key === seen) return;
      seen = key;
      $("#hInbox").innerHTML = items.length ? items.slice(0, 5).map((m, i) => `<div class="hmsg"><span class="nm" data-noi18n>${esc(m.text)}</span><button class="ghost sm" data-c="${i}">คัดลอก</button></div>`).join("") + `<a href="#" class="small" id="hInboxClr">ล้างรายการ</a>`
        : `<div class="small muted">รับจากมือถือ: เลือกข้อความหรือลิงก์ กด “แชร์” แล้วเลือก “ส่งไป PC (DroidWeb)”</div>`;
      $("#hInbox").onclick = (e) => {
        if (e.target.id === "hInboxClr") { e.preventDefault(); e.stopPropagation(); return guard(async () => { await d.call("inboxclear"); inbox(); }); }
        const b = e.target.closest("[data-c]"); if (!b) return;
        guard(async () => { await navigator.clipboard.writeText(items[+b.dataset.c].text); toast("คัดลอกแล้ว", "ok"); });
      };
    };
    inbox();
    const t = setInterval(inbox, 5000);
    S.stoppers.push(() => clearInterval(t));
  }

  // --- ส่งไฟล์เข้ามือถือ ---
  const drop = $("#hDrop");
  if (drop) {
    let busy = false;
    const send = (files) => !busy && files.length && guard(async () => {
      busy = true;
      try {
        for (const [i, f] of files.entries()) await d.push("/sdcard/Download/" + f.name, f, (s, t) => { if ($("#hSendSt")) $("#hSendSt").textContent = tr(`กำลังส่ง ${f.name} (${i + 1}/${files.length})`) + ` ${t ? Math.round(s * 100 / t) : 100}%`; });
        toast(`ส่ง ${files.length} ไฟล์เข้าโฟลเดอร์ Download แล้ว`, "ok");
      } finally { busy = false; if ($("#hSendSt")) $("#hSendSt").textContent = tr("เก็บที่โฟลเดอร์ Download"); if (alive()) loadDl(); }
    });
    $("#hPick").onchange = (e) => { send([...e.target.files]); e.target.value = ""; };
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
    drop.ondragleave = () => drop.classList.remove("over");
    drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); send([...e.dataTransfer.files]); };
  }
};

// ---------- หน้าจอ ----------
// ---------- หน้าจอผ่านแอป (ไม่ใช้ ADB) ----------
const TOUCH_TIP = `ดูหน้าจอได้แล้ว แต่ยังแตะจาก PC ไม่ได้ — ในแอปบนมือถือ: ตั้งค่า → สิทธิ์ของแอป → แตะหน้าจอ → อนุญาต (ทำครั้งเดียว)`;
function screenApp(el) {
  const d = S.dev;
  el.innerHTML = `<div class="scr-wrap">
  <div class="scr-bar">
    <h2>หน้าจอมือถือ</h2>
    <button id="sStart">${icon("screen")}<span>ดูหน้าจอ</span></button>
    <button class="ghost" id="sStop" hidden>${icon("close")}<span>หยุดดูหน้าจอ</span></button>
  </div>
  <p class="lead flat">ดูหน้าจอมือถือสด และแตะควบคุมจากที่นี่</p>
  <div id="sMsg" class="muted"></div>
  <div class="scr-stage" id="stage" hidden>
    <canvas id="scr"></canvas>
    <div class="small muted" id="sRate" data-noi18n></div>
    <div class="scr-keys">
      <button class="icon-btn" data-k="back" title="ย้อนกลับ">${icon("back")}</button>
      <button class="icon-btn" data-k="home" title="หน้าหลัก">${icon("home")}</button>
      <button class="icon-btn" data-k="recents" title="แอปล่าสุด">${icon("recents")}</button>
      <button class="icon-btn" data-k="notifications" title="แถบแจ้งเตือน">${icon("bell")}</button>
    </div>
  </div>
  <p class="muted small" id="sHelp" hidden>คลิก = แตะ · คลิกค้าง = แตะค้าง · ลากเมาส์ = ปัด · หมุนลูกกลิ้งเมาส์ = เลื่อนขึ้นลง</p></div>`;
  let sess = null, pic = null, info = null, meter = 0, lag = null;
  const msg = (t, kind = "") => { $("#sMsg").className = kind === "err" ? "err" : "muted"; $("#sMsg").innerHTML = t; };
  const stop = () => {
    sess?.stop(); sess = null;
    pic?.close(); pic = null; clearInterval(meter);
    if (!$("#sStart")) return;
    $("#sStart").hidden = false; $("#sStop").hidden = true; $("#stage").hidden = true; $("#sHelp").hidden = true;
  };
  S.stoppers.push(stop);
  $("#sStart").onclick = () => guard(async () => {
    msg(`${icon("mobile")} <b>ดูที่มือถือ:</b> กด “เริ่มเลย” ที่หน้าต่างแชร์หน้าจอ (ถ้าไม่เห็นหน้าต่าง ให้แตะแจ้งเตือน “PC ขอดูหน้าจอมือถือ”)`);
    try {
      const h264 = await canH264();
      const touchTip = () => msg(info.touch ? "" : TOUCH_TIP);
      sess = await d.screen({
        start: (i) => {   // เรียกซ้ำได้เมื่อสลับจาก Wi-Fi ไป relay ระหว่างดู
          info = i;
          pic?.close(); clearInterval(meter);
          const old = $("#scr"); if (!old) return;
          pic = new ScreenView(old, () => d.input({ t: "keyframe" }).catch(() => {}), () => sess?.plain());
          let n = 0;
          lag = null;
          const p = pic;
          meter = setInterval(() => { const r = $("#sRate"); if (!r) return clearInterval(meter); r.textContent = `${p.frames - n} fps · ${tr(i.lan ? "ตรงใน Wi-Fi" : "ผ่าน relay")} · ${i.codec === "h264" ? "H.264" : "JPEG"}${lag === null ? "" : ` · ${tr("ล่าช้า")} ${(lag / 1000).toFixed(1)} s`}`; n = p.frames; }, 1000);
          touchTip();
        },
        lag: (ms) => (lag = ms),
        video: (m) => pic?.video(m), jpeg: (m) => pic?.jpeg(m),
        error: (t) => msg(esc(t), "err"),
        wait: () => { if ($("#sMsg")) msg("กำลังต่อภาพใหม่…"); },
        end: (why) => {
          if (!$("#sMsg") || !sess) return;
          msg(why === "taken" ? "มีอีกหน้าต่างหนึ่งเปิดดูหน้าจอนี้แทนแล้ว" : why === "lost" ? "ต่อภาพหน้าจอใหม่ไม่สำเร็จ — ตรวจว่ามือถือยังต่อเน็ตอยู่ แล้วกดดูหน้าจออีกครั้ง" : "หยุดแชร์หน้าจอแล้ว");
          stop();
        },
      }, h264 ? "h264" : undefined);
    } catch (e) { msg(esc(e.message), "err"); return; }
    if (S.view !== "screen" || S.dev !== d) return stop();   // เปลี่ยนหน้าไประหว่างรออนุญาต
    $("#sStart").hidden = true; $("#sStop").hidden = false; $("#stage").hidden = false; $("#sHelp").hidden = false;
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
  el.innerHTML = `${head("หน้าจอ", "ดูและควบคุมหน้าจอมือถือผ่าน ADB")}
  <div class="screen-col">
    <div class="row">
      <label><input type="checkbox" id="auto" checked> รีเฟรชอัตโนมัติ</label>
      <button class="ghost" data-key="4">◁ Back</button><button class="ghost" data-key="3">○ Home</button>
      <button class="ghost" data-key="187">▢ Recents</button><button class="ghost" data-key="26">Power</button>
      <button class="ghost" data-key="24">Vol+</button><button class="ghost" data-key="25">Vol−</button>
    </div>
    <div class="row"><input id="txt" placeholder="พิมพ์ข้อความส่งเข้ามือถือ (ภาษาอังกฤษ)" style="flex:1"><button id="send">ส่ง</button></div>
    <div class="screen"><img id="scr" alt=""><canvas id="ov"></canvas></div>
    <p class="muted small">คลิก = แตะ · ลาก = ปัด</p>
  </div>`;
  const d = S.dev, img = $("#scr"), cv = $("#ov");
  let alive = true, nat = { w: 1, h: 1 };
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
};

// ---------- ไฟล์ ----------
VIEWS.files = (el) => {
  if (needDev(el)) return;
  filesView(el, { S, $, esc, icon, fmtSize, toast, download, guard, q, LOC });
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
  el.innerHTML = `${head("แอป", S.dev.agent ? "แอปที่ติดตั้งในมือถือ ดาวน์โหลดเป็นไฟล์ APK ได้" : "เปิด หยุด ถอน และติดตั้งแอปในมือถือ")}<div class="row"><input id="flt" placeholder="ค้นหาแอป" style="flex:1"><label><input type="checkbox" id="all"> รวมแอประบบ</label>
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
if (LAN_PAGE) $("#warn").innerHTML = `หน้านี้เปิดผ่าน PC ในวง LAN — ใช้ได้เฉพาะ ADB ผ่าน <b>Wi-Fi</b> (USB ต้องเปิดจาก https หรือ localhost)`;
initI18n(() => { renderHeader(); go(S.view); });
window.__dw = { S, go, missing }; // ไว้ตรวจ/ดีบักจาก console
renderHeader();
const linked = parseLink(location.hash);
if (linked) { relayCfg.set({ url: linked.u, room: linked.r }); history.replaceState(null, "", location.pathname + location.search); }
if (SELF()) { renderHeader(); $("#warn").innerHTML = ""; }
S.join = parseJoin(location.hash);
if (S.join) document.documentElement.classList.add("joining");
go(S.join ? "join" : location.hash.slice(1) || (LAN_PAGE ? "wifi" : "overview"));
if (!IN_APP && !S.join) detectLan({ auto: true });
// หน้านี้ถูกเปิดจาก server ของผู้ใช้เอง (relay): ออก QR ให้ทันทีโดยไม่ต้องตั้งค่าอะไร
autoPair();
window.addEventListener("hashchange", () => { const v = location.hash.slice(1); if (v && v !== S.view) go(v); });
