package io.github.xarif09.droidweb.helper;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.Semaphore;
import java.util.function.Supplier;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

import okhttp3.Request;
import okhttp3.WebSocket;
import okio.ByteString;

/**
 * ทางลัดใน Wi-Fi วงเดียวกัน: หน้าเว็บบน PC ขอข้อมูลตรงจากมือถือ ไม่ต้องอ้อมผ่าน relay
 * เป็น HTTP ธรรมดา แต่เนื้อหาทั้งขาไปและขากลับเข้ารหัส AES-256-GCM ด้วยกุญแจจากรหัสห้องใน QR
 * เครื่องอื่นในวงที่ไม่มี QR จึงอ่านหรือสั่งอะไรไม่ได้ (ถอดคำขอไม่ออก = ตอบ 403)
 *
 * คำขอ:  POST / เนื้อหา = iv(12) + GCM(JSON [+ "\n" + ข้อมูล binary])
 *        คำขอที่แก้ไขข้อมูลต้องมี AAD = boot (รหัสสุ่มของเซิร์ฟเวอร์รอบนี้ ได้จาก ping) และ iv ห้ามซ้ำ
 *        จึงดักคำขอเก่าไปส่งซ้ำไม่ได้ ; คำขอแบบอ่านไม่ต้องมี AAD
 * คำตอบ: เฟรมต่อกัน [ความยาว 4 ไบต์][iv 12][GCM(ชนิด 1 ไบต์ + ข้อมูล)] ; ชนิด 0 = JSON, 1 = binary, 2 = จบ
 *        AAD ของแต่ละเฟรม = iv ของคำขอ + ลำดับเฟรม กันสลับ ตัดทอน หรือเอาคำตอบเก่ามาใช้ซ้ำ
 */
final class LanServer {
    private static final int MAX_REQUEST = 1024 * 1024 + 64 * 1024, MAX_CLIENTS = 32, MAX_SEEN = 100_000;
    private static final SecureRandom RANDOM = new SecureRandom();

    /** once = คำขอนี้พิสูจน์แล้วว่าใหม่ ไม่ใช่ของเก่าที่ถูกส่งซ้ำ */
    interface Handler { void handle(String json, byte[] data, boolean once, WebSocket ws) throws Exception; }

    private final Supplier<String> room;
    private final Handler handler;
    private final java.util.Set<ByteBuffer> seen = new java.util.HashSet<>();
    private String boot = newBoot();
    private final Semaphore slots = new Semaphore(MAX_CLIENTS);
    private volatile ServerSocket server;

    LanServer(Supplier<String> room, Handler handler) { this.room = room; this.handler = handler; }

    synchronized void start() {
        if (server != null) return;
        try {
            final ServerSocket s = server = new ServerSocket(0, 32);
            Thread t = new Thread(() -> accept(s), "droidweb-lan");
            t.setDaemon(true);
            t.start();
        } catch (Exception e) { server = null; }
    }

    synchronized void stop() {
        ServerSocket s = server;
        server = null;
        if (s != null) try { s.close(); } catch (Exception ignored) {}
    }

    private static String newBoot() {
        byte[] b = new byte[16];
        RANDOM.nextBytes(b);
        return String.format("%032x", new java.math.BigInteger(1, b));
    }
    String boot() { synchronized (seen) { return boot; } }
    /** จำ iv ที่ใช้แล้ว ; เต็มเมื่อไรเปลี่ยนรหัสรอบใหม่ คำขอเก่าทั้งหมดจึงใช้ไม่ได้ไปด้วย */
    private boolean first(String usedBoot, byte[] iv) {
        synchronized (seen) {
            if (!usedBoot.equals(boot)) return false;
            if (seen.size() >= MAX_SEEN) { seen.clear(); boot = newBoot(); return false; }
            return seen.add(ByteBuffer.wrap(iv));
        }
    }

    int port() { ServerSocket s = server; return s == null ? 0 : s.getLocalPort(); }

    /** ที่อยู่ในวงของบ้านที่ PC ใช้ต่อได้ เช่น 192.168.1.20:41234 (ไม่รวมเน็ตมือถือและ VPN) */
    List<String> addresses() {
        List<String> out = new ArrayList<>();
        ServerSocket s = server;
        if (s == null) return out;
        try {
            for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!n.isUp() || n.isLoopback() || n.getName().matches("(rmnet|ccmni|pdp|tun|ppp|dummy|v4-).*")) continue;
                for (InetAddress a : Collections.list(n.getInetAddresses()))
                    if (a instanceof Inet4Address && a.isSiteLocalAddress()) out.add(a.getHostAddress() + ":" + s.getLocalPort());
            }
        } catch (Exception ignored) {}
        return out;
    }

    private void accept(ServerSocket s) {
        while (!s.isClosed()) {
            final Socket c;
            try { c = s.accept(); } catch (Exception e) { if (s.isClosed()) return; continue; }
            if (!slots.tryAcquire()) { try { c.close(); } catch (Exception ignored) {} continue; }
            Thread t = new Thread(() -> {
                try { c.setSoTimeout(15000); c.setTcpNoDelay(true); c.setSendBufferSize(256 * 1024); serve(c); } catch (Throwable ignored) {
                } finally { slots.release(); try { c.close(); } catch (Exception ignored) {} }
            }, "droidweb-lan-req");
            t.setDaemon(true);
            t.start();
        }
    }

    private static String line(InputStream in) throws Exception {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        for (int c; (c = in.read()) >= 0 && c != '\n'; ) { if (c != '\r') b.write(c); if (b.size() > 8192) throw new Exception("header"); }
        return b.toString("ISO-8859-1");
    }

    private void serve(Socket c) throws Exception {
        DataInputStream in = new DataInputStream(new BufferedInputStream(c.getInputStream()));
        OutputStream out = c.getOutputStream();
        String first = line(in), h;
        int len = -1;
        for (int i = 0; !(h = line(in)).isEmpty(); i++) {
            if (i > 100) return;
            if (h.toLowerCase(java.util.Locale.ROOT).startsWith("content-length:")) len = Integer.parseInt(h.substring(15).trim());
        }
        if (first.startsWith("OPTIONS ")) { head(out, "204 No Content"); return; }
        if (!first.startsWith("POST ") || len < 28 || len > MAX_REQUEST) { head(out, "400 Bad Request"); return; }
        byte[] body = new byte[len];
        in.readFully(body);
        byte[] iv = Arrays.copyOf(body, 12);
        SecretKeySpec key;
        byte[] plain;
        boolean once = false;
        try {
            key = key(room.get());
            String b = boot();
            try {
                plain = crypt(Cipher.DECRYPT_MODE, key, iv, b.getBytes(StandardCharsets.US_ASCII), body, 12, len - 12);
                once = true;
            } catch (javax.crypto.AEADBadTagException e) { plain = crypt(Cipher.DECRYPT_MODE, key, iv, null, body, 12, len - 12); }
            if (once && !first(b, iv)) throw new Exception("replay");
        } catch (Exception e) { head(out, "403 Forbidden"); return; }
        int cut = 0;
        while (cut < plain.length && plain[cut] != '\n') cut++;
        String json = new String(plain, 0, cut, StandardCharsets.UTF_8);
        byte[] data = cut < plain.length ? Arrays.copyOfRange(plain, cut + 1, plain.length) : new byte[0];
        head(out, "200 OK");
        Reply r = new Reply(c, out, key, iv);
        handler.handle(json, data, once, r);
        r.close(1000, null);
    }

    private static void head(OutputStream out, String status) throws Exception {
        out.write(("HTTP/1.1 " + status + "\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: *\r\nAccess-Control-Allow-Private-Network: true\r\n"
                + "Content-Type: application/octet-stream\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
        out.flush();
    }

    static SecretKeySpec key(String room) throws Exception {
        return new SecretKeySpec(MessageDigest.getInstance("SHA-256").digest(("droidweb-lan|" + room).getBytes(StandardCharsets.UTF_8)), "AES");
    }

    static byte[] crypt(int mode, SecretKeySpec key, byte[] iv, byte[] aad, byte[] data, int off, int len) throws Exception {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(mode, key, new GCMParameterSpec(128, iv));
        if (aad != null) c.updateAAD(aad);
        return c.doFinal(data, off, len);
    }

    /** หน้าตาเหมือน WebSocket เพื่อให้ Agent ตอบได้โดยไม่ต้องรู้ว่ามาทางไหน */
    private static final class Reply implements WebSocket {
        private final Socket socket;
        private final OutputStream out;
        private final SecretKeySpec key;
        private final byte[] reqIv;
        private int index;
        private boolean closed;

        Reply(Socket socket, OutputStream out, SecretKeySpec key, byte[] reqIv) { this.socket = socket; this.out = out; this.key = key; this.reqIv = reqIv; }

        private synchronized boolean frame(int type, byte[] data) {
            if (closed) return false;
            try {
                byte[] plain = new byte[data.length + 1], iv = new byte[12];
                plain[0] = (byte) type;
                System.arraycopy(data, 0, plain, 1, data.length);
                RANDOM.nextBytes(iv);
                byte[] ct = crypt(Cipher.ENCRYPT_MODE, key, iv, ByteBuffer.allocate(16).put(reqIv).putInt(index++).array(), plain, 0, plain.length);
                out.write(ByteBuffer.allocate(16 + ct.length).putInt(12 + ct.length).put(iv).put(ct).array());
                return true;
            } catch (Exception e) { closed = true; return false; }
        }

        @Override public boolean send(String text) { return frame(0, text.getBytes(StandardCharsets.UTF_8)); }
        @Override public boolean send(ByteString bytes) { return frame(1, bytes.toByteArray()); }
        @Override public synchronized boolean close(int code, String reason) {
            if (closed) return false;
            frame(2, new byte[0]);
            closed = true;
            try { out.flush(); socket.shutdownOutput(); } catch (Exception ignored) {}
            return true;
        }
        @Override public long queueSize() { return 0; }   // เขียนแบบรอ จึงไม่มีคิวค้าง
        @Override public void cancel() { closed = true; try { socket.close(); } catch (Exception ignored) {} }
        @Override public Request request() { return new Request.Builder().url("http://localhost/").build(); }
    }
}
