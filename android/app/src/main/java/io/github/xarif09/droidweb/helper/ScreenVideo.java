package io.github.xarif09.droidweb.helper;

import android.hardware.display.VirtualDisplay;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.os.Bundle;
import android.os.Handler;
import android.view.Surface;

import java.nio.ByteBuffer;
import java.util.ArrayDeque;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * ภาพหน้าจอเป็นวิดีโอ H.264 จากตัวเข้ารหัสของชิป: ลื่นกว่าและใช้เน็ตน้อยกว่าส่งรูป JPEG ทีละรูปหลายเท่า
 * ข้อมูลหนึ่งก้อน = [1 = คีย์เฟรม][เวลา µs 8 ไบต์][Annex B] ; คีย์เฟรมมี SPS/PPS นำหน้าเสมอ ผู้ชมจึงเริ่มดูจากคีย์เฟรมไหนก็ได้
 */
final class ScreenVideo {
    private static final String AVC = MediaFormat.MIMETYPE_VIDEO_AVC;
    private static final int MAX_QUEUE = 20;

    private final VirtualDisplay display;
    private final List<Viewer> viewers = new CopyOnWriteArrayList<>();
    private MediaCodec codec;
    private Surface input;
    private byte[] config = new byte[0];
    private volatile boolean closed;
    /** ข้อความบอกหน้าเว็บว่าทำไมภาพจบ ; null = ขัดข้อง ให้ลองต่อใหม่ */
    volatile String ending;

    /** ผู้ชมหนึ่งคน: ถ้าเครือข่ายส่งไม่ทัน ทิ้งของค้างแล้วเริ่มใหม่จากคีย์เฟรม ภาพจึงไม่ล้าหลังสะสม */
    final class Viewer {
        private final ArrayDeque<byte[]> queue = new ArrayDeque<>();
        private boolean needKey = true, dropped;

        private void offer(byte[] f, boolean key) {
            boolean ask = false;
            synchronized (this) {
                if (queue.size() >= MAX_QUEUE) { queue.clear(); needKey = true; dropped = true; ask = !key; }
                if (key) { queue.clear(); needKey = false; }   // คีย์เฟรมมาแล้ว ของเก่าที่ยังไม่ส่งไม่จำเป็น
                if (!needKey) { queue.add(f); notifyAll(); }
            }
            if (ask) requestKey();
        }
        synchronized byte[] take(long ms) throws InterruptedException {
            if (queue.isEmpty() && !closed) wait(ms);
            return queue.poll();
        }
        synchronized boolean waitingKey() { return needKey; }
        /** มีการทิ้งเฟรมตั้งแต่ถามครั้งก่อนหรือไม่ */
        synchronized boolean takeDropped() { boolean d = dropped; dropped = false; return d; }
        boolean ended() { return closed; }
        ScreenVideo video() { return ScreenVideo.this; }
    }

    ScreenVideo(VirtualDisplay display, int w, int h, int dpi, int fps, int bitrate, Handler handler) throws Exception {
        this.display = display;
        codec = MediaCodec.createEncoderByType(AVC);
        try {
            MediaCodecInfo.CodecCapabilities caps = codec.getCodecInfo().getCapabilitiesForType(AVC);
            int aw = Math.max(2, caps.getVideoCapabilities().getWidthAlignment()), ah = Math.max(2, caps.getVideoCapabilities().getHeightAlignment());
            w = w / aw * aw; h = h / ah * ah;
            boolean cbr = caps.getEncoderCapabilities().isBitrateModeSupported(MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR);
            codec.setCallback(new Output(), handler);
            try {
                codec.configure(format(w, h, fps, bitrate, cbr, true), null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            } catch (Exception e) {   // ชิปบางรุ่นไม่รับโปรไฟล์ที่ระบุ: ให้เลือกเอง
                codec.reset();
                codec.setCallback(new Output(), handler);
                codec.configure(format(w, h, fps, bitrate, false, false), null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            }
            input = codec.createInputSurface();
            codec.start();
            display.setSurface(null);
            display.resize(w, h, dpi);
            display.setSurface(input);
        } catch (Exception e) { close(); throw e; }
    }

    private static MediaFormat format(int w, int h, int fps, int bitrate, boolean cbr, boolean profile) {
        MediaFormat f = MediaFormat.createVideoFormat(AVC, w, h);
        f.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
        f.setInteger(MediaFormat.KEY_BIT_RATE, bitrate);
        f.setInteger(MediaFormat.KEY_FRAME_RATE, fps);
        f.setFloat(MediaFormat.KEY_MAX_FPS_TO_ENCODER, fps);
        f.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 10);
        f.setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 100_000);   // จอนิ่ง: ส่งซ้ำให้ภาพคมขึ้น
        f.setInteger(MediaFormat.KEY_PRIORITY, 0);
        if (cbr) f.setInteger(MediaFormat.KEY_BITRATE_MODE, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR);
        if (profile) {   // Baseline ไม่มีการสลับลำดับเฟรม เบราว์เซอร์จึงแสดงได้ทันทีไม่ต้องรอ
            f.setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.AVCProfileBaseline);
            f.setInteger(MediaFormat.KEY_LEVEL, MediaCodecInfo.CodecProfileLevel.AVCLevel4);
        }
        return f;
    }

    private final class Output extends MediaCodec.Callback {
        @Override public void onInputBufferAvailable(MediaCodec c, int i) {}
        @Override public void onOutputFormatChanged(MediaCodec c, MediaFormat f) {}
        @Override public void onError(MediaCodec c, MediaCodec.CodecException e) { if (!e.isTransient()) closed = true; }
        @Override public void onOutputBufferAvailable(MediaCodec c, int i, MediaCodec.BufferInfo b) {
            try {
                ByteBuffer buf = c.getOutputBuffer(i);
                if (buf != null && b.size > 0) {
                    buf.position(b.offset).limit(b.offset + b.size);
                    byte[] d = new byte[b.size];
                    buf.get(d);
                    if ((b.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) config = d;
                    else {
                        boolean key = (b.flags & MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0;
                        byte[] pre = key ? config : new byte[0];
                        byte[] f = ByteBuffer.allocate(9 + pre.length + d.length).put((byte) (key ? 1 : 0)).putLong(b.presentationTimeUs).put(pre).put(d).array();
                        for (Viewer v : viewers) v.offer(f, key);
                    }
                }
                c.releaseOutputBuffer(i, false);
            } catch (IllegalStateException ignored) { /* ปิดไปแล้ว */ }
        }
    }

    Viewer join() { Viewer v = new Viewer(); viewers.add(v); requestKey(); return v; }
    /** คืน true ถ้าไม่เหลือผู้ชมแล้ว */
    boolean leave(Viewer v) { viewers.remove(v); return viewers.isEmpty(); }

    private synchronized void param(String key, int value) {
        if (codec == null || closed) return;
        Bundle b = new Bundle();
        b.putInt(key, value);
        try { codec.setParameters(b); } catch (Exception ignored) {}
    }
    void requestKey() { param(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0); }
    void bitrate(int bps) { param(MediaCodec.PARAMETER_KEY_VIDEO_BITRATE, bps); }

    /** จอนิ่งสนิทจนไม่มีเฟรมใหม่ออกมา: ต่อจอใหม่เพื่อบังคับให้ระบบวาดหนึ่งเฟรม */
    synchronized void kick() {
        if (codec == null || closed) return;
        requestKey();
        try { display.setSurface(null); display.setSurface(input); } catch (Exception ignored) {}
    }

    synchronized void close() {
        closed = true;
        for (Viewer v : viewers) synchronized (v) { v.notifyAll(); }
        if (codec == null) return;
        try { display.setSurface(null); } catch (Exception ignored) {}
        try { codec.stop(); } catch (Exception ignored) {}
        try { codec.release(); } catch (Exception ignored) {}
        if (input != null) input.release();
        codec = null;
    }
}
