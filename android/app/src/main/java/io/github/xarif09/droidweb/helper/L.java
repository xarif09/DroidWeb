package io.github.xarif09.droidweb.helper;

import android.content.Context;

import java.util.Locale;

/** ข้อความสองภาษา: ใช้ภาษาที่ผู้ใช้เลือกในหน้าตั้งค่า ; ยังไม่เคยเลือก = ตามภาษาเครื่อง (ไทย หรืออังกฤษ) */
final class L {
    private static final String PREFS = "ui", KEY = "lang";
    private static volatile String chosen;

    private L() {}

    /** เรียกครั้งเดียวตอนแอปเริ่ม (App) ก่อนหน้าจอและบริการทั้งหมด */
    static void load(Context c) { chosen = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null); }

    static void choose(Context c, String lang) {
        chosen = lang;
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, lang).apply();
    }

    static String lang() {
        String l = chosen;
        return l != null ? l : "th".equals(Locale.getDefault().getLanguage()) ? "th" : "en";
    }

    static String t(String th, String en) { return "th".equals(lang()) ? th : en; }
}
