package io.github.xarif09.droidweb.helper;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

import org.json.JSONObject;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;

/**
 * ใช้งานผ่านอินเทอร์เน็ต: ต่อออกไปหา relay ของผู้ใช้ค้างไว้ เมื่อ PC ขอเชื่อมต่อ
 * จะเปิดการเชื่อมต่อไปยัง adbd ของเครื่องนี้เอง (127.0.0.1:5555) แล้วส่งข้อมูลไปกลับผ่าน relay
 * ต้องเปิด "ADB ผ่าน Wi-Fi (พอร์ต 5555)" ไว้ก่อน และมือถือยังถามอนุญาตการแก้ไขข้อบกพร่องตามปกติ
 */
public class RelayService extends Service {
    public static final String ACTION_START = "relay_start";
    public static final String ACTION_STOP = "relay_stop";
    private static final String PREFS = "relay";
    private static final String CHANNEL = "relay";
    private static final int NOTE_ID = 2;

    public interface Listener { void onRelayStatus(String text); }
    private static volatile Listener listener;
    /** {ไทย, อังกฤษ} เก็บทั้งคู่ไว้ เปลี่ยนภาษาแล้วสถานะปัจจุบันจึงเปลี่ยนตามได้ */
    private static volatile String[] lastStatus = {"", ""};
    private static volatile boolean running;
    public static void setListener(Listener l) { listener = l; }
    public static String getLastStatus() { String[] s = lastStatus; return L.t(s[0], s[1]); }
    public static boolean isRunning() { return running; }

    // ---------- ค่าที่ได้จาก QR ----------
    static void save(Context c, String url, String room) {
        c.getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString("url", url).putString("room", room).apply();
    }
    static void clear(Context c) { c.getSharedPreferences(PREFS, MODE_PRIVATE).edit().clear().apply(); }
    static String url(Context c) { return c.getSharedPreferences(PREFS, MODE_PRIVATE).getString("url", null); }
    static String room(Context c) { return c.getSharedPreferences(PREFS, MODE_PRIVATE).getString("room", null); }
    static boolean configured(Context c) { return url(c) != null && room(c) != null; }
    static String host(Context c) { String u = url(c); return u == null ? "" : Uri.parse(u).getHost(); }

    static void send(Context c, String action) {
        c.startForegroundService(new Intent(c, RelayService.class).setAction(action));
    }

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService pumps = Executors.newCachedThreadPool();
    private OkHttpClient http;
    private WebSocket control;
    private boolean stopped;
    private int backoff = 2;

    /** ทางลัดใน Wi-Fi วงเดียวกัน — LAN_OPS คือคำขอที่ส่งซ้ำได้โดยไม่เสียหาย ที่เหลือต้องผ่านการกันส่งซ้ำของ LanServer — ที่อยู่แจ้งให้ PC ทราบผ่าน relay ใน info */
    static volatile LanServer lan;
    private static final java.util.Set<String> LAN_OPS = new java.util.HashSet<>(java.util.Arrays.asList(
            "info", "ls", "read", "thumb", "find", "du", "apps", "icons", "apkpaths", "inbox", "screen", "input"));

    private void startLan() {
        if (lan != null) return;
        final Context c = getApplicationContext();
        final java.util.Map<String, Upload> uploads = new java.util.concurrent.ConcurrentHashMap<>();
        LanServer s = new LanServer(() -> room(c), (json, data, once, ws) -> {
            JSONObject m = new JSONObject(json);
            String op = m.optString("op"), up = m.optString("up");
            LanServer me = lan;
            if ("ping".equals(op)) { ws.send(new JSONObject().put("ok", true).put("boot", me == null ? "" : me.boot()).toString()); return; }
            if (!once && !LAN_OPS.contains(op)) { ws.send("{\"ok\":false,\"error\":\"not_on_lan\"}"); return; }
            if ("chunk".equals(op)) {   // ข้อมูลไฟล์ของ write ที่เปิดค้างอยู่ ; ผลสุดท้ายตอบกลับทางคำขอ write เดิม
                Upload u = uploads.get(up);
                if (u == null) { ws.send("{\"ok\":false,\"error\":\"not_on_lan\"}"); return; }
                u.last = System.currentTimeMillis();
                if (data.length > 0) u.agent.onBytes(ByteString.of(data, 0, data.length));
                if (m.optBoolean("end")) u.agent.onText("{\"end\":true}");
                ws.send("{\"ok\":true}");
                return;
            }
            Agent a = new Agent(c, ws, true);
            if (!"write".equals(op)) { a.start(json); return; }
            Upload u = new Upload(a);
            uploads.put(up, u);
            try {
                a.start(json);
                while (a.uploading() && System.currentTimeMillis() - u.last < 60000) Thread.sleep(20);
            } finally { uploads.remove(up); a.close(); }
        });
        s.start();
        lan = s;
    }
    private static final class Upload {
        final Agent agent;
        volatile long last = System.currentTimeMillis();
        Upload(Agent a) { agent = a; }
    }
    private static void stopLan() { LanServer s = lan; lan = null; if (s != null) s.stop(); }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? ACTION_START : intent.getAction();
        createChannel();
        // ต้องเรียก startForeground ทุกครั้งที่ถูกเริ่มด้วย startForegroundService
        startForeground(NOTE_ID, note(control == null ? L.t("กำลังเชื่อมต่อ…", "Connecting…") : getLastStatus()), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
        if (ACTION_STOP.equals(action) || !configured(this)) { shutdown(); return START_NOT_STICKY; }
        if (http == null) {
            http = new OkHttpClient.Builder().pingInterval(20, TimeUnit.SECONDS).connectTimeout(15, TimeUnit.SECONDS).readTimeout(0, TimeUnit.SECONDS).build();
        }
        stopped = false;
        running = true;
        startLan();
        if (control == null) connect();
        return START_STICKY;
    }

    // ---------- ช่องควบคุม ----------
    private void connect() {
        if (stopped) return;
        status("กำลังเชื่อมต่อ…", "Connecting…");
        String name = (Build.MANUFACTURER + " " + Build.MODEL).trim();
        Uri u = Uri.parse(url(this)).buildUpon().appendPath("device")
                .appendQueryParameter("room", room(this)).appendQueryParameter("name", name).build();
        control = http.newWebSocket(new Request.Builder().url(u.toString()).build(), new WebSocketListener() {
            @Override public void onOpen(WebSocket ws, Response r) {
                backoff = 2;
                status("พร้อมใช้งาน — เชื่อมกับ PC แล้ว", "Ready — linked to the PC");
            }
            @Override public void onMessage(WebSocket ws, String text) {
                try {
                    JSONObject m = new JSONObject(text);
                    if ("open".equals(m.optString("type"))) { final String conn = m.getString("conn"); pumps.execute(() -> bridge(ws, conn)); }
                } catch (Exception ignored) {}
            }
            @Override public void onClosed(WebSocket ws, int code, String reason) { lost(ws, code == 4000 ? new String[]{"มีเครื่องอื่นใช้ QR เดียวกันเข้ามาแทน", "Another device took over with the same QR"} : null, code == 4000); }
            @Override public void onFailure(WebSocket ws, Throwable t, Response r) {
                boolean denied = r != null && r.code() == 401;
                lost(ws, denied ? new String[]{"relay ไม่รับ QR นี้ — สแกน QR ใหม่จาก PC", "The relay rejected this QR — scan a new one from the PC"} : null, denied);
            }
        });
    }

    /** ช่องควบคุมหลุด: ลองใหม่เป็นระยะ ยกเว้นกรณีที่ลองไปก็ไม่มีประโยชน์ */
    private void lost(WebSocket ws, String[] fatal, boolean giveUp) {
        main.post(() -> {
            if (control != ws) return;
            control = null;
            if (stopped) return;
            if (giveUp) { status(fatal[0], fatal[1]); shutdown(); return; }
            status("ไม่มีอินเทอร์เน็ตหรือต่อเซิร์ฟเวอร์ไม่ได้ — จะลองใหม่ใน " + backoff + " วินาที", "No internet or server unreachable — retrying in " + backoff + " s");
            main.postDelayed(this::connect, backoff * 1000L);
            backoff = Math.min(backoff * 2, 60);
        });
    }

    // ---------- หนึ่งคำขอจาก PC ----------
    // ข้อความแรกเป็นตัวบอกโหมด: ข้อความ JSON = โหมดง่าย (แอปตอบเอง), ข้อมูล binary = โหมดขั้นสูง (ส่งต่อให้ adbd ของเครื่องนี้)
    private void bridge(WebSocket ctl, String conn) {
        Uri u = Uri.parse(url(this)).buildUpon().appendPath("data")
                .appendQueryParameter("room", room(this)).appendQueryParameter("conn", conn).build();
        http.newWebSocket(new Request.Builder().url(u.toString()).build(), new WebSocketListener() {
            private Agent agent;
            private Socket tcp;
            private OutputStream tcpOut;

            @Override public void onMessage(WebSocket ws, String text) {
                if (tcp != null) return;
                if (agent == null) { final Agent a = agent = new Agent(RelayService.this, ws); pumps.execute(() -> a.start(text)); }
                else agent.onText(text);
            }

            @Override public void onMessage(WebSocket ws, ByteString bytes) {
                if (agent != null) { agent.onBytes(bytes); return; }
                try {
                    if (tcp == null) openAdb(ws);
                    tcpOut.write(bytes.toByteArray());
                    tcpOut.flush();
                } catch (Exception e) { ws.close(4001, "adb_closed"); end(); }
            }

            private void openAdb(WebSocket ws) throws Exception {
                Socket s = new Socket();
                try {
                    s.connect(new InetSocketAddress("127.0.0.1", PairService.TCP_PORT), 3000);
                } catch (Exception e) {
                    closeQuietly(s);
                    status("PC ขอใช้โหมดขั้นสูง แต่ ADB ผ่าน Wi-Fi ยังปิดอยู่", "The PC asked for advanced mode but ADB over Wi-Fi is off");
                    throw e;
                }
                s.setTcpNoDelay(true);
                tcp = s;
                tcpOut = s.getOutputStream();
                // adbd -> PC
                pumps.execute(() -> {
                    byte[] buf = new byte[64 * 1024];
                    try (InputStream in = s.getInputStream()) {
                        int n;
                        while ((n = in.read(buf)) > 0) {
                            while (ws.queueSize() > 4 * 1024 * 1024) Thread.sleep(10); // รอให้เครือข่ายส่งทัน
                            if (!ws.send(ByteString.of(buf, 0, n))) break;
                        }
                    } catch (Exception ignored) {}
                    ws.close(1000, null);
                    closeQuietly(s);
                });
            }

            private void end() {
                if (tcp != null) closeQuietly(tcp);
                if (agent != null) agent.close();
            }

            @Override public void onClosing(WebSocket ws, int code, String reason) { ws.close(1000, null); end(); }
            @Override public void onClosed(WebSocket ws, int code, String reason) { end(); }
            @Override public void onFailure(WebSocket ws, Throwable t, Response r) { end(); }
        });
    }

    private static void closeQuietly(Socket s) { try { s.close(); } catch (Exception ignored) {} }

    // ---------- สถานะ ----------
    private void status(String th, String en) {
        lastStatus = new String[]{th, en};
        final String text = L.t(th, en);
        main.post(() -> {
            Listener l = listener;
            if (l != null) l.onRelayStatus(text);
            if (!stopped) getSystemService(NotificationManager.class).notify(NOTE_ID, note(text));
        });
    }

    private void shutdown() {
        stopped = true;
        running = false;
        stopLan();
        main.removeCallbacksAndMessages(null);
        if (control != null) { control.close(1000, null); control = null; }
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
        Listener l = listener;
        if (l != null) main.post(() -> l.onRelayStatus(getLastStatus()));
    }

    @Override
    public void onDestroy() {
        stopped = true;
        running = false;
        stopLan();
        if (control != null) control.cancel();
        pumps.shutdownNow();
        if (http != null) http.dispatcher().executorService().shutdown();
        super.onDestroy();
    }

    private void createChannel() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        // เรียกซ้ำได้: ช่องเดิมจะแค่เปลี่ยนชื่อตามภาษา
        nm.createNotificationChannel(new NotificationChannel(CHANNEL, L.t("ผ่านอินเทอร์เน็ต", "Over the internet"), NotificationManager.IMPORTANCE_LOW));
    }

    private Notification note(String text) {
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 2, new Intent(this, RelayService.class).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.stat_sys_upload_done)
                .setContentTitle("DroidWeb Helper")
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setOngoing(true)
                .setContentIntent(open)
                .addAction(new Notification.Action.Builder(null, L.t("หยุด", "Stop"), stop).build())
                .build();
    }
}
