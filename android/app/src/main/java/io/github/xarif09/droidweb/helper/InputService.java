package io.github.xarif09.droidweb.helper;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.content.Intent;
import android.graphics.Path;
import android.view.accessibility.AccessibilityEvent;

/** แตะ/ปัด/ปุ่มย้อนกลับ ตามคำสั่งจากหน้าเว็บ (ผู้ใช้เปิดใน "การช่วยเหลือการเข้าถึง" ครั้งเดียว) */
public class InputService extends AccessibilityService {
    static volatile InputService instance;

    @Override protected void onServiceConnected() { instance = this; }
    @Override public boolean onUnbind(Intent i) { instance = null; return super.onUnbind(i); }
    @Override public void onDestroy() { instance = null; super.onDestroy(); }
    @Override public void onAccessibilityEvent(AccessibilityEvent e) {}
    @Override public void onInterrupt() {}

    boolean gesture(float x1, float y1, float x2, float y2, long ms) {
        Path p = new Path();
        p.moveTo(Math.max(0, x1), Math.max(0, y1));
        if (x2 != x1 || y2 != y1) p.lineTo(Math.max(0, x2), Math.max(0, y2));
        GestureDescription g = new GestureDescription.Builder()
                .addStroke(new GestureDescription.StrokeDescription(p, 0, Math.max(1, Math.min(ms, 10000)))).build();
        return dispatchGesture(g, null, null);
    }

    boolean key(String k) {
        switch (k) {
            case "back": return performGlobalAction(GLOBAL_ACTION_BACK);
            case "home": return performGlobalAction(GLOBAL_ACTION_HOME);
            case "recents": return performGlobalAction(GLOBAL_ACTION_RECENTS);
            case "notifications": return performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS);
            case "lock": return performGlobalAction(GLOBAL_ACTION_LOCK_SCREEN);
            default: return false;
        }
    }
}
