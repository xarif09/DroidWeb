package io.github.xarif09.droidweb.helper;

import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ApplicationInfo;
import android.graphics.Rect;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Environment;
import android.os.StatFs;
import android.view.WindowManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

import okhttp3.WebSocket;
import okio.ByteString;

/**
 * โหมดง่าย (ไม่ใช้ ADB): ตอบคำขอจากหน้าเว็บ DroidWeb ด้วยสิทธิ์ปกติของแอป
 * หนึ่ง WebSocket = หนึ่งคำขอ: ข้อความแรกเป็น JSON {op,...} แล้วตอบเป็น JSON และ/หรือข้อมูล binary
 */
final class Agent {
    private final Context ctx;
    private final WebSocket ws;
    private volatile OutputStream upload;   // กำลังรับไฟล์ (op=write)
    private volatile Process process;       // กำลังรันคำสั่ง (op=sh)
    private volatile boolean closed;

    private final boolean lan;              // คำขอมาทางตรงใน Wi-Fi (LanServer)
    private volatile LiveQueue paced;       // ภาพผ่าน relay ที่ปรับตาม ack ของหน้าเว็บ
    private volatile boolean jpegFlying;    // รูป JPEG ล่าสุดยังไปไม่ถึงหน้าเว็บ
    private volatile boolean live;          // กำลังส่งภาพหน้าจอ: ข้อความที่เข้ามาคือคำสั่งแตะ

    Agent(Context ctx, WebSocket ws) { this(ctx, ws, false); }
    Agent(Context ctx, WebSocket ws, boolean lan) { this.ctx = ctx.getApplicationContext(); this.ws = ws; this.lan = lan; }

    /** ข้อความ JSON แรกของคำขอ (เรียกบนเธรดงาน) */
    void start(String text) {
        try {
            JSONObject req = new JSONObject(text);
            String op = req.optString("op");
            switch (op) {
                case "info": reply(info()); finish(); break;
                case "ls": reply(ls(req.getString("path"))); finish(); break;
                case "apps": reply(AppList.list(ctx, req.optBoolean("all"))); finish(); break;
                case "icons": reply(AppList.icons(ctx, req.optBoolean("all"))); finish(); break;
                case "apkpaths": reply(apkPaths(req.getString("pkg"))); finish(); break;
                case "rm": reply(rm(new File(req.getString("path")))); finish(); break;
                case "mkdir": reply(new File(req.getString("path")).mkdirs() || new File(req.getString("path")).isDirectory() ? ok() : fail(why(new File(req.getString("path"))))); finish(); break;
                case "mv": reply(move(new File(req.getString("from")), new File(req.getString("to")))); finish(); break;
                case "cp": reply(copy(new File(req.getString("from")), new File(req.getString("to")))); finish(); break;
                case "du": { long[] t = new long[2]; measure(new File(req.getString("path")), t); reply(ok().put("size", t[0]).put("files", t[1])); finish(); break; }
                case "thumb": reply(thumb(new File(req.getString("path")), req.optInt("px", 256))); finish(); break;
                case "read": read(new File(req.getString("path")), req.optLong("off", 0), req.optLong("len", -1)); break;
                case "find": reply(find(new File(req.getString("path")), req.getString("q"), req.optInt("max", 300))); finish(); break;
                case "clipset":   // ข้อความจาก PC -> คลิปบอร์ดของมือถือ
                    ctx.getSystemService(android.content.ClipboardManager.class).setPrimaryClip(android.content.ClipData.newPlainText("DroidWeb", req.getString("text")));
                    reply(ok()); finish(); break;
                case "inbox": reply(ok().put("items", ShareActivity.list(ctx))); finish(); break;   // ข้อความที่ผู้ใช้กดแชร์มาจากมือถือ
                case "inboxclear": ShareActivity.clear(ctx); reply(ok()); finish(); break;
                case "sh": sh(req.getString("cmd")); break;
                case "write": beginWrite(new File(req.getString("path"))); break;
                case "screen": screen(req); break;
                case "screenask": reply(askScreen()); finish(); break;   // ขออนุญาตก่อน แล้วหน้าเว็บค่อยเปิดภาพทาง Wi-Fi
                case "screenstop":   // หน้าเว็บกด "หยุดดูหน้าจอ": เลิกแชร์หน้าจอที่มือถือด้วย
                    if (ScreenService.active()) ctx.startService(new Intent(ctx, ScreenService.class).setAction("stop"));
                    reply(ok()); finish(); break;
                case "input":
                    reply(lan && !ScreenService.fresh(req.optString("sid"), req.optLong("n")) ? fail("not_on_lan") : input(req));
                    finish(); break;
                default: reply(fail("unknown op: " + op)); finish();
            }
        } catch (Throwable e) {
            reply(fail(String.valueOf(e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage())));
            finish();
        }
    }

    /** ข้อความ JSON ถัดไปของคำขอเดิม (ใช้กับ write: {end:true}) */
    void onText(String text) {
        if (live) {
            JSONObject r;
            try {
                JSONObject m = new JSONObject(text);
                String t = m.optString("t");
                if ("ack".equals(t) || "drop".equals(t)) {   // ภาพถึงหน้าเว็บแล้ว / relay ทิ้งไปเพราะเน็ตช้า
                    LiveQueue q = paced;
                    if (q == null) { jpegFlying = false; return; }
                    if ("ack".equals(t)) q.ack(m.optLong("ts")); else q.lost(m.optLong("ts"));
                    return;
                }
                r = input(m);
            } catch (Exception e) { r = fail(String.valueOf(e.getMessage())); }
            if (!r.optBoolean("ok")) reply(r);
            return;
        }
        OutputStream out = upload;
        if (out == null) return;
        try { out.close(); reply(ok()); } catch (Exception e) { reply(fail(e.getMessage())); }
        upload = null;   // หลังตอบแล้วเท่านั้น: ทาง Wi-Fi ใช้ค่านี้ตัดสินว่าจะปิดช่องได้หรือยัง
        finish();
    }

    /** ข้อมูล binary ของไฟล์ที่กำลังอัปโหลด */
    void onBytes(ByteString bytes) {
        OutputStream out = upload;
        if (out == null) return;
        try { out.write(bytes.toByteArray()); } catch (Exception e) { reply(fail(e.getMessage())); close(); finish(); }
    }

    boolean uploading() { return upload != null; }

    void close() {
        closed = true;
        OutputStream out = upload;
        if (out != null) { try { out.close(); } catch (Exception ignored) {} upload = null; }
        Process p = process;
        if (p != null) p.destroy();
    }

    // ---------- ตอบกลับ ----------
    private static JSONObject ok() throws Exception { return new JSONObject().put("ok", true); }
    private static JSONObject fail(String error) {
        try { return new JSONObject().put("ok", false).put("error", error == null ? "error" : error); } catch (Exception e) { return new JSONObject(); }
    }
    private void reply(JSONObject o) { ws.send(o.toString()); }
    private void finish() { ws.close(1000, null); }

    /** ส่งข้อมูลจาก stream เป็นก้อน ๆ โดยรอเมื่อเครือข่ายส่งไม่ทัน */
    private void pump(InputStream in) throws Exception {
        byte[] buf = new byte[64 * 1024];
        int n;
        while (!closed && (n = in.read(buf)) > 0) {
            while (!closed && ws.queueSize() > 4L * 1024 * 1024) Thread.sleep(10);
            if (!ws.send(ByteString.of(buf, 0, n))) break;
        }
    }

    /** เหตุผลที่เข้าถึง path ไม่ได้ ในรูปรหัสที่หน้าเว็บแปลเป็นข้อความให้ผู้ใช้ */
    private String why(File f) {
        String p = f.getAbsolutePath();
        boolean shared = p.startsWith("/sdcard") || p.startsWith("/storage") || p.startsWith("/mnt/sdcard");
        if (shared && !Environment.isExternalStorageManager()) return "need_storage";
        return f.exists() ? "denied" : "not_found";
    }

    // ---------- หน้าจอ: ขออนุญาตครั้งแรก แล้วส่งภาพ JPEG ต่อเนื่องจนกว่าหน้าเว็บจะปิด ----------
    private JSONObject askScreen() throws Exception {
        if (ScreenService.active()) return ok();
        ScreenService.denied = false;
        ScreenService.ask(ctx);
        long end = System.currentTimeMillis() + 60000;
        while (!closed && !ScreenService.active() && !ScreenService.denied && System.currentTimeMillis() < end) Thread.sleep(200);
        ScreenService.cancelAsk(ctx);
        return ScreenService.active() ? ok() : fail(ScreenService.denied ? "screen_denied" : "screen_timeout");
    }

    private void screen(JSONObject req) throws Exception {
        // ทาง Wi-Fi จะไม่เด้งถามอนุญาตเอง: ต้องขอผ่าน relay (screenask) ก่อน
        // resume = หน้าเว็บต่อใหม่เองหลังเครือข่ายเปลี่ยน ถ้าเลิกแชร์ไปแล้วจะไม่เด้งถามซ้ำ
        JSONObject a = ScreenService.active() ? ok() : lan ? fail("not_on_lan") : req.optBoolean("resume") ? fail("screen_stopped") : askScreen();
        if (!a.optBoolean("ok")) { reply(a); finish(); return; }
        ScreenService s = ScreenService.instance;
        if (s == null) { reply(fail("screen_timeout")); finish(); return; }
        JSONObject first = ok().put("w", s.realW).put("h", s.realH).put("touch", InputService.instance != null).put("live", true);
        String sid = Long.toHexString(new java.security.SecureRandom().nextLong()) + Long.toHexString(System.nanoTime());
        ScreenService.sessions.put(sid, 0L);
        first.put("sid", sid);
        try {
            // ผ่าน relay: หน้าเว็บที่ตอบ ack ได้ใช้การปรับตามความล่าช้าจริง ; หน้าเว็บเก่าคงอัตราต่ำไว้ตลอด
            boolean acks = !lan && req.optBoolean("ack");
            int max = lan ? 10_000_000 : LiveQueue.START, rate = lan ? 6_000_000 : LiveQueue.START;
            if (acks) first.put("ack", true);
            ScreenVideo.Viewer v = null;
            if ("h264".equals(req.optString("codec"))) try { v = s.openVideo(lan ? 60 : 30, rate, acks); } catch (Throwable e) { android.util.Log.w("DroidWeb", "h264", e); }
            if (v == null) { s.openJpeg(); live = true; reply(first); jpegs(s, acks); }
            else try { if (acks) paced = v.live; live = true; reply(first.put("codec", "h264")); video(v, rate, max); } finally { paced = null; s.leaveVideo(v); }
        } finally { live = false; ScreenService.sessions.remove(sid); }
        if (!ScreenService.active()) ws.send("{\"end\":\"stopped\"}");
        finish();
    }

    /** ส่งวิดีโอ และปรับความละเอียดตามที่เครือข่ายรับไหว: ส่งไม่ทันลดลง ราบรื่นสักพักค่อยเพิ่ม */
    private void video(ScreenVideo.Viewer v, int rate, int max) throws Exception {
        long calm = System.currentTimeMillis(), told = 0;
        LiveQueue q = v.live;
        while (!closed && !v.ended()) {
            while (!closed && ws.queueSize() > (lan ? 192 : 64) * 1024) Thread.sleep(4);
            byte[] f = q.take(1000);
            if (f == null) {
                if (!ws.send("{}")) break;   // จอนิ่ง: ดูว่าปลายทางยังอยู่
                if (q.waitingKey()) v.video().kick();
                continue;
            }
            if (!ws.send(ByteString.of(f))) break;
            long now = System.currentTimeMillis();
            if (q.paced()) {   // LiveQueue ปรับอัตราเอง ; บอกหน้าเว็บให้แสดงความล่าช้าจริง
                if (now - told > 1000) { told = now; ws.send("{\"lag\":" + q.lag() + ",\"kbps\":" + q.rate() / 1000 + "}"); }
                continue;
            }
            int want = rate;
            if (q.takeDropped()) want = Math.max(400_000, rate * 6 / 10);
            else if (now - calm > 4000) want = Math.min(max, rate * 5 / 4);
            else continue;
            calm = now;
            if (want != rate) v.video().bitrate(rate = want);
        }
        if (v.video().ending != null && ScreenService.active()) ws.send(v.video().ending);
    }

    private void jpegs(ScreenService s, boolean acks) throws Exception {
        long last = -1, sent = 0;
        int w0 = s.realW;
        while (!closed && ScreenService.active()) {
            if (s.realW != w0) { ws.send("{\"again\":true}"); break; }   // หมุนจอ: ให้หน้าเว็บเริ่มใหม่ด้วยขนาดใหม่
            // รูปก่อนหน้ายังไม่ถึง: รอก่อน แล้วค่อยหยิบรูปล่าสุด ภาพจึงไม่กองค้างกลางทาง
            if (jpegFlying && System.currentTimeMillis() - sent < 3000) { Thread.sleep(5); continue; }
            byte[] j; long q;
            synchronized (s.lock) { if (s.seq == last) s.lock.wait(1000); j = s.jpeg; q = s.seq; }
            if (j == null || q == last) { if (!ws.send("{}")) break; continue; }
            if (ws.queueSize() > 512 * 1024) { Thread.sleep(30); continue; }
            sent = System.currentTimeMillis();
            jpegFlying = acks;
            if (!ws.send(ByteString.of(j))) break;
            last = q;
        }
    }

    private JSONObject input(JSONObject r) throws Exception {
        if ("keyframe".equals(r.optString("t"))) { ScreenService s = ScreenService.instance; if (s != null) s.requestKey(); return ok(); }
        InputService in = InputService.instance;
        if (in == null) return fail("need_touch");
        String t = r.optString("t");
        boolean done;
        if ("key".equals(t)) done = in.key(r.optString("k"));
        else {
            float x = (float) r.optDouble("x"), y = (float) r.optDouble("y");
            float x2 = (float) r.optDouble("x2", x), y2 = (float) r.optDouble("y2", y);
            long ms = r.optLong("ms", "long".equals(t) ? 700 : "swipe".equals(t) ? 300 : 1);
            done = in.gesture(x, y, x2, y2, ms);
        }
        return done ? ok() : fail("input_failed");
    }

    // ---------- ข้อมูลเครื่อง ----------
    private JSONObject info() throws Exception {
        JSONObject o = ok();
        o.put("manufacturer", Build.MANUFACTURER).put("model", Build.MODEL).put("release", Build.VERSION.RELEASE).put("sdk", Build.VERSION.SDK_INT);
        o.put("abi", Build.SUPPORTED_ABIS.length > 0 ? Build.SUPPORTED_ABIS[0] : "");
        try { o.put("app", ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0).versionName); } catch (Exception ignored) {}
        Intent b = ctx.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        int level = -1;
        if (b != null) {
            int l = b.getIntExtra(BatteryManager.EXTRA_LEVEL, -1), s = b.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
            if (l >= 0 && s > 0) level = l * 100 / s;
            o.put("temp", b.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0));
            o.put("charging", b.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0);
        }
        o.put("battery", level);
        try {
            Rect r = ctx.getSystemService(WindowManager.class).getMaximumWindowMetrics().getBounds();
            o.put("screen", r.width() + "x" + r.height());
        } catch (Throwable ignored) {}
        try {
            ConnectivityManager cm = ctx.getSystemService(ConnectivityManager.class);
            NetworkCapabilities nc = cm.getNetworkCapabilities(cm.getActiveNetwork());
            o.put("network", nc == null ? "-" : nc.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ? "Wi-Fi" : nc.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ? "Mobile data" : "Other");
        } catch (Throwable ignored) {}
        try {
            StatFs fs = new StatFs(Environment.getExternalStorageDirectory().getAbsolutePath());
            o.put("storageFree", fs.getAvailableBytes()).put("storageTotal", fs.getTotalBytes());
        } catch (Throwable ignored) {}
        o.put("storageAccess", Environment.isExternalStorageManager());
        o.put("touch", InputService.instance != null).put("screenOn", ScreenService.active()).put("pace", true);
        LanServer lan = RelayService.lan;
        if (lan != null) o.put("lan", new JSONArray(lan.addresses())).put("lanPort", lan.port());
        o.put("preview", true);
        o.put("range", true).put("find", true).put("clip", true);   // ความสามารถที่หน้าเว็บตรวจก่อนใช้ (แอปรุ่นเก่าไม่มี)
        return o;
    }

    // ---------- ไฟล์ ----------
    private JSONObject ls(String path) throws Exception {
        File dir = new File(path);
        File[] list = dir.listFiles();
        if (list == null) return fail(why(dir));
        JSONArray arr = new JSONArray();
        for (File f : list) {
            boolean d = f.isDirectory();
            arr.put(new JSONObject().put("name", f.getName()).put("dir", d).put("size", d ? 0 : f.length()).put("mtime", f.lastModified()));
        }
        return ok().put("entries", arr);
    }

    /** ค้นชื่อไฟล์/โฟลเดอร์ลึกลงไปในโฟลเดอร์ย่อย (ไม่สนตัวพิมพ์เล็กใหญ่) หยุดเมื่อครบ max หรือเกิน 15 วินาที */
    private JSONObject find(File root, String q, int max) throws Exception {
        if (root.listFiles() == null) return fail(why(root));
        String needle = q.toLowerCase();
        JSONArray out = new JSONArray();
        java.util.ArrayDeque<File> todo = new java.util.ArrayDeque<>();
        todo.add(root);
        long end = System.currentTimeMillis() + 15000;
        boolean more = false;
        while (!todo.isEmpty() && !closed) {
            if (System.currentTimeMillis() > end) { more = true; break; }
            File[] list = todo.poll().listFiles();
            if (list == null) continue;
            for (File f : list) {
                boolean d = f.isDirectory();
                if (d) todo.add(f);
                if (!f.getName().toLowerCase().contains(needle)) continue;
                if (out.length() >= max) { more = true; break; }
                out.put(new JSONObject().put("name", f.getName()).put("dir", d).put("size", d ? 0 : f.length()).put("mtime", f.lastModified())
                        .put("parent", f.getParent()));
            }
            if (more) break;
        }
        return ok().put("entries", out).put("more", more);
    }

    /** ส่งไฟล์ทั้งไฟล์ หรือเฉพาะช่วง off..off+len (ใช้เล่นวิดีโอ/เพลงแบบสตรีมและกรอไปมา) */
    private void read(File f, long off, long len) {
        try (java.io.RandomAccessFile raf = new java.io.RandomAccessFile(f, "r")) {
            long size = raf.length();
            reply(ok().put("size", size).put("range", true));
            long left = len < 0 ? Long.MAX_VALUE : len;
            if (off > 0) raf.seek(Math.min(off, size));
            byte[] buf = new byte[64 * 1024];
            int n;
            while (!closed && left > 0 && (n = raf.read(buf, 0, (int) Math.min(buf.length, left))) > 0) {
                while (!closed && ws.queueSize() > 4L * 1024 * 1024) Thread.sleep(10);
                if (!ws.send(ByteString.of(buf, 0, n))) break;
                left -= n;
            }
            reply(new JSONObject().put("done", true));
        } catch (Throwable e) {
            reply(fail(f.canRead() ? String.valueOf(e.getMessage()) : why(f)));
        }
        finish();
    }

    private void beginWrite(File f) {
        try {
            File parent = f.getParentFile();
            if (parent != null) parent.mkdirs();
            upload = new FileOutputStream(f);
            reply(ok());   // หน้าเว็บเริ่มส่งข้อมูลหลังได้รับข้อความนี้
        } catch (Throwable e) {
            reply(fail(why(f.getParentFile() == null ? f : f.getParentFile())));
            finish();
        }
    }

    private JSONObject rm(File f) throws Exception {
        if (!f.exists()) return fail(why(f));
        return deleteAll(f) ? ok() : fail(why(f));
    }

    // ---------- ย้าย / คัดลอก / ขนาด / รูปย่อ ----------
    private JSONObject move(File a, File b) throws Exception {
        if (!a.exists()) return fail(why(a));
        if (b.exists()) return fail("exists");
        if (b.getParentFile() != null) b.getParentFile().mkdirs();
        if (a.renameTo(b)) return ok();
        // คนละที่เก็บข้อมูล (เช่น ไป SD card): คัดลอกแล้วลบต้นทาง
        if (!copyAll(a, b)) { deleteAll(b); return fail(why(b.getParentFile() == null ? b : b.getParentFile())); }
        return deleteAll(a) ? ok() : fail(why(a));
    }

    private JSONObject copy(File a, File b) throws Exception {
        if (!a.exists()) return fail(why(a));
        if (b.exists()) return fail("exists");
        if (b.getParentFile() != null) b.getParentFile().mkdirs();
        if (copyAll(a, b)) return ok();
        deleteAll(b);
        return fail(why(b.getParentFile() == null ? b : b.getParentFile()));
    }

    private boolean copyAll(File a, File b) {
        if (closed) return false;
        if (a.isDirectory()) {
            if (!b.mkdirs() && !b.isDirectory()) return false;
            File[] kids = a.listFiles();
            if (kids != null) for (File k : kids) if (!copyAll(k, new File(b, k.getName()))) return false;
            return true;
        }
        try (InputStream in = new FileInputStream(a); OutputStream out = new FileOutputStream(b)) {
            byte[] buf = new byte[256 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) { if (closed) return false; out.write(buf, 0, n); }
        } catch (Exception e) { return false; }
        b.setLastModified(a.lastModified());
        return true;
    }

    /** t[0] = ขนาดรวม, t[1] = จำนวนไฟล์ */
    private void measure(File f, long[] t) {
        if (closed) return;
        if (f.isDirectory()) { File[] kids = f.listFiles(); if (kids != null) for (File k : kids) measure(k, t); }
        else { t[0] += f.length(); t[1]++; }
    }

    /** รูปย่อของรูปภาพ/วิดีโอ/เพลง เป็น WebP (base64) ให้หน้าเว็บแสดงโดยไม่ต้องดึงไฟล์เต็ม */
    private JSONObject thumb(File f, int px) throws Exception {
        if (!f.canRead()) return fail(why(f));
        px = Math.max(48, Math.min(px, 2048));
        android.util.Size size = new android.util.Size(px, px);
        String n = f.getName().toLowerCase(java.util.Locale.ROOT);
        android.graphics.Bitmap bm;
        try {
            if (n.matches(".*\\.(mp4|mkv|mov|webm|3gp|m4v|avi)$")) bm = android.media.ThumbnailUtils.createVideoThumbnail(f, size, null);
            else if (n.matches(".*\\.(mp3|m4a|aac|flac|ogg|opus|wav)$")) bm = android.media.ThumbnailUtils.createAudioThumbnail(f, size, null);
            // รูปพรีวิวขนาดใหญ่: ย่อจากต้นฉบับเอง เพราะ ThumbnailUtils จะหยิบรูปจิ๋วที่ฝังมากับไฟล์ซึ่งเบลอ
            else if (px > 512) bm = preview(f, px);
            else bm = android.media.ThumbnailUtils.createImageThumbnail(f, size, null);
        } catch (Throwable e) { return fail("no_thumb"); }
        if (bm == null) return fail("no_thumb");
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        bm.compress(android.graphics.Bitmap.CompressFormat.WEBP_LOSSY, 72, out);
        bm.recycle();
        return ok().put("data", android.util.Base64.encodeToString(out.toByteArray(), android.util.Base64.NO_WRAP));
    }

    private static android.graphics.Bitmap preview(File f, int px) throws Exception {
        return android.graphics.ImageDecoder.decodeBitmap(android.graphics.ImageDecoder.createSource(f), (d, info, src) -> {
            d.setAllocator(android.graphics.ImageDecoder.ALLOCATOR_SOFTWARE);
            int w = info.getSize().getWidth(), h = info.getSize().getHeight(), big = Math.max(w, h);
            if (big > px) d.setTargetSize(Math.max(1, Math.round((float) w * px / big)), Math.max(1, Math.round((float) h * px / big)));
        });
    }

    private static boolean deleteAll(File f) {
        if (f.isDirectory()) {
            File[] kids = f.listFiles();
            if (kids != null) for (File k : kids) if (!deleteAll(k)) return false;
        }
        return f.delete();
    }

    // ---------- คำสั่ง (สิทธิ์ของแอป ไม่ใช่สิทธิ์ adb) ----------
    private void sh(String cmd) {
        try {
            Process p = process = new ProcessBuilder("sh", "-c", cmd).start();
            p.getOutputStream().close();
            try (InputStream in = p.getInputStream()) { pump(in); }
            int code = closed ? -1 : p.waitFor();
            reply(new JSONObject().put("done", true).put("code", code));
        } catch (Throwable e) {
            reply(fail(String.valueOf(e.getMessage())));
        }
        finish();
    }

    // ---------- แอป ----------
    private JSONObject apkPaths(String pkg) throws Exception {
        ApplicationInfo a = ctx.getPackageManager().getApplicationInfo(pkg, 0);
        JSONArray arr = new JSONArray().put(a.sourceDir);
        if (a.splitSourceDirs != null) for (String s : a.splitSourceDirs) arr.put(s);
        return ok().put("paths", arr);
    }
}
