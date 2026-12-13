package io.github.xarif09.droidweb.helper;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.SystemClock;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;

/**
 * แชร์หน้าจอให้หน้าเว็บ (ไม่ใช้ ADB): ใช้ MediaProjection ที่ผู้ใช้กด "เริ่มเลย" บนมือถือ
 * ปกติส่งเป็นวิดีโอ H.264 (ScreenVideo) ; เบราว์เซอร์ที่ถอดไม่ได้จะได้ JPEG ทีละรูปแทน ด้านยาวไม่เกิน 1280 px
 */
public class ScreenService extends Service {
    static volatile ScreenService instance;
    static volatile boolean denied;
    static final String CHANNEL = "screen";
    static final String ASK_CHANNEL = "screen_ask";
    static final int NOTE_ID = 3, ASK_ID = 4;

    final Object lock = new Object();
    volatile byte[] jpeg;
    volatile long seq;
    volatile int realW, realH;

    private MediaProjection projection;
    private VirtualDisplay display;
    private ImageReader reader;
    private HandlerThread thread;
    private Handler handler;
    private Bitmap bitmap;
    private long lastFrame;
    private boolean pending;
    private int w, h;

    // ---------- เลือกแบบส่งภาพ (Android ให้สร้างจอเสมือนได้ครั้งเดียวต่อการอนุญาต จึงสลับ surface แทน) ----------
    private ScreenVideo video;

    /** เริ่มดูแบบวิดีโอ: ตั้งตัวเข้ารหัสใหม่ทุกครั้งที่มีผู้ชมเข้ามา เฟรมแรกจึงเป็นคีย์เฟรมเสมอ */
    synchronized ScreenVideo.Viewer openVideo(int fps, int bitrate) throws Exception {
        if (display == null) throw new IllegalStateException("stopped");
        if (video != null) video.ending = "{\"end\":\"taken\"}";
        closeVideo();
        video = new ScreenVideo(display, w, h, getResources().getDisplayMetrics().densityDpi, fps, bitrate, handler);
        return video.join();
    }
    synchronized void leaveVideo(ScreenVideo.Viewer v) { if (v.video().leave(v) && v.video() == video) closeVideo(); }
    synchronized void requestKey() { if (video != null) video.requestKey(); }
    private void closeVideo() { if (video != null) { video.close(); video = null; } }

    private boolean measure() {
        android.graphics.Point p = new android.graphics.Point();
        getSystemService(DisplayManager.class).getDisplay(android.view.Display.DEFAULT_DISPLAY).getRealSize(p);
        if (p.x == realW && p.y == realH) return false;
        realW = p.x; realH = p.y;
        float scale = Math.min(1f, 1280f / Math.max(realW, realH));
        w = Math.round(realW * scale) & ~1; h = Math.round(realH * scale) & ~1;
        return true;
    }

    /** หมุนจอ (หรือพับจอ): เปลี่ยนขนาดภาพตาม ไม่งั้นภาพมีขอบดำและตำแหน่งแตะเพี้ยน */
    private final DisplayManager.DisplayListener rotation = new DisplayManager.DisplayListener() {
        @Override public void onDisplayAdded(int id) {}
        @Override public void onDisplayRemoved(int id) {}
        @Override public void onDisplayChanged(int id) {
            if (id != android.view.Display.DEFAULT_DISPLAY) return;
            synchronized (ScreenService.this) {
                if (display == null || !measure()) return;
                ImageReader old = reader;
                reader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2);
                reader.setOnImageAvailableListener(ScreenService.this::onImage, handler);
                if (video != null) { video.ending = "{\"again\":true}"; closeVideo(); } else openJpeg();
                old.close();
            }
        }
    };

    /** เริ่มดูแบบ JPEG */
    synchronized void openJpeg() {
        if (display == null) return;
        closeVideo();
        display.setSurface(null);
        display.resize(w, h, getResources().getDisplayMetrics().densityDpi);
        display.setSurface(reader.getSurface());
    }

    /** รหัสประจำการดูหนึ่งครั้ง -> ลำดับคำสั่งแตะล่าสุด: คำสั่งทาง Wi-Fi ต้องมีลำดับเพิ่มขึ้นเสมอ ดักไปส่งซ้ำไม่ได้ */
    static final java.util.Map<String, Long> sessions = new java.util.concurrent.ConcurrentHashMap<>();
    static boolean fresh(String sid, long n) {
        synchronized (sessions) {
            Long last = sessions.get(sid);
            if (last == null || n <= last) return false;
            sessions.put(sid, n);
            return true;
        }
    }

    static boolean active() { ScreenService s = instance; return s != null && s.projection != null; }

    @Override public IBinder onBind(Intent i) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        createChannels(this);
        Intent stop = new Intent(this, ScreenService.class).setAction("stop");
        Notification n = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.ic_menu_view)
                .setContentTitle(L.t("กำลังแชร์หน้าจอให้ PC", "Sharing the screen with your PC"))
                .addAction(new Notification.Action.Builder(null, L.t("หยุด", "Stop"),
                        PendingIntent.getService(this, 1, stop, PendingIntent.FLAG_IMMUTABLE)).build())
                .setOngoing(true).build();
        startForeground(NOTE_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        if (intent == null || "stop".equals(intent.getAction()) || projection != null) {
            if (intent == null || "stop".equals(intent.getAction())) stopSelf();
            return START_NOT_STICKY;
        }
        int code = intent.getIntExtra("code", 0);
        Intent data = intent.getParcelableExtra("data");
        if (data == null) { stopSelf(); return START_NOT_STICKY; }
        thread = new HandlerThread("screen");
        thread.start();
        handler = new Handler(thread.getLooper());
        MediaProjectionManager m = getSystemService(MediaProjectionManager.class);
        projection = m.getMediaProjection(code, data);
        if (projection == null) { stopSelf(); return START_NOT_STICKY; }
        projection.registerCallback(new MediaProjection.Callback() {
            @Override public void onStop() { stopSelf(); }
        }, handler);
        measure();
        getSystemService(DisplayManager.class).registerDisplayListener(rotation, handler);
        reader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2);
        reader.setOnImageAvailableListener(this::onImage, handler);
        display = projection.createVirtualDisplay("droidweb", w, h, getResources().getDisplayMetrics().densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, reader.getSurface(), null, handler);
        instance = this;
        return START_NOT_STICKY;
    }

    private void onImage(ImageReader r) {
        Image img = null;
        try {
            // มาเร็วไป: รอให้ครบช่วงแล้วค่อยหยิบภาพล่าสุด (ไม่ทิ้ง ภาพสุดท้ายก่อนจอนิ่งจึงไม่หาย)
            long left = lastFrame + 50 - SystemClock.uptimeMillis();
            if (left > 0) { if (!pending) { pending = true; handler.postDelayed(() -> { pending = false; onImage(r); }, left); } return; }
            img = r.acquireLatestImage();
            if (img == null) return;
            lastFrame = SystemClock.uptimeMillis();
            Image.Plane p = img.getPlanes()[0];
            ByteBuffer buf = p.getBuffer();
            int stride = p.getRowStride() / p.getPixelStride();
            if (bitmap == null || bitmap.getWidth() != stride || bitmap.getHeight() != h) bitmap = Bitmap.createBitmap(stride, h, Bitmap.Config.ARGB_8888);
            bitmap.copyPixelsFromBuffer(buf);
            Bitmap frame = stride == w ? bitmap : Bitmap.createBitmap(bitmap, 0, 0, w, h);
            ByteArrayOutputStream out = new ByteArrayOutputStream(64 * 1024);
            frame.compress(Bitmap.CompressFormat.JPEG, 60, out);
            if (frame != bitmap) frame.recycle();
            synchronized (lock) { jpeg = out.toByteArray(); seq++; lock.notifyAll(); }
        } catch (Throwable ignored) {
        } finally { if (img != null) img.close(); }
    }

    @Override
    public void onDestroy() {
        instance = null;
        try { getSystemService(DisplayManager.class).unregisterDisplayListener(rotation); } catch (Throwable ignored) {}
        sessions.clear();
        synchronized (this) {
            closeVideo();
            try { if (display != null) display.release(); } catch (Throwable ignored) {}
            display = null;
        }
        try { if (reader != null) reader.close(); } catch (Throwable ignored) {}
        try { if (projection != null) projection.stop(); } catch (Throwable ignored) {}
        projection = null;
        if (thread != null) thread.quitSafely();
        synchronized (lock) { lock.notifyAll(); }
        super.onDestroy();
    }

    static void createChannels(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm.getNotificationChannel(CHANNEL) == null)
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, L.t("แชร์หน้าจอ", "Screen sharing"), NotificationManager.IMPORTANCE_LOW));
        if (nm.getNotificationChannel(ASK_CHANNEL) == null)
            nm.createNotificationChannel(new NotificationChannel(ASK_CHANNEL, L.t("คำขอดูหน้าจอ", "Screen requests"), NotificationManager.IMPORTANCE_HIGH));
    }

    /** ขอให้ผู้ใช้กด "เริ่มเลย": เปิดหน้าขออนุญาตตรง ๆ และแจ้งเตือนสำรองไว้ (กรณีระบบไม่ให้เปิดจากเบื้องหลัง) */
    static void ask(Context c) {
        createChannels(c);
        Intent i = new Intent(c, ConsentActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent pi = PendingIntent.getActivity(c, 2, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new Notification.Builder(c, ASK_CHANNEL)
                .setSmallIcon(android.R.drawable.ic_menu_view)
                .setContentTitle(L.t("PC ขอดูหน้าจอมือถือ", "Your PC wants to view this screen"))
                .setContentText(L.t("แตะเพื่ออนุญาต", "Tap to allow"))
                .setContentIntent(pi).setFullScreenIntent(pi, true).setAutoCancel(true)
                .setCategory(Notification.CATEGORY_CALL).build();
        c.getSystemService(NotificationManager.class).notify(ASK_ID, n);
        try { c.startActivity(i); } catch (Throwable ignored) {}
    }

    static void cancelAsk(Context c) { c.getSystemService(NotificationManager.class).cancel(ASK_ID); }
}
