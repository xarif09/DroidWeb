package io.github.xarif09.droidweb.helper;

import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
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
import java.util.List;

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

    Agent(Context ctx, WebSocket ws) { this.ctx = ctx.getApplicationContext(); this.ws = ws; }

    /** ข้อความ JSON แรกของคำขอ (เรียกบนเธรดงาน) */
    void start(String text) {
        try {
            JSONObject req = new JSONObject(text);
            String op = req.optString("op");
            switch (op) {
                case "info": reply(info()); finish(); break;
                case "ls": reply(ls(req.getString("path"))); finish(); break;
                case "apps": reply(apps(req.optBoolean("all"))); finish(); break;
                case "apkpaths": reply(apkPaths(req.getString("pkg"))); finish(); break;
                case "rm": reply(rm(new File(req.getString("path")))); finish(); break;
                case "mkdir": reply(new File(req.getString("path")).mkdirs() || new File(req.getString("path")).isDirectory() ? ok() : fail(why(new File(req.getString("path"))))); finish(); break;
                case "read": read(new File(req.getString("path"))); break;
                case "sh": sh(req.getString("cmd")); break;
                case "write": beginWrite(new File(req.getString("path"))); break;
                case "screen": screen(); break;
                case "input": reply(input(req)); finish(); break;
                default: reply(fail("unknown op: " + op)); finish();
            }
        } catch (Throwable e) {
            reply(fail(String.valueOf(e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage())));
            finish();
        }
    }

    /** ข้อความ JSON ถัดไปของคำขอเดิม (ใช้กับ write: {end:true}) */
    void onText(String text) {
        OutputStream out = upload;
        if (out == null) return;
        try { out.close(); upload = null; reply(ok()); } catch (Exception e) { reply(fail(e.getMessage())); }
        finish();
    }

    /** ข้อมูล binary ของไฟล์ที่กำลังอัปโหลด */
    void onBytes(ByteString bytes) {
        OutputStream out = upload;
        if (out == null) return;
        try { out.write(bytes.toByteArray()); } catch (Exception e) { reply(fail(e.getMessage())); close(); finish(); }
    }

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
    private void screen() throws Exception {
        if (!ScreenService.active()) {
            ScreenService.denied = false;
            ScreenService.ask(ctx);
            long end = System.currentTimeMillis() + 60000;
            while (!closed && !ScreenService.active() && !ScreenService.denied && System.currentTimeMillis() < end) Thread.sleep(200);
            ScreenService.cancelAsk(ctx);
            if (!ScreenService.active()) { reply(fail(ScreenService.denied ? "screen_denied" : "screen_timeout")); finish(); return; }
        }
        ScreenService s = ScreenService.instance;
        if (s == null) { reply(fail("screen_timeout")); finish(); return; }
        reply(ok().put("w", s.realW).put("h", s.realH).put("touch", InputService.instance != null));
        long last = -1;
        while (!closed && ScreenService.active()) {
            byte[] j; long q;
            synchronized (s.lock) { if (s.seq == last) s.lock.wait(1000); j = s.jpeg; q = s.seq; }
            if (j == null || q == last) continue;
            if (ws.queueSize() > 512 * 1024) { Thread.sleep(30); continue; }
            if (!ws.send(ByteString.of(j))) break;
            last = q;
        }
        finish();
    }

    private JSONObject input(JSONObject r) throws Exception {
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
        o.put("touch", InputService.instance != null).put("screenOn", ScreenService.active());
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

    private void read(File f) {
        try (InputStream in = new FileInputStream(f)) {
            reply(ok().put("size", f.length()));
            pump(in);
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
    private JSONObject apps(boolean all) throws Exception {
        PackageManager pm = ctx.getPackageManager();
        List<ApplicationInfo> list = pm.getInstalledApplications(0);
        JSONArray arr = new JSONArray();
        for (ApplicationInfo a : list) {
            boolean system = (a.flags & ApplicationInfo.FLAG_SYSTEM) != 0;
            if (system && !all) continue;
            JSONObject o = new JSONObject().put("pkg", a.packageName).put("path", a.sourceDir).put("system", system);
            try { o.put("label", String.valueOf(pm.getApplicationLabel(a))); } catch (Throwable ignored) {}
            try { PackageInfo pi = pm.getPackageInfo(a.packageName, 0); o.put("version", pi.versionName == null ? "" : pi.versionName); } catch (Throwable ignored) {}
            try { o.put("size", new File(a.sourceDir).length()); } catch (Throwable ignored) {}
            arr.put(o);
        }
        return ok().put("apps", arr);
    }

    private JSONObject apkPaths(String pkg) throws Exception {
        ApplicationInfo a = ctx.getPackageManager().getApplicationInfo(pkg, 0);
        JSONArray arr = new JSONArray().put(a.sourceDir);
        if (a.splitSourceDirs != null) for (String s : a.splitSourceDirs) arr.put(s);
        return ok().put("paths", arr);
    }
}
