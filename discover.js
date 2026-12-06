// ค้นหาอุปกรณ์ทุกเครื่องในเครือข่ายเดียวกันโดยไม่ต้องทำอะไรกับอุปกรณ์นั้น (แบบเดียวกับโปรแกรมสแกน IP):
// - ตาราง ARP ของระบบ → IP + MAC ของทุกเครื่องที่ตอบในวง
// - MAC → ผู้ผลิต (ทะเบียน IEEE) หรือรู้ว่าเป็น MAC แบบสุ่มที่มือถือรุ่นใหม่ใช้
// - ชื่อเครื่องจาก DNS ของเราเตอร์ และจาก mDNS
// - บริการที่ประกาศผ่าน mDNS (เช่น Wireless debugging ของ Android 11+) และพอร์ตเฉพาะของ iPhone
import { execFile } from "node:child_process";
import dns from "node:dns";
import net from "node:net";
import { createRequire } from "node:module";
import mdnsFactory from "multicast-dns";

let OUI;
function vendorOf(mac) {
  try { OUI ??= createRequire(import.meta.url)("oui-data"); } catch { OUI = {}; }
  const v = OUI[mac.replace(/:/g, "").slice(0, 6).toUpperCase()];
  return v ? v.split("\n")[0] : "";
}
/** MAC แบบสุ่ม (locally administered) — มือถือ/แท็บเล็ตรุ่นใหม่ใช้ค่านี้แทน MAC จริงเมื่อต่อ Wi-Fi */
const isRandomMac = (mac) => "26ae".includes(mac[1]);

function arpTable() {
  return new Promise((resolve) => {
    execFile("arp", ["-a"], { timeout: 4000, windowsHide: true }, (err, out) => {
      const list = [];
      if (!err && out) for (const line of String(out).split("\n")) {
        const ip = (line.match(/(\d+\.\d+\.\d+\.\d+)/) || [])[1];
        const m = (line.match(/([0-9a-f]{1,2}[-:]){5}[0-9a-f]{1,2}/i) || [])[0];
        if (!ip || !m) continue;
        const mac = m.split(/[-:]/).map((x) => x.padStart(2, "0")).join(":").toLowerCase();
        if (mac === "ff:ff:ff:ff:ff:ff" || mac === "00:00:00:00:00:00" || /^01:00:5e|^33:33/.test(mac)) continue;
        list.push({ ip, mac });
      }
      resolve(list);
    });
  });
}

const withTimeout = (p, ms, fallback) => Promise.race([p, new Promise((r) => setTimeout(() => r(fallback), ms))]);
const reverseDns = (ip) => withTimeout(dns.promises.reverse(ip).then((n) => n[0] || "", () => ""), 1500, "");

function probe(host, port, timeout = 400) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (ok) => { s.destroy(); resolve(ok); };
    s.setTimeout(timeout, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

const SERVICES = ["_services._dns-sd._udp.local", "_adb-tls-connect._tcp.local", "_adb-tls-pairing._tcp.local", "_adb._tcp.local",
  "_googlecast._tcp.local", "_airplay._tcp.local", "_companion-link._tcp.local", "_androidtvremote2._tcp.local", "_apple-mobdev2._tcp.local"];

/** ถามผ่าน mDNS: ชื่อเครื่องของแต่ละ IP และบริการที่แต่ละเครื่องประกาศ */
function mdnsScan(ifaceIp, ips, ms = 2500) {
  return new Promise((resolve) => {
    const found = new Map();
    const get = (ip) => { if (!found.has(ip)) found.set(ip, { names: new Set(), services: new Set(), wirelessDebug: 0, pairPort: 0 }); return found.get(ip); };
    let m;
    const finish = () => { try { m?.destroy(); } catch {} resolve(found); };
    try { m = mdnsFactory({ interface: ifaceIp, reuseAddr: true }); } catch { return resolve(found); }
    m.on("error", () => {});
    m.on("warning", () => {});
    m.on("response", (res, rinfo) => {
      const e = get(rinfo.address);
      for (const a of [...(res.answers || []), ...(res.additionals || [])]) {
        if (a.type === "PTR" && /\.in-addr\.arpa$/.test(a.name)) e.names.add(String(a.data));
        else if (a.type === "PTR") e.services.add(a.name === SERVICES[0] ? String(a.data) : a.name);
        else if (a.type === "A" && a.data === rinfo.address) e.names.add(a.name);
        else if (a.type === "SRV") {
          if (a.data?.target) e.names.add(a.data.target);
          if (/_adb-tls-connect\._tcp/.test(a.name) && a.data?.port) e.wirelessDebug = a.data.port;
          if (/_adb-tls-pairing\._tcp/.test(a.name) && a.data?.port) e.pairPort = a.data.port;
        }
      }
    });
    const ask = (names) => { try { m.query({ questions: names.map((name) => ({ name, type: "PTR" })) }); } catch {} };
    ask(SERVICES);
    const rev = ips.map((ip) => ip.split(".").reverse().join(".") + ".in-addr.arpa");
    for (let i = 0; i < rev.length; i += 20) ask(rev.slice(i, i + 20));
    setTimeout(() => ask(SERVICES), ms / 2); // ถามซ้ำหนึ่งรอบ เผื่ออุปกรณ์ที่ตอบช้า
    setTimeout(finish, ms);
  });
}

/** มือถือที่เปิด Wireless debugging อยู่ (และพอร์ตจับคู่ ถ้ากำลังเปิดหน้าจับคู่ค้างไว้) */
export async function findWirelessDebug(interfaces, ms = 2000) {
  const out = new Map();
  for (const m of await Promise.all(interfaces.map((i) => mdnsScan(i.address, [], ms)))) {
    for (const [ip, e] of m) if (e.wirelessDebug || e.pairPort || [...e.services].some((s) => /_adb-tls-/.test(s))) {
      const cur = out.get(ip) || { ip, connectPort: 0, pairPort: 0 };
      out.set(ip, { ip, connectPort: e.wirelessDebug > 1 ? e.wirelessDebug : cur.connectPort, pairPort: e.pairPort || cur.pairPort });
    }
  }
  return [...out.values()];
}

const PHONE_NAME = /android|galaxy|pixel|redmi|xiaomi|poco|oppo|vivo|realme|oneplus|huawei|honor|nokia|moto|infinix|tecno|phone/i;
const PHONE_VENDOR = /samsung|xiaomi|huawei|oppo|vivo|realme|oneplus|motorola|google|honor|nothing tech|tecno|infinix|transsion|zte|hmd global|sony mobile|fairphone/i;
const cleanName = (n) => String(n || "").replace(/\.(local|lan|home|localdomain)\.?$/i, "");

/** คืนรายชื่ออุปกรณ์ทุกเครื่องในวงของ interfaces ที่ให้มา (ควรเรียกหลังสแกนพอร์ต เพราะการสแกนทำให้ตาราง ARP ครบ) */
export async function discoverDevices(interfaces, adbOpen = new Set()) {
  const bases = interfaces.map((i) => i.address.split(".").slice(0, 3).join(".") + ".");
  const own = new Set(interfaces.map((i) => i.address));
  const seen = new Map();
  for (const d of await arpTable()) if (bases.some((b) => d.ip.startsWith(b)) && !own.has(d.ip) && !d.ip.endsWith(".255")) seen.set(d.ip, d);
  const hosts = [...seen.values()];
  const ips = hosts.map((h) => h.ip);
  const [names, ios, mdnsList] = await Promise.all([
    Promise.all(ips.map(reverseDns)),
    Promise.all(ips.map((ip) => probe(ip, 62078))), // พอร์ต sync ของ iPhone/iPad
    Promise.all(interfaces.map((i) => mdnsScan(i.address, ips.filter((ip) => ip.startsWith(i.address.split(".").slice(0, 3).join(".") + "."))))),
  ]);
  return hosts.map((h, i) => {
    const md = mdnsList.map((m) => m.get(h.ip)).find(Boolean);
    const random = isRandomMac(h.mac);
    const vendor = random ? "" : vendorOf(h.mac);
    const name = cleanName(names[i]) || cleanName([...(md?.names || [])][0]);
    const services = [...(md?.services || [])].map((s) => s.replace(/\.local$/, ""));
    const adb = adbOpen.has(h.ip);
    const wirelessDebug = md?.wirelessDebug || (services.some((s) => /_adb-tls-(connect|pairing)/.test(s)) ? 1 : 0);
    const last = +h.ip.split(".")[3];
    let kind = "";
    const tv = services.some((s) => /_googlecast|_androidtvremote2/.test(s));
    if (adb || wirelessDebug || (/android/i.test(name) && !tv)) kind = "android";
    else if (last === 1 || last === 254) kind = "router";
    else if (tv) kind = "tv";
    else if (/macbook|imac|desktop|laptop|-pc$/i.test(name)) kind = "pc";
    else if (ios[i] || /iphone|ipad/i.test(name) || services.some((s) => /_apple-mobdev2|_companion-link/.test(s)) && /iphone|ipad/i.test(name)) kind = "ios";
    else if (PHONE_NAME.test(name) || PHONE_VENDOR.test(vendor)) kind = "phone";
    else if (random) kind = "maybe";
    return { ip: h.ip, mac: h.mac, random, vendor, name, services, adb, wirelessDebug, kind };
  }).sort((a, b) => a.ip.localeCompare(b.ip, undefined, { numeric: true }));
}
