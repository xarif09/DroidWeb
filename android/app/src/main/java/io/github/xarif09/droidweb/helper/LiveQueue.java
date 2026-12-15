package io.github.xarif09.droidweb.helper;

import java.nio.ByteBuffer;
import java.util.ArrayDeque;

/**
 * คิวภาพสดของผู้ชมหนึ่งคน ระหว่างตัวเข้ารหัสกับเครือข่าย (ไม่อ้าง Android เพื่อให้ชุดทดสอบใน test/ รันตัวจริงได้)
 *
 * แบบ paced (ผ่าน relay): หน้าเว็บตอบ ack ทุกเฟรมที่ได้รับ จึงรู้ความล่าช้าจริงตลอดเส้นทาง รวมของที่ค้างใน relay และระหว่างทาง
 *  - หยุดส่งชั่วคราวเมื่อเฟรมเก่าสุดยังไปไม่ถึงนานเกินไป ของจึงไม่กองอยู่กลางทาง
 *  - เฟรมที่รอส่งนานเกินไปถูกทิ้งทั้งหมด แล้วเริ่มใหม่ที่คีย์เฟรม
 *  - ล่าช้าเพิ่ม = ลด bitrate ; ราบรื่นและใช้เต็มอัตรา = ค่อย ๆ เพิ่ม
 * จับเวลาด้วยนาฬิกามือถือเครื่องเดียว จึงไม่ต้องตั้งเวลาสองฝั่งให้ตรงกัน
 */
final class LiveQueue {
    interface Encoder { void requestKey(); void bitrate(int bps); }

    /** อัตราเมื่อผ่าน relay: เริ่มต่ำไว้ก่อน เพิ่มได้ต่อเมื่อ ack ยืนยันว่าเครือข่ายรับไหว */
    static final int START = 1_200_000, MAX = 4_000_000, MIN = 300_000;
    private static final int MAX_FRAMES = 20;       // แบบไม่ paced (ใน Wi-Fi): จำกัดด้วยจำนวนเฟรม
    private static final int STALE_MS = 600;        // รอส่งนานกว่านี้ = ทิ้งแล้วเริ่มใหม่
    private static final int WINDOW_MS = 250;       // เฟรมกลางทางช้ากว่าปกติได้เท่านี้ก่อนหยุดรอ
    private static final int SILENT_MS = 5000;      // ไม่มี ack เลยนานเท่านี้ = เลิกรอของเดิม

    private static final class Frame {
        final byte[] data; final long ts, at; long sent;
        Frame(byte[] data, long at) { this.data = data; this.at = at; ts = ByteBuffer.wrap(data).getLong(1); }
    }

    private final Encoder encoder;
    private final boolean paced;
    private final ArrayDeque<Frame> queue = new ArrayDeque<>(), flying = new ArrayDeque<>();
    private final ArrayDeque<long[]> arrived = new ArrayDeque<>();   // {เวลา, ไบต์} ที่ถึงปลายทางใน 1 วินาทีล่าสุด
    private boolean needKey = true, dropped, closed;
    private int rate = START;
    private long changed = now(), lastAck = now(), minNow = Long.MAX_VALUE, minOld = Long.MAX_VALUE, minSince = now();
    private double late, lag;

    LiveQueue(Encoder encoder, boolean paced) { this.encoder = encoder; this.paced = paced; }

    private static long now() { return System.nanoTime() / 1_000_000; }

    // ---------- ตัวเข้ารหัส -> คิว ----------
    /** f = [1 = คีย์เฟรม][เวลา µs 8 ไบต์][ภาพ] */
    void offer(byte[] f, boolean key) {
        boolean ask = false;
        int set = 0;
        synchronized (this) {
            long t = now();
            boolean full = paced ? !queue.isEmpty() && t - queue.peek().at > STALE_MS : queue.size() >= MAX_FRAMES;
            if (full) { restart(); ask = !key; set = slower(t); }
            if (key) { queue.clear(); needKey = false; }   // คีย์เฟรมมาแล้ว ของเก่าที่ยังไม่ส่งไม่จำเป็น
            if (!needKey) { queue.add(new Frame(f, t)); notifyAll(); }
        }
        if (set > 0) encoder.bitrate(set);   // ลดก่อนขอคีย์เฟรม คีย์เฟรมใหม่จึงเล็กลงด้วย
        if (ask) encoder.requestKey();
    }
    private void restart() { queue.clear(); needKey = true; dropped = true; }

    // ---------- คิว -> เครือข่าย ----------
    /** เฟรมถัดไปที่ส่งได้ ; null = ครบเวลารอแล้วยังไม่มีหรือยังไม่ควรส่ง */
    synchronized byte[] take(long ms) throws InterruptedException {
        for (long end = now() + ms; !closed; ) {
            long t = now();
            if (!queue.isEmpty() && open(t)) {
                Frame f = queue.poll();
                f.sent = t;
                if (paced) { if (flying.isEmpty()) lastAck = t; flying.add(f); }
                return f.data;
            }
            if (t >= end) break;
            wait(queue.isEmpty() ? end - t : Math.min(end - t, 20));
        }
        return null;
    }
    private boolean open(long t) {
        if (!paced || flying.isEmpty()) return true;
        if (t - lastAck > SILENT_MS) { flying.clear(); return true; }
        return t - flying.peek().sent <= base() + WINDOW_MS;
    }
    /** เวลาไปกลับเมื่อเครือข่ายว่าง */
    private long base() { long m = Math.min(minNow, minOld); return m == Long.MAX_VALUE ? 300 : m; }

    // ---------- ปลายทางตอบกลับ ----------
    /** หน้าเว็บได้รับถึงเฟรมเวลา ts แล้ว */
    void ack(long ts) {
        int set = 0;
        synchronized (this) {
            long t = now(), bytes = 0;
            Frame last = null;
            while (!flying.isEmpty() && flying.peek().ts <= ts) { last = flying.poll(); bytes += last.data.length; }
            if (last == null) return;
            lastAck = t;
            arrived.add(new long[]{t, bytes});
            if (t - minSince > 60_000) { minOld = minNow; minNow = Long.MAX_VALUE; minSince = t; }
            minNow = Math.min(minNow, t - last.sent);
            lag += 0.3 * (t - last.at - base() / 2.0 - lag);
            late += 0.3 * (t - last.at - base() - late);
            if (late > WINDOW_MS && t - changed > 700) set = slower(t);
            else if (late < 100 && t - changed > 1500 && rate < MAX && arrivedRate(t) > rate * 7L / 10) { set = rate = Math.min(MAX, rate * 11 / 10); changed = t; }
            notifyAll();
        }
        if (set > 0) encoder.bitrate(set);
    }
    /** relay ทิ้งเฟรมเวลา ts เพราะปลายทางรับไม่ทัน: เริ่มใหม่ที่คีย์เฟรม */
    void lost(long ts) {
        boolean ask;
        int set;
        synchronized (this) {
            while (!flying.isEmpty() && flying.peek().ts <= ts) flying.poll();
            ask = !needKey;
            if (ask) restart();
            set = ask ? slower(now()) : 0;
            notifyAll();
        }
        if (set > 0) encoder.bitrate(set);
        if (ask) encoder.requestKey();
    }

    private long arrivedRate(long t) {
        while (!arrived.isEmpty() && t - arrived.peek()[0] > 1000) arrived.poll();
        long sum = 0;
        for (long[] a : arrived) sum += a[1];
        return sum * 8;
    }
    /** ลดลงต่ำกว่าที่เครือข่ายเพิ่งรับได้จริงเล็กน้อย ของที่ค้างจะได้ระบายออก (ครั้งละไม่เกิน 40%) */
    private int slower(long t) {
        if (!paced) return 0;
        changed = t;
        return rate = (int) Math.max(MIN, Math.max(rate * 6L / 10, Math.min(rate, arrivedRate(t)) * 8 / 10));
    }

    // ---------- สถานะ ----------
    boolean paced() { return paced; }
    /** กำลังรอคีย์เฟรมจากตัวเข้ารหัส */
    synchronized boolean waitingKey() { return needKey; }
    /** มีการทิ้งเฟรมตั้งแต่ถามครั้งก่อนหรือไม่ */
    synchronized boolean takeDropped() { boolean d = dropped; dropped = false; return d; }
    synchronized int rate() { return rate; }
    /** ความล่าช้าโดยประมาณตั้งแต่ได้ภาพจนถึงหน้าเว็บ (มิลลิวินาที) */
    synchronized int lag() { return (int) Math.max(0, lag); }
    synchronized void close() { closed = true; notifyAll(); }
}
