package io.github.xarif09.droidweb.helper;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** กลับมาเชื่อมกับ PC เองหลังเปิดเครื่องใหม่ หรือหลังอัปเดตแอป (ถ้าเคยเชื่อมไว้แล้ว) ผู้ใช้ไม่ต้องเปิดแอปอีก */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent i) {
        String a = i.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(a) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)) return;
        if (!RelayService.configured(c)) return;
        try { RelayService.send(c, RelayService.ACTION_START); } catch (Exception ignored) {}
    }
}
