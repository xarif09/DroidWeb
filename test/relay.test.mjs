// ทดสอบทั้งเส้นทางโดยไม่ต้องมีมือถือ: npm test   (ดูจอนาน 2 นาที: LIVE_SECONDS=120 npm test)
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { connectAgent } from "../src/agent.js";
import { startRelay, startPhone, slowNet, watchScreen, summary, until, sleep, freePort } from "./lib.mjs";

const SECONDS = +(process.env.LIVE_SECONDS || 25), LIMIT = 1000;
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
let port, relay;
before(async () => { port = await freePort(); relay = await startRelay(port); });
after(() => relay?.stop());
const newRoom = async () => (await (await fetch(relay.url + "/new")).json()).room;
const ws = (url) => new Promise((ok, no) => { const w = new WebSocket(url); w.binaryType = "arraybuffer"; w.onopen = () => ok(w); w.onerror = () => no(new Error("ต่อไม่ได้")); });

/** มือถือและ/หรือหน้าเว็บอยู่หลังเน็ตช้า */
async function rig(t, { phoneNet, webNet, key, rate } = {}) {
  const room = await newRoom();
  const a = phoneNet && await slowNet(relay.url, phoneNet), b = webNet && await slowNet(relay.url, webNet);
  const phone = await startPhone((a || relay).url, room, { key, rate });
  t.after(async () => { await phone.stop(); a?.stop(); b?.stop(); });
  return { room, phone, net: a || b, dev: await connectAgent((b || relay).url, room, "Fake") };
}
const report = (t, name, s, from = 0) => { const r = summary(s.lags.slice(from)); t.diagnostic(`${name}: ${s.frames} เฟรม ล่าช้า กลาง ${r.median} / 95% ${r.p95} / สูงสุด ${r.max} ms`); return r; };

test("จับคู่: QR ปลอมถูกปฏิเสธ มือถือออนไลน์แล้วหน้าเว็บเห็นและคุยกันได้", async (t) => {
  await assert.rejects(ws(relay.url.replace("http", "ws") + "/watch?room=" + "x".repeat(22) + "." + "y".repeat(22)));
  const { room, dev } = await rig(t);
  const w = await ws(relay.url.replace("http", "ws") + "/watch?room=" + encodeURIComponent(room)), seen = [];
  w.onmessage = (e) => seen.push(JSON.parse(e.data));
  await until("สถานะออนไลน์", () => seen.some((m) => m.online && m.name === "Fake"));
  w.close();
  assert.equal(dev.name, "Fake Phone");
});

test("ส่งไฟล์ไปกลับครบทุกไบต์ และช่อง ADB ไม่เสียข้อมูล", async (t) => {
  const { dev, room } = await rig(t);
  const data = crypto.randomBytes(9_000_001);
  await dev.push("/up", new Blob([data]));
  assert.equal(sha(await dev.pull("/up")), sha(data));
  const w = await ws(relay.url.replace("http", "ws") + "/client?room=" + encodeURIComponent(room)), got = [];
  let n = 0;
  w.onmessage = (e) => { got.push(Buffer.from(e.data)); n += e.data.byteLength; };
  const adb = crypto.randomBytes(6_000_000);   // ขึ้นต้นด้วยไบต์อะไรก็ได้ รวม 0/1 ที่ช่องภาพใช้
  for (let o = 0; o < adb.length; o += 50_000) w.send(adb.subarray(o, o + 50_000));
  await until("ADB ส่งกลับ", () => n >= adb.length, 20000);
  assert.equal(sha(Buffer.concat(got)), sha(adb));
  w.close();
});

test("ดาวน์โหลดไฟล์บนเน็ตช้ามาก (0.35 Mbps ราว 1 นาที) ไม่หลุดกลางคัน", async (t) => {
  const { dev } = await rig(t, { webNet: { mbps: 0.35 } });
  const want = sha(await (await connectAgent(relay.url, dev.room, "Fake")).pull("/big"));
  assert.equal(sha(await dev.pull("/big")), want);
});

for (const [name, where] of [["ขาอัปโหลดของมือถือช้า", "phoneNet"], ["ขาดาวน์โหลดของ PC ช้า", "webNet"]])
  test(`ดูจอ ${SECONDS} วินาที เน็ต 1.5 Mbps (${name}) ล่าช้าไม่เกิน 1 วินาที`, async (t) => {
    const { dev, phone } = await rig(t, { [where]: { mbps: 1.5 } });
    const s = await watchScreen(dev);
    await sleep(SECONDS * 1000);
    const r = report(t, name, s);
    t.diagnostic(`คีย์เฟรม ${phone.count("KEY")} ครั้ง, relay ทิ้ง ${phone.count("DROP")} เฟรม, มือถือรายงานล่าช้า ${s.shown.at(-1)} ms`);
    s.stop();
    assert.equal(s.broken, 0, "มีเฟรมขาดช่วง");
    assert.equal(s.starts, 1, "ภาพหลุดระหว่างดู");
    assert.ok(s.frames > SECONDS * 20, "ภาพน้อยเกินไป " + s.frames);
    assert.ok(r.max <= LIMIT, "ล่าช้าสูงสุด " + r.max);
  });

test("relay: ช่องภาพสดทิ้งเฟรมที่ค้างแล้วเริ่มที่คีย์เฟรม ข้อความไม่หาย ; ช่องปกติส่งครบ", async (t) => {
  // มือถือที่ไม่สนใจ ack เลย ส่งรัวเกินเน็ตหลายเท่า
  const room = encodeURIComponent(await newRoom()), base = relay.url.replace("http", "ws");
  const slow = await slowNet(relay.url, { mbps: 6 });
  t.after(() => slow.stop());
  const ctl = await ws(`${base}/device?room=${room}&name=Raw`), N = 400;
  const run = async (live) => {
    const drops = [], got = [], opened = new Promise((r) => (ctl.onmessage = (e) => r(JSON.parse(e.data).conn)));
    const web = await ws(`${slow.url.replace("http", "ws")}/client?room=${room}${live ? "&live=1" : ""}`);
    web.onmessage = (e) => got.push(typeof e.data === "string" ? e.data : Buffer.from(e.data));
    const phone = await ws(`${base}/data?room=${room}&conn=${await opened}`);
    phone.onmessage = (e) => drops.push(JSON.parse(e.data));
    for (let i = 0; i < N; i++) {
      const f = Buffer.alloc(20_000, i & 255);
      f[0] = i % 20 ? 0 : 1; f.writeBigUInt64BE(BigInt(i), 1);
      phone.send(f);
      if (i % 50 === 0) phone.send(JSON.stringify({ note: i }));
      if (i % 5 === 0) await sleep(10);
    }
    phone.send(JSON.stringify({ last: true }));
    await until("ข้อความสุดท้าย", () => got.at(-1) === '{"last":true}', 40000);
    phone.close();
    const frames = got.filter((x) => typeof x !== "string");
    return { drops, texts: got.length - frames.length, seq: frames.map((f) => Number(f.readBigUInt64BE(1))) };
  };
  const a = await run(true);
  t.diagnostic(`ช่องภาพสด: ส่ง ${N} ถึง ${a.seq.length} ทิ้ง ${a.drops.length}`);
  assert.ok(a.drops.length > 50 && a.seq.length > 20);
  assert.equal(a.drops.length + a.seq.length, N);
  assert.ok(a.drops.every((d) => d.t === "drop" && Number.isInteger(d.ts)));
  assert.equal(a.texts, 9);
  a.seq.forEach((n, i) => assert.ok(n % 20 === 0 || n === a.seq[i - 1] + 1, "เฟรมต่อเนื่องหลังช่วงที่ขาด: " + n));
  const b = await run(false);
  assert.equal(b.seq.length, N); assert.equal(b.texts, 9); assert.equal(b.drops.length, 0);
  ctl.close();
});

test("ชุดทดสอบจับอาการเดิมได้: ส่ง 4 Mbps ตายตัวโดยไม่มี ack ต้องล่าช้าสะสม", async (t) => {
  const { dev } = await rig(t, { webNet: { mbps: 1.5 }, rate: 4_000_000 });
  dev.sysinfo.pace = false;   // เหมือนแอปรุ่นเก่า: ไม่มี ack และไม่ใช้ช่องภาพสด
  const s = await watchScreen(dev);
  await sleep(12000);
  const r = report(t, "แบบเดิม", s);
  s.stop();
  assert.ok(r.max > 3000, "ควรล่าช้าสะสม แต่ได้ " + r.max);
});

test("คีย์เฟรมใหญ่ 130 KB บนเน็ต 1.5 Mbps: ไม่วนทิ้งภาพซ้ำ", async (t) => {
  const { dev, phone } = await rig(t, { phoneNet: { mbps: 1.5 }, key: 130_000 });
  const s = await watchScreen(dev);
  await sleep(12000);
  const r = report(t, "คีย์เฟรมใหญ่", s);
  s.stop();
  assert.equal(s.broken, 0);
  assert.ok(r.max <= 1500 && phone.count("KEY") <= 3, `${r.max} ms, คีย์เฟรม ${phone.count("KEY")}`);
});

test("ดูจอพร้อมดึงและส่งไฟล์บนเน็ต 1.5 Mbps: ไฟล์ครบ ภาพยังไหล", async (t) => {
  const { dev } = await rig(t, { webNet: { mbps: 1.5 } });
  const want = sha(await (await connectAgent(relay.url, dev.room, "Fake")).pull("/big"));
  const s = await watchScreen(dev), data = crypto.randomBytes(800_000);
  await sleep(3000);
  const from = s.lags.length;
  const [big] = await Promise.all([dev.pull("/big"), dev.push("/up", new Blob([data]))]);
  const r = report(t, "ระหว่างโอนไฟล์", s, from);
  assert.equal(sha(big), want);
  assert.equal(sha(await dev.pull("/up")), sha(data));
  s.stop();
  assert.equal(s.broken, 0);
  assert.ok(r.max <= LIMIT, "ล่าช้าสูงสุด " + r.max);
});

test("เน็ตแกว่ง 4 → 0.7 → 4 Mbps: ลดตามทัน แล้วกลับมาชัดขึ้นเอง", async (t) => {
  const { dev, phone, net } = await rig(t, { phoneNet: { mbps: 4 } });
  const s = await watchScreen(dev);
  await sleep(8000);
  net.mbps = 0.7;
  await sleep(4000);
  const from = s.lags.length;   // ให้เวลาปรับตัว 4 วินาที
  await sleep(8000);
  const slow = report(t, "ช่วง 0.7 Mbps", s, from);
  const rate = () => +phone.log.filter((x) => x.startsWith("RATE")).at(-1).split(" ")[1], low = rate();
  net.mbps = 4;
  await sleep(10000);
  t.diagnostic(`bitrate ${low} → ${rate()}`);
  s.stop();
  assert.equal(s.broken, 0);
  assert.ok(slow.max <= 1500, "ล่าช้าสูงสุด " + slow.max);
  assert.ok(rate() > low * 1.3);
});

test("ทางสำรอง JPEG บนเน็ต 1.5 Mbps ไม่ล่าช้าสะสม", async (t) => {
  const { dev } = await rig(t, { webNet: { mbps: 1.5 } });
  const s = await watchScreen(dev, "");
  await sleep(8000);
  const r = report(t, "JPEG", s);
  s.stop();
  assert.ok(s.frames > 8 && s.frames < 40 && r.max <= LIMIT, JSON.stringify(r));
});

test("relay ดับแล้วกลับมา: มือถือและภาพต่อใหม่เองโดยผู้ใช้ไม่ต้องทำอะไร", async (t) => {
  const { dev, phone } = await rig(t);
  const s = await watchScreen(dev);
  await until("ภาพแรก", () => s.frames > 10);
  await relay.stop();
  await sleep(1500);
  relay = await startRelay(port);
  const n = s.frames;
  await until("ภาพกลับมา", () => s.starts > 1 && s.frames > n + 30, 30000).catch((e) => {
    throw new Error(`${e.message} starts=${s.starts} frames=${n}→${s.frames} ended=${s.ended} err=${s.error} phone=${phone.log.slice(-6)}`);
  });
  s.stop();
  assert.equal(s.ended, null);
});
