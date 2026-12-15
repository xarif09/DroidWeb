package io.github.xarif09.droidweb.helper;

import java.io.ByteArrayOutputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.WebSocket;
import java.nio.ByteBuffer;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.*;

/**
 * มือถือจำลองสำหรับชุดทดสอบ: ต่อ relay จริง และใช้ LiveQueue ตัวจริงของแอป
 * ที่จำลองคือส่วนที่ต้องมี Android: ตัวเข้ารหัสภาพ (สร้างเฟรมปลอมขนาดตาม bitrate) ไฟล์ และ adbd (ส่งกลับสิ่งที่ได้รับ)
 * ใช้: java FakePhone <ws://relay> <room>
 */
public class FakePhone {
    static final HttpClient HTTP = HttpClient.newHttpClient();
    static final ExecutorService POOL = Executors.newCachedThreadPool(r -> { Thread t = new Thread(r); t.setDaemon(true); return t; });
    static final Map<String, byte[]> FILES = new ConcurrentHashMap<>();
    static String base, room;

    static String get(String json, String key) {
        Matcher m = Pattern.compile("\"" + key + "\":\"?([^\",}]*)").matcher(json);
        return m.find() ? m.group(1) : "";
    }

    /** ส่งทีละข้อความตามลำดับแบบ OkHttp: send ไม่รอ แต่รู้ขนาดคิว */
    static abstract class Conn implements WebSocket.Listener {
        final AtomicLong queued = new AtomicLong();
        final ExecutorService out = Executors.newSingleThreadExecutor(r -> { Thread t = new Thread(r); t.setDaemon(true); return t; });
        final StringBuilder text = new StringBuilder();
        final ByteArrayOutputStream bin = new ByteArrayOutputStream();
        volatile WebSocket ws;
        volatile boolean closed;
        Conn open(String path) throws Exception { HTTP.newWebSocketBuilder().connectTimeout(java.time.Duration.ofSeconds(5)).buildAsync(URI.create(base + path), this).get(); return this; }
        abstract void onText(String s) throws Exception;
        void onBytes(byte[] b) throws Exception {}
        void onEnd() {}
        boolean send(String s) { return push(s.length(), () -> ws.sendText(s, true).get()); }
        boolean send(byte[] b) { return push(b.length, () -> ws.sendBinary(ByteBuffer.wrap(b), true).get()); }
        private boolean push(int n, Callable<?> c) {
            if (closed) return false;
            queued.addAndGet(n);
            try { out.execute(() -> { try { c.call(); } catch (Exception e) { end(); } finally { queued.addAndGet(-n); } }); } catch (RejectedExecutionException e) { return false; }
            return true;
        }
        void close() { push(0, () -> ws.sendClose(1000, "").get()); }
        private synchronized void end() { if (closed) return; closed = true; out.shutdown(); onEnd(); }
        @Override public void onOpen(WebSocket w) { ws = w; w.request(1); }
        @Override public CompletionStage<?> onText(WebSocket w, CharSequence d, boolean last) {
            text.append(d);
            if (last) { String s = text.toString(); text.setLength(0); try { onText(s); } catch (Exception e) { e.printStackTrace(); } }
            w.request(1); return null;
        }
        @Override public CompletionStage<?> onBinary(WebSocket w, ByteBuffer d, boolean last) {
            byte[] b = new byte[d.remaining()]; d.get(b); bin.writeBytes(b);
            if (last) { b = bin.toByteArray(); bin.reset(); try { onBytes(b); } catch (Exception e) { e.printStackTrace(); } }
            w.request(1); return null;
        }
        @Override public CompletionStage<?> onClose(WebSocket w, int c, String r) { end(); return null; }
        @Override public void onError(WebSocket w, Throwable t) { end(); }
    }

    /** หนึ่งคำขอจากหน้าเว็บ (เทียบเท่า RelayService.bridge + Agent) */
    static class Request extends Conn {
        String op;
        boolean adb;
        volatile LiveQueue live;
        volatile boolean wantKey, jpegFlying;
        volatile int bitrate = Integer.getInteger("rate", LiveQueue.START);
        final ByteArrayOutputStream upload = new ByteArrayOutputStream();
        String path;

        @Override void onText(String s) throws Exception {
            if (op == null) { op = get(s, "op"); path = get(s, "path"); POOL.execute(() -> { try { start(s); } catch (Exception e) { e.printStackTrace(); } }); return; }
            if (op.equals("screen")) {
                String t = get(s, "t");
                if (t.equals("ack")) { if (live == null) jpegFlying = false; else live.ack(Long.parseLong(get(s, "ts"))); }
                else if (t.equals("drop")) { System.out.println("DROP"); if (live == null) jpegFlying = false; else live.lost(Long.parseLong(get(s, "ts"))); }
                else if (t.equals("keyframe")) wantKey = true;
                else System.out.println("INPUT " + t);
            } else if (op.equals("write")) { FILES.put(path, upload.toByteArray()); send("{\"ok\":true}"); close(); }
        }
        @Override void onBytes(byte[] b) {
            if (op == null) adb = true;
            if (adb) send(b); else upload.writeBytes(b);
        }
        @Override void onEnd() { if (live != null) live.close(); }

        void start(String s) throws Exception {
            switch (op) {
                case "info": send("{\"ok\":true,\"manufacturer\":\"Fake\",\"model\":\"Phone\",\"pace\":true}"); close(); break;
                case "write": send("{\"ok\":true}"); break;
                case "read":
                    byte[] f = FILES.get(path);
                    if (f == null) { send("{\"ok\":false,\"error\":\"not_found\"}"); close(); break; }
                    send("{\"ok\":true,\"size\":" + f.length + "}");
                    for (int o = 0; o < f.length && !closed; o += 65536) {
                        while (queued.get() > 4 * 1024 * 1024 && !closed) Thread.sleep(10);
                        send(Arrays.copyOfRange(f, o, Math.min(f.length, o + 65536)));
                    }
                    send("{\"done\":true}"); close(); break;
                case "screen": if (get(s, "codec").equals("h264")) video(s.contains("\"ack\":true")); else jpegs(s.contains("\"ack\":true")); break;
                default: send("{\"ok\":false,\"error\":\"unknown op: " + op + "\"}"); close();
            }
        }

        static final int FPS = 30, KEY_BYTES = Integer.getInteger("key", 60_000);
        /** ภาพเคลื่อนไหวตลอดเวลา (กรณีหนักสุด) ; เฟรม = [คีย์][เวลา µs][ลำดับ 4 ไบต์][ขยะ] */
        void video(boolean acks) throws Exception {
            LiveQueue q = new LiveQueue(new LiveQueue.Encoder() {
                @Override public void requestKey() { wantKey = true; }
                @Override public void bitrate(int bps) { bitrate = bps; System.out.println("RATE " + bps); }
            }, acks);
            live = q;
            send("{\"ok\":true,\"w\":590,\"h\":1280,\"live\":true,\"codec\":\"h264\",\"sid\":\"x\"" + (acks ? ",\"ack\":true" : "") + "}");
            wantKey = true;
            POOL.execute(() -> {
                Random r = new Random(1);
                long t0 = System.nanoTime();
                for (int i = 0; !closed; i++) {
                    boolean key = wantKey;
                    if (key) { wantKey = false; System.out.println("KEY"); }
                    int n = key ? Math.max(KEY_BYTES, bitrate / 16) : (int) (bitrate / 8 / FPS * (0.6 + 0.8 * r.nextDouble()));
                    byte[] b = new byte[13 + n];
                    r.nextBytes(b);
                    ByteBuffer.wrap(b).put((byte) (key ? 1 : 0)).putLong(System.currentTimeMillis() * 1000 + i % 1000).putInt(i);
                    q.offer(b, key);
                    long w = t0 + (i + 1) * 1_000_000_000L / FPS - System.nanoTime();
                    if (w > 0) try { Thread.sleep(w / 1_000_000, (int) (w % 1_000_000)); } catch (InterruptedException e) { return; }
                }
            });
            long told = 0;
            while (!closed) {   // เหมือน Agent.video
                while (!closed && queued.get() > 64 * 1024) Thread.sleep(4);
                byte[] f = q.take(1000);
                if (f == null) { send("{}"); continue; }
                send(f);
                long now = System.currentTimeMillis();
                if (acks && now - told > 1000) { told = now; send("{\"lag\":" + q.lag() + ",\"kbps\":" + q.rate() / 1000 + "}"); }
            }
        }
        void jpegs(boolean acks) throws Exception {
            send("{\"ok\":true,\"w\":590,\"h\":1280,\"live\":true,\"sid\":\"x\"" + (acks ? ",\"ack\":true" : "") + "}");
            long sent = 0;
            while (!closed) {   // เหมือน Agent.jpegs ; ท้ายรูปมีเวลาที่จับภาพ
                if (jpegFlying && System.currentTimeMillis() - sent < 3000) { Thread.sleep(5); continue; }
                byte[] b = new byte[70_000];
                b[0] = (byte) 0xFF; b[1] = (byte) 0xD8;
                ByteBuffer.wrap(b).putLong(b.length - 8, System.currentTimeMillis());
                sent = System.currentTimeMillis();
                jpegFlying = acks;
                if (!send(b)) break;
                Thread.sleep(50);
            }
        }
    }

    public static void main(String[] a) throws Exception {
        base = a[0]; room = a[1];
        byte[] big = new byte[2_500_000];
        new Random(7).nextBytes(big);
        FILES.put("/big", big);
        POOL.execute(() -> { try { while (System.in.read() >= 0) {} } catch (Exception ignored) {} System.exit(0); });   // ตัวทดสอบปิด = ปิดตาม
        for (;;) {   // ช่องควบคุม หลุดแล้วต่อใหม่เหมือนแอป
            CountDownLatch gone = new CountDownLatch(1);
            try {
                new Conn() {
                    @Override void onText(String s) {
                        if (get(s, "type").equals("open")) POOL.execute(() -> { try { new Request().open("/data?room=" + room + "&conn=" + get(s, "conn")); } catch (Exception e) { System.out.println("OPENFAIL " + e); } });
                    }
                    @Override void onEnd() { gone.countDown(); }
                }.open("/device?room=" + room + "&name=Fake");
                System.out.println("ONLINE");
                gone.await();
            } catch (Exception ignored) {}
            System.out.println("OFFLINE");
            Thread.sleep(500);
        }
    }
}
