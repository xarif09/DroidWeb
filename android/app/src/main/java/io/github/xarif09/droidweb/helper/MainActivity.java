package io.github.xarif09.droidweb.helper;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

/** หน้าจอเดียวของแอป: บอกขั้นตอน เริ่มการจับคู่ และแสดงผล */
public class MainActivity extends Activity implements PairService.Listener {
    private TextView status;
    private TextView address;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        int pad = dp(20);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(pad, pad, pad, pad);

        root.addView(text("DroidWeb Helper", 26, true));
        root.addView(text(L.t("เปิด ADB ผ่าน Wi-Fi ให้มือถือเครื่องนี้ โดยไม่ต้องใช้สายและไม่ต้องลงโปรแกรมบน PC เพื่อให้ DroidWeb บน PC เชื่อมต่อเข้ามาได้",
                "Turns on ADB over Wi-Fi for this phone without a cable or any PC program, so DroidWeb on the PC can connect."), 14, false));

        address = text("", 14, true);
        root.addView(address);
        status = text(PairService.getLastStatus(), 15, false);
        status.setPadding(0, dp(8), 0, dp(8));
        root.addView(status);

        root.addView(text(L.t("ครั้งแรก (จับคู่)", "First time (pair)"), 18, true));
        root.addView(text(L.t("1. กด “เริ่มจับคู่” ด้านล่าง แอปจะเปิดตัวเลือกสำหรับนักพัฒนาให้\n2. เปิดสวิตช์ “การแก้ไขข้อบกพร่องแบบไร้สาย” แล้วแตะเข้าไป\n3. แตะ “จับคู่อุปกรณ์ด้วยรหัสการจับคู่”\n4. ดึงแถบแจ้งเตือนลง แตะ “ใส่รหัส” ที่การแจ้งเตือนของแอปนี้ แล้วพิมพ์รหัส 6 หลัก",
                "1. Press “Start pairing” below; the app opens Developer options\n2. Turn on “Wireless debugging” and tap into it\n3. Tap “Pair device with pairing code”\n4. Pull down the notification shade, tap “Enter code” on this app's notification and type the 6-digit code"), 14, false));
        root.addView(button(L.t("เริ่มจับคู่", "Start pairing"), v -> startPairing()));

        root.addView(text(L.t("ครั้งถัดไป (เคยจับคู่แล้ว)", "Next times (already paired)"), 18, true));
        root.addView(text(L.t("เปิดสวิตช์ “การแก้ไขข้อบกพร่องแบบไร้สาย” ไว้ แล้วกดปุ่มนี้ ต้องกดใหม่ทุกครั้งหลังรีบูตมือถือ",
                "Keep “Wireless debugging” on and press this button. Press it again after every reboot."), 14, false));
        root.addView(button(L.t("เปิด ADB ผ่าน Wi-Fi (พอร์ต 5555)", "Enable ADB over Wi-Fi (port 5555)"), v -> { if (askNotifications()) PairService.send(this, PairService.ACTION_ENABLE); }));
        root.addView(button(L.t("เปิดตัวเลือกสำหรับนักพัฒนา", "Open Developer options"), v -> openDeveloperOptions()));

        root.addView(text(L.t("ถ้าการแจ้งเตือนไม่ขึ้น: ใส่รหัสตรงนี้แทนได้ (ต้องใช้โหมดแบ่งจอ เพราะหน้าจับคู่จะปิดเมื่อสลับแอป)",
                "If no notification appears: enter the code here instead (use split screen, because the pairing screen closes when you switch apps)"), 12, false));
        EditText code = new EditText(this);
        code.setHint(L.t("รหัส 6 หลัก", "6-digit code"));
        code.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
        root.addView(code);
        root.addView(button(L.t("จับคู่ด้วยรหัสนี้", "Pair with this code"), v -> {
            startService(new Intent(this, PairService.class).setAction(PairService.ACTION_REPLY).putExtra("code", code.getText().toString()));
        }));

        root.addView(text(L.t("ข้อควรรู้: เมื่อเปิดแล้ว อุปกรณ์อื่นใน Wi-Fi วงเดียวกันจะขอเชื่อมต่อ ADB ได้ (มือถือจะถามอนุญาตก่อนเสมอ) จึงควรใช้ในเครือข่ายที่ไว้ใจ พอร์ตจะปิดเองเมื่อรีบูตมือถือ",
                "Note: once on, other devices on the same Wi-Fi can ask to connect by ADB (the phone always asks first), so use it on trusted networks. The port closes when the phone reboots."), 12, false));

        ScrollView scroll = new ScrollView(this);
        scroll.addView(root);
        setContentView(scroll);
    }

    @Override
    protected void onResume() {
        super.onResume();
        PairService.setListener(this);
        status.setText(PairService.getLastStatus());
        String ip = PairService.wifiIp();
        address.setText(ip == null ? L.t("ยังไม่ได้ต่อ Wi-Fi", "Not connected to Wi-Fi") : L.t("IP ของเครื่องนี้: ", "This phone's IP: ") + ip);
    }

    @Override
    protected void onPause() {
        PairService.setListener(null);
        super.onPause();
    }

    @Override
    public void onStatus(String text, boolean done) {
        status.setText(text);
    }

    private void startPairing() {
        if (!askNotifications()) return;
        PairService.send(this, PairService.ACTION_PAIR);
        openDeveloperOptions();
    }

    /** Android 13+ ต้องขอสิทธิ์แสดงการแจ้งเตือนก่อน (ใช้รับรหัสจับคู่) */
    private boolean askNotifications() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
            Toast.makeText(this, L.t("อนุญาตการแจ้งเตือน แล้วกดปุ่มอีกครั้ง", "Allow notifications, then press the button again"), Toast.LENGTH_LONG).show();
            return false;
        }
        return true;
    }

    private void openDeveloperOptions() {
        try {
            startActivity(new Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (Exception e) {
            Toast.makeText(this, L.t("ยังไม่ได้เปิดตัวเลือกสำหรับนักพัฒนา: ไปที่ ตั้งค่า → เกี่ยวกับโทรศัพท์ แล้วแตะ “หมายเลขบิลด์” 7 ครั้ง",
                    "Developer options are off: go to Settings → About phone and tap “Build number” 7 times"), Toast.LENGTH_LONG).show();
            try { startActivity(new Intent(Settings.ACTION_DEVICE_INFO_SETTINGS)); } catch (Exception ignored) {}
        }
    }

    private TextView text(String s, int sp, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        if (bold) t.setTypeface(t.getTypeface(), android.graphics.Typeface.BOLD);
        t.setPadding(0, dp(bold ? 14 : 4), 0, dp(4));
        t.setTextIsSelectable(true);
        return t;
    }

    private Button button(String s, View.OnClickListener onClick) {
        Button b = new Button(this);
        b.setText(s);
        b.setAllCaps(false);
        b.setOnClickListener(onClick);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(6);
        b.setLayoutParams(lp);
        return b;
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
