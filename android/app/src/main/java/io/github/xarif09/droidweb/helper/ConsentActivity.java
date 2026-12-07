package io.github.xarif09.droidweb.helper;

import android.app.Activity;
import android.content.Intent;
import android.media.projection.MediaProjectionManager;
import android.os.Bundle;

/** หน้าโปร่งใสที่เปิดหน้าต่างระบบ "เริ่มแชร์หน้าจอ" แล้วส่งผลให้ ScreenService */
public class ConsentActivity extends Activity {
    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        ScreenService.cancelAsk(this);
        if (ScreenService.active()) { finish(); return; }
        startActivityForResult(getSystemService(MediaProjectionManager.class).createScreenCaptureIntent(), 1);
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (result == RESULT_OK && data != null)
            startForegroundService(new Intent(this, ScreenService.class).putExtra("code", result).putExtra("data", data));
        else ScreenService.denied = true;
        finish();
    }
}
