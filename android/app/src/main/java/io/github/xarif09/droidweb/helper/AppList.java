package io.github.xarif09.droidweb.helper;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;

/** รายการแอปที่ติดตั้ง พร้อมชื่อและไอคอนแบบเดียวกับที่มือถือแสดง (ใช้ทั้งโหมดง่ายและโหมด ADB) */
final class AppList {
    private static final int ICON = 72;

    static JSONObject list(Context ctx, boolean all) throws Exception {
        PackageManager pm = ctx.getPackageManager();
        JSONArray arr = new JSONArray();
        for (ApplicationInfo a : pm.getInstalledApplications(0)) {
            boolean system = (a.flags & ApplicationInfo.FLAG_SYSTEM) != 0;
            if (system && !all) continue;
            JSONObject o = new JSONObject().put("pkg", a.packageName).put("path", a.sourceDir).put("system", system);
            try { o.put("label", String.valueOf(pm.getApplicationLabel(a))); } catch (Throwable ignored) {}
            try { PackageInfo pi = pm.getPackageInfo(a.packageName, 0); o.put("version", pi.versionName == null ? "" : pi.versionName); } catch (Throwable ignored) {}
            try { o.put("size", new File(a.sourceDir).length()); } catch (Throwable ignored) {}
            arr.put(o);
        }
        return new JSONObject().put("ok", true).put("apps", arr);
    }

    /** ไอคอนของทุกแอปเป็น WebP ขนาดเล็ก (base64) ในคำตอบเดียว */
    static JSONObject icons(Context ctx, boolean all) throws Exception {
        PackageManager pm = ctx.getPackageManager();
        JSONObject map = new JSONObject();
        Bitmap bmp = Bitmap.createBitmap(ICON, ICON, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bmp);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (ApplicationInfo a : pm.getInstalledApplications(0)) {
            if ((a.flags & ApplicationInfo.FLAG_SYSTEM) != 0 && !all) continue;
            try {
                Drawable d = pm.getApplicationIcon(a);
                bmp.eraseColor(0);
                d.setBounds(0, 0, ICON, ICON);
                d.draw(canvas);
                out.reset();
                bmp.compress(Bitmap.CompressFormat.WEBP_LOSSY, 80, out);
                map.put(a.packageName, Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
            } catch (Throwable ignored) {}
        }
        return new JSONObject().put("ok", true).put("icons", map);
    }
}
