package io.github.xarif09.droidweb.helper;

import java.util.Locale;

/** ข้อความสองภาษา: เครื่องที่ตั้งภาษาไทยเห็นภาษาไทย นอกนั้นเห็นภาษาอังกฤษ */
final class L {
    private L() {}

    static String t(String th, String en) {
        return "th".equals(Locale.getDefault().getLanguage()) ? th : en;
    }
}
