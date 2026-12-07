package io.github.xarif09.droidweb.helper;

import android.view.View;
import android.view.WindowInsets;

final class Ui {
    private Ui() {}

    /** Android 15+ วาดแอปเต็มจอใต้แถบสถานะ/แถบนำทาง: เว้นขอบให้เนื้อหาไม่โดนบัง (รวมแป้นพิมพ์) */
    static void fit(View v) {
        v.setOnApplyWindowInsetsListener((view, insets) -> {
            android.graphics.Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(i.left, i.top, i.right, i.bottom);
            return WindowInsets.CONSUMED;
        });
    }
}
