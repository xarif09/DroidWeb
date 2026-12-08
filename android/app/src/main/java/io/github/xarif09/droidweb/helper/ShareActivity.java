package io.github.xarif09.droidweb.helper;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * ปลายทาง "แชร์" ของมือถือ: ข้อความหรือลิงก์ที่ผู้ใช้กดแชร์มาที่แอปนี้ จะถูกเก็บไว้ให้หน้า DroidWeb บน PC หยิบไป
 * (Android ไม่ให้แอปเบื้องหลังอ่านคลิปบอร์ดเอง จึงต้องให้ผู้ใช้เป็นคนส่งมา)
 */
public class ShareActivity extends Activity {
    private static final String PREFS = "inbox";
    private static final int KEEP = 20;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Intent i = getIntent();
        CharSequence t = i == null ? null : i.getCharSequenceExtra(Intent.EXTRA_TEXT);
        if (t != null && t.length() > 0) {
            add(this, t.toString());
            Toast.makeText(this, L.t("ส่งไป PC แล้ว — ดูที่หน้าหลักของ DroidWeb", "Sent to the PC — see the DroidWeb home page"), Toast.LENGTH_SHORT).show();
        }
        finish();
    }

    static synchronized void add(Context c, String text) {
        try {
            JSONArray old = list(c), now = new JSONArray();
            now.put(new JSONObject().put("text", text.length() > 20000 ? text.substring(0, 20000) : text).put("time", System.currentTimeMillis()));
            for (int k = 0; k < old.length() && now.length() < KEEP; k++) now.put(old.get(k));
            prefs(c).edit().putString("items", now.toString()).apply();
        } catch (Exception ignored) {}
    }

    /** ใหม่สุดอยู่ก่อน */
    static synchronized JSONArray list(Context c) {
        try { return new JSONArray(prefs(c).getString("items", "[]")); } catch (Exception e) { return new JSONArray(); }
    }

    static synchronized void clear(Context c) { prefs(c).edit().remove("items").apply(); }

    private static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, MODE_PRIVATE); }
}
