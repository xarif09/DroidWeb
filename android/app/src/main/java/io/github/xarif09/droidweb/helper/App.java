package io.github.xarif09.droidweb.helper;

import android.app.Application;

/** โหลดภาษาที่เลือกไว้ก่อนส่วนอื่นของแอป (รวมบริการที่เริ่มเองหลังเปิดเครื่อง) */
public class App extends Application {
    @Override public void onCreate() { super.onCreate(); L.load(this); }
}
