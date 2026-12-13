package io.github.xarif09.droidweb.helper;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

import java.io.InputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.Collections;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import io.github.muntashirakon.adb.AdbStream;
import io.github.muntashirakon.adb.android.AdbMdns;

/**
 * ทำงานเบื้องหลังระหว่างที่ผู้ใช้อยู่ในหน้าการตั้งค่า:
 * 1) หาพอร์ตของหน้า "จับคู่อุปกรณ์ด้วยรหัสการจับคู่" ของเครื่องนี้เอง
 * 2) รับรหัส 6 หลักจากช่องตอบกลับในการแจ้งเตือน แล้วจับคู่
 * 3) เชื่อมต่อ Wireless debugging แล้วสั่ง adbd ให้เปิดรับที่พอร์ต 5555 เพื่อให้ PC ต่อได้
 */
public class PairService extends Service {
    public static final String ACTION_PAIR = "pair";       // เริ่มรอหน้าจับคู่
    public static final String ACTION_REPLY = "reply";     // ได้รหัสจากการแจ้งเตือน
    public static final String ACTION_ENABLE = "enable";   // เคยจับคู่แล้ว: เปิดพอร์ต 5555 เลย
    public static final String ACTION_DISABLE = "disable"; // ปิดพอร์ต 5555 และ Wireless debugging
    public static final String ACTION_SHELL = "shell";     // รันคำสั่งระบบ (extra "cmds") ผ่าน adbd ของเครื่องนี้ เช่น ให้/ถอนสิทธิ์ของแอป
    public static final String ACTION_STOP = "stop";
    private static final String KEY_CODE = "code";
    private static final String CHANNEL = "pairing";
    private static final int NOTE_ID = 1;
    public static final int TCP_PORT = 5555;

    /** ข้อความสถานะล่าสุด ให้หน้าจอหลักแสดง */
    public interface Listener { void onStatus(String text, boolean done); }
    private static volatile Listener listener;
    private static volatile String lastStatus = "";
    public static void setListener(Listener l) { listener = l; }
    public static String getLastStatus() { return lastStatus; }
    /** เปลี่ยนภาษา: ข้อความเก่าเป็นอีกภาษา จึงล้างทิ้ง (ยกเว้นกำลังทำงานอยู่) */
    static void forgetStatus() { if (!busy) lastStatus = ""; }

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    static volatile boolean busy;   // กำลังรันคำสั่งระบบอยู่ (ห้ามปิด Wireless debugging ระหว่างนี้)
    private final Handler main = new Handler(Looper.getMainLooper());
    private final AtomicInteger pairPort = new AtomicInteger(-1);
    private AdbMdns pairingMdns;

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? ACTION_STOP : intent.getAction();
        if (ACTION_STOP.equals(action)) { stopEverything(); return START_NOT_STICKY; }
        createChannel();
        if (ACTION_PAIR.equals(action)) {
            startForegroundCompat(note(L.t("กำลังรอหน้าจับคู่…", "Waiting for the pairing screen…"),
                    L.t("เปิด “การแก้ไขข้อบกพร่องแบบไร้สาย” แล้วแตะ “จับคู่อุปกรณ์ด้วยรหัสการจับคู่”", "Open Wireless debugging and tap “Pair device with pairing code”"), false));
            status(L.t("กำลังรอหน้าจับคู่ในการตั้งค่า…", "Waiting for the pairing screen in Settings…"), false);
            startPairingDiscovery();
        } else if (ACTION_REPLY.equals(action)) {
            Bundle b = RemoteInput.getResultsFromIntent(intent);
            CharSequence code = b == null ? null : b.getCharSequence(KEY_CODE);
            if (code == null) code = intent.getStringExtra(KEY_CODE);
            final String c = code == null ? "" : code.toString().replaceAll("\\D", "");
            startForegroundCompat(note(L.t("กำลังจับคู่…", "Pairing…"), "", false));
            worker.execute(() -> pairThenEnable(c));
        } else if (ACTION_ENABLE.equals(action)) {
            startForegroundCompat(note(L.t("กำลังเปิด ADB ผ่าน Wi-Fi…", "Enabling ADB over Wi-Fi…"), "", false));
            worker.execute(() -> enable());
        } else if (ACTION_SHELL.equals(action)) {
            final String[] cmds = intent.getStringArrayExtra("cmds");
            startForegroundCompat(note(L.t("กำลังตั้งค่า…", "Applying…"), "", false));
            busy = true;
            worker.execute(() -> { try { shell(cmds); } finally { busy = false; } });
        } else if (ACTION_DISABLE.equals(action)) {
            startForegroundCompat(note(L.t("กำลังปิด ADB ผ่าน Wi-Fi…", "Turning ADB over Wi-Fi off…"), "", false));
            worker.execute(() -> disable());
        }
        return START_NOT_STICKY;
    }

    // ---------- ขั้นที่ 1: หาพอร์ตของหน้าจับคู่ ----------
    private void startPairingDiscovery() {
        if (pairingMdns != null) return;
        pairingMdns = new AdbMdns(this, AdbMdns.SERVICE_TYPE_TLS_PAIRING, (host, port) -> {
            if (port <= 0) return;
            pairPort.set(port);
            main.post(() -> {
                notifyNow(note(L.t("พบหน้าจับคู่แล้ว", "Pairing screen found"),
                        L.t("แตะ “ใส่รหัส” แล้วพิมพ์รหัส 6 หลักที่เห็นบนหน้าจอ", "Tap “Enter code” and type the 6-digit code shown on screen"), true));
                status(L.t("พบหน้าจับคู่แล้ว — ใส่รหัส 6 หลักในแถบแจ้งเตือน", "Pairing screen found — enter the 6-digit code in the notification"), false);
            });
        });
        pairingMdns.start();
    }

    // ---------- ขั้นที่ 2: จับคู่ ----------
    private void pairThenEnable(String code) {
        int port = pairPort.get();
        try {
            if (code.length() != 6) throw new Exception(L.t("รหัสต้องเป็นตัวเลข 6 หลัก", "The code must be 6 digits"));
            if (port <= 0) throw new Exception(L.t("ยังไม่พบหน้าจับคู่ — เปิดหน้านั้นค้างไว้ก่อน", "Pairing screen not found — keep it open first"));
            status(L.t("กำลังจับคู่…", "Pairing…"), false);
            AdbManager.get(this).pair("127.0.0.1", port, code);
        } catch (Throwable e) {
            fail(L.t("จับคู่ไม่สำเร็จ: ", "Pairing failed: ") + msg(e), true);
            return;
        }
        if (pairingMdns != null) { pairingMdns.stop(); pairingMdns = null; }
        enable();
    }

    // ---------- ขั้นที่ 3: เชื่อมต่อ แล้วสั่งเปิดพอร์ต 5555 ----------
    private void enable() {
        try {
            AdbManager adb = connectLocal();
            // ให้สิทธิ์แก้ค่าระบบกับแอปนี้เอง (ครั้งเดียว): ครั้งต่อไปสวิตช์ในแอปเปิด/ปิดได้โดยไม่ต้องเข้าการตั้งค่า
            if (!Adb.canSwitch(this)) run(adb, "shell:" + Adb.GRANT);
            status(L.t("กำลังเปิดพอร์ต 5555…", "Opening port 5555…"), false);
            try (AdbStream stream = adb.openStream("tcpip:" + TCP_PORT)) {
                // adbd ตอบ "restarting in TCP mode port: 5555" แล้วเริ่มใหม่ จึงอ่านเท่าที่ได้แล้วปล่อย
                try { InputStream in = stream.openInputStream(); byte[] buf = new byte[256]; in.read(buf); } catch (Throwable ignored) {}
            }
            try { adb.disconnect(); } catch (Throwable ignored) {}
            String ip = wifiIp();
            String where = (ip == null ? "?" : ip) + ":" + TCP_PORT;
            done(L.t("เปิด ADB ผ่าน Wi-Fi แล้ว", "ADB over Wi-Fi is on"), L.t("เปิด ADB ผ่าน Wi-Fi แล้วที่ ", "ADB over Wi-Fi is on at ") + where
                    + L.t("\nกลับไปที่ DroidWeb บน PC แล้วกดสแกนเครือข่าย", "\nGo back to DroidWeb on the PC and scan the network"));
        } catch (Throwable e) {
            String m = msg(e);
            if (e.getClass().getSimpleName().contains("PairingRequired")) m = L.t("เครื่องนี้ยังไม่เคยจับคู่กับแอปนี้ — กด “จับคู่” ก่อน", "This phone is not paired with this app yet — pair first");
            fail(L.t("เปิด ADB ไม่สำเร็จ: ", "Could not enable ADB: ") + m, false);
        }
    }

    /** ต่อกับ adbd ของเครื่องนี้ผ่าน Wireless debugging (เปิดสวิตช์ให้เองถ้าแอปมีสิทธิ์) */
    private AdbManager connectLocal() throws Exception {
        if (Adb.canSwitch(this) && !Adb.wirelessOn(this)) {
            status(L.t("กำลังเปิด Wireless debugging…", "Turning Wireless debugging on…"), false);
            Adb.setWireless(this, true);
        }
        status(L.t("กำลังหาพอร์ตของ Wireless debugging…", "Looking for the Wireless debugging port…"), false);
        int port = findConnectPort();
        if (port <= 0) throw new Exception(Adb.canSwitch(this)
                ? L.t("เปิด Wireless debugging ไม่ได้ — ต้องต่อ Wi-Fi ก่อน", "Could not turn Wireless debugging on — connect to Wi-Fi first")
                : L.t("ไม่พบ Wireless debugging — เปิดสวิตช์ “การแก้ไขข้อบกพร่องแบบไร้สาย” ก่อน", "Wireless debugging not found — turn it on first"));
        status(L.t("กำลังเชื่อมต่อ…", "Connecting…"), false);
        AdbManager adb = AdbManager.get(this);
        try { adb.disconnect(); } catch (Throwable ignored) {}
        adb.setTimeout(10, TimeUnit.SECONDS);
        if (!adb.connect("127.0.0.1", port) && !adb.isConnected()) throw new Exception(L.t("เชื่อมต่อไม่ได้", "Could not connect"));
        return adb;
    }

    /** ส่งคำสั่งหนึ่งรายการให้ adbd แล้วอ่านคำตอบจนจบ (ไม่สนผล) */
    private static void run(AdbManager adb, String service) {
        try (AdbStream stream = adb.openStream(service)) {
            InputStream in = stream.openInputStream();
            byte[] buf = new byte[256];
            for (int i = 0; i < 64 && in.read(buf) > 0; i++) { /* อ่านทิ้ง */ }
        } catch (Throwable ignored) {}
    }

    // ---------- คำสั่งระบบ: ให้/ถอนสิทธิ์ของแอปนี้โดยไม่ต้องเข้าหน้าตั้งค่า ----------
    private void shell(String[] cmds) {
        boolean was = Adb.wirelessOn(this);
        // การถอนสิทธิ์ไฟล์ทำให้ระบบปิดแอปทันที: จดไว้ก่อนว่าต้องปิด Wireless debugging คืน (ดู Adb.restore)
        if (!was) Adb.owe(this, true);
        try {
            AdbManager adb = connectLocal();
            status(L.t("กำลังตั้งค่า…", "Applying…"), false);
            if (cmds != null) for (String c : cmds) run(adb, "shell:" + c);
            try { adb.disconnect(); } catch (Throwable ignored) {}
            finishQuietly(L.t("ตั้งค่าแล้ว", "Done"));
        } catch (Throwable e) {
            fail(L.t("ตั้งค่าไม่สำเร็จ: ", "Could not apply: ") + msg(e), false);
        } finally {
            // เปิด Wireless debugging ไว้เพื่องานนี้เท่านั้น: คืนสภาพเดิม
            if (!was) Adb.restore(this);
        }
    }

    /** งานสั้น ๆ เสร็จแล้ว: แจ้งหน้าจอหลัก แล้วปิดบริการโดยไม่ทิ้งการแจ้งเตือนไว้ */
    private void finishQuietly(String text) {
        status(text, true);
        main.post(() -> { stopForeground(STOP_FOREGROUND_REMOVE); stopSelf(); });
    }

    // ---------- ปิด: สั่ง adbd เลิกรับที่พอร์ต 5555 แล้วปิด Wireless debugging ----------
    private void disable() {
        try {
            AdbManager adb = connectLocal();
            status(L.t("กำลังปิดพอร์ต 5555…", "Closing port 5555…"), false);
            run(adb, "usb:");
            try { adb.disconnect(); } catch (Throwable ignored) {}
            if (Adb.canSwitch(this)) Adb.setWireless(this, false);
            done(L.t("ปิด ADB ผ่าน Wi-Fi แล้ว", "ADB over Wi-Fi is off"), L.t("ปิด ADB ผ่าน Wi-Fi แล้ว", "ADB over Wi-Fi is off"));
        } catch (Throwable e) {
            fail(L.t("ปิด ADB ไม่สำเร็จ: ", "Could not turn ADB off: ") + msg(e), false);
        }
    }

    /** พอร์ตเชื่อมต่อของ Wireless debugging เปลี่ยนทุกครั้งที่เปิดสวิตช์ จึงต้องถามผ่าน mDNS */
    private int findConnectPort() throws InterruptedException {
        final AtomicInteger found = new AtomicInteger(-1);
        final CountDownLatch latch = new CountDownLatch(1);
        AdbMdns mdns = new AdbMdns(this, AdbMdns.SERVICE_TYPE_TLS_CONNECT, (InetAddress host, int port) -> {
            if (port > 0) { found.set(port); latch.countDown(); }
        });
        mdns.start();
        latch.await(12, TimeUnit.SECONDS);
        mdns.stop();
        return found.get();
    }

    static String wifiIp() {
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback() || !ni.getName().startsWith("wlan")) continue;
                for (InetAddress a : Collections.list(ni.getInetAddresses())) if (a instanceof Inet4Address) return a.getHostAddress();
            }
        } catch (Throwable ignored) {}
        return null;
    }

    // ---------- สถานะและการแจ้งเตือน ----------
    private static String msg(Throwable e) { return e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage(); }

    private void status(String text, boolean done) {
        lastStatus = text;
        Listener l = listener;
        if (l != null) main.post(() -> l.onStatus(text, done));
    }

    private void done(String title, String text) {
        status(text, true);
        main.post(() -> { notifyNow(note(title, text, false)); stopForeground(STOP_FOREGROUND_DETACH); stopSelf(); });
    }

    /** ล้มเหลว: ถ้ายังอยู่ในขั้นจับคู่ ให้กลับไปรอรหัสใหม่ */
    private void fail(String text, boolean keepWaiting) {
        status(text, true);
        main.post(() -> {
            notifyNow(note(L.t("ไม่สำเร็จ", "Failed"), text, keepWaiting && pairPort.get() > 0));
            if (!keepWaiting) { stopForeground(STOP_FOREGROUND_DETACH); stopSelf(); }
        });
    }

    private void stopEverything() {
        if (pairingMdns != null) { pairingMdns.stop(); pairingMdns = null; }
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        if (pairingMdns != null) { pairingMdns.stop(); pairingMdns = null; }
        worker.shutdown();
        super.onDestroy();
    }

    private void createChannel() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        // เรียกซ้ำได้: ช่องเดิมจะแค่เปลี่ยนชื่อตามภาษา
        nm.createNotificationChannel(new NotificationChannel(CHANNEL, L.t("การจับคู่", "Pairing"), NotificationManager.IMPORTANCE_HIGH));
    }

    private void startForegroundCompat(Notification n) {
        startForeground(NOTE_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
    }

    private void notifyNow(Notification n) {
        getSystemService(NotificationManager.class).notify(NOTE_ID, n);
    }

    private Notification note(String title, String text, boolean withCodeInput) {
        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        Notification.Builder b = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setOnlyAlertOnce(false)
                .setContentIntent(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE));
        if (withCodeInput) {
            RemoteInput input = new RemoteInput.Builder(KEY_CODE).setLabel(L.t("รหัส 6 หลัก", "6-digit code")).build();
            PendingIntent reply = PendingIntent.getService(this, 1, new Intent(this, PairService.class).setAction(ACTION_REPLY),
                    PendingIntent.FLAG_MUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            b.addAction(new Notification.Action.Builder(null, L.t("ใส่รหัส", "Enter code"), reply).addRemoteInput(input).build());
        }
        return b.build();
    }

    static void shell(Context c, String... cmds) {
        c.startForegroundService(new Intent(c, PairService.class).setAction(ACTION_SHELL).putExtra("cmds", cmds));
    }

    static void send(Context c, String action) {
        c.startForegroundService(new Intent(c, PairService.class).setAction(action));
    }
}
