package io.github.xarif09.droidweb.helper;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.provider.Settings;

import java.net.InetSocketAddress;
import java.net.Socket;

/**
 * สวิตช์ ADB ในแอป: แอปทั่วไปแก้ค่า "การแก้ไขข้อบกพร่องแบบไร้สาย" เองไม่ได้ เว้นแต่ได้สิทธิ์ WRITE_SECURE_SETTINGS
 * ซึ่งให้ได้ทาง ADB เท่านั้น — แอปนี้ให้สิทธิ์นั้นกับตัวเองตอนจับคู่ครั้งแรก (PairService) หลังจากนั้นจึงเปิด/ปิดเองได้
 * โดยไม่ต้องเข้าการตั้งค่าของ Android
 */
final class Adb {
    private Adb() {}

    static final String GRANT = "pm grant io.github.xarif09.droidweb.helper android.permission.WRITE_SECURE_SETTINGS";

    /** แอปได้สิทธิ์แก้ค่าระบบแล้วหรือยัง (ได้หลังจับคู่สำเร็จหนึ่งครั้ง) */
    static boolean canSwitch(Context c) {
        return c.checkSelfPermission(Manifest.permission.WRITE_SECURE_SETTINGS) == PackageManager.PERMISSION_GRANTED;
    }

    static boolean wirelessOn(Context c) {
        return Settings.Global.getInt(c.getContentResolver(), "adb_wifi_enabled", 0) == 1;
    }

    /** เปิด/ปิด "การแก้ไขข้อบกพร่องแบบไร้สาย" (เปิดตัวเลือกสำหรับนักพัฒนาให้ด้วยเมื่อสั่งเปิด) */
    static void setWireless(Context c, boolean on) {
        if (on) Settings.Global.putInt(c.getContentResolver(), Settings.Global.DEVELOPMENT_SETTINGS_ENABLED, 1);
        Settings.Global.putInt(c.getContentResolver(), "adb_wifi_enabled", on ? 1 : 0);
    }

    /** จดว่าแอปเปิด Wireless debugging ไว้ชั่วคราวและยังไม่ได้ปิดคืน */
    static void owe(Context c, boolean on) {
        c.getSharedPreferences("adb", Context.MODE_PRIVATE).edit().putBoolean("owe", on).commit();
    }

    /** ปิด Wireless debugging ที่แอปเปิดไว้ชั่วคราว (เรียกซ้ำได้ รวมถึงตอนเปิดแอปครั้งถัดไปถ้าครั้งก่อนถูกปิดกลางคัน) */
    static void restore(Context c) {
        if (!c.getSharedPreferences("adb", Context.MODE_PRIVATE).getBoolean("owe", false)) return;
        try { if (canSwitch(c)) setWireless(c, false); } catch (Throwable ignored) {}
        owe(c, false);
    }

    static final String PKG = "io.github.xarif09.droidweb.helper";

    /** เปิด/ปิดบริการ "แตะหน้าจอ" ของแอปนี้เอง โดยแก้รายการบริการการช่วยเหลือพิเศษของระบบ (ไม่ต้องเข้าหน้าตั้งค่า) */
    static void setTouch(Context c, boolean on) {
        String me = new android.content.ComponentName(c, InputService.class).flattenToString();
        String cur = Settings.Secure.getString(c.getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
        java.util.LinkedHashSet<String> set = new java.util.LinkedHashSet<>();
        if (cur != null) for (String s : cur.split(":")) if (!s.isEmpty() && !s.equals(me)) set.add(s);
        if (on) set.add(me);
        Settings.Secure.putString(c.getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, android.text.TextUtils.join(":", set));
        if (on) Settings.Secure.putInt(c.getContentResolver(), Settings.Secure.ACCESSIBILITY_ENABLED, 1);
    }

    /** พอร์ต 5555 ของเครื่องนี้เปิดรับ ADB อยู่หรือไม่ (เรียกนอกเธรดหลัก) */
    static boolean portOpen() {
        try (Socket s = new Socket()) {
            s.connect(new InetSocketAddress("127.0.0.1", PairService.TCP_PORT), 400);
            return true;
        } catch (Exception e) { return false; }
    }
}
