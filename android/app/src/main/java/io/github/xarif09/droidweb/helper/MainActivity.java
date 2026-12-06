package io.github.xarif09.droidweb.helper;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.net.Uri;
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
public class MainActivity extends Activity implements PairService.Listener, RelayService.Listener {
    private TextView status;
    private TextView address;
    private TextView relayStatus;
    private Button relayButton;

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
        root.addView(button(L.t("เปิด ADB ผ่าน Wi-Fi (พอร์ต 5555)", "Enable ADB over Wi-Fi (port 5555)"), v -> { if (!developerOptionsOn()) explainDeveloperOptions(); else if (askNotifications()) PairService.send(this, PairService.ACTION_ENABLE); }));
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

        root.addView(text(L.t("ผ่านอินเทอร์เน็ต (PC อยู่คนละเครือข่าย)", "Over the internet (PC on another network)"), 18, true));
        root.addView(text(L.t("บน PC เปิด DroidWeb หน้า Wi-Fi แล้วกด “แสดง QR สำหรับมือถือ” ในการ์ด “ผ่านอินเทอร์เน็ต” จากนั้นสแกนด้วยกล้องของเครื่องนี้ ต้องเปิด ADB ผ่าน Wi-Fi ด้วยปุ่มด้านบนไว้ก่อน",
                "On the PC open DroidWeb's Wi-Fi page and press “Show QR for the phone” in the “Over the internet” card, then scan it with this phone's camera. ADB over Wi-Fi must already be enabled with the button above."), 14, false));
        relayStatus = text("", 15, false);
        root.addView(relayStatus);
        relayButton = button("", v -> {
            if (RelayService.isRunning()) RelayService.send(this, RelayService.ACTION_STOP);
            else if (askNotifications()) RelayService.send(this, RelayService.ACTION_START);
        });
        root.addView(relayButton);
        root.addView(button(L.t("ลืม relay นี้", "Forget this relay"), v -> {
            if (RelayService.isRunning()) RelayService.send(this, RelayService.ACTION_STOP);
            RelayService.clear(this);
            showRelay();
        }));

        ScrollView scroll = new ScrollView(this);
        scroll.addView(root);
        setContentView(scroll);
        handleLink(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleLink(intent);
    }

    /** ลิงก์ droidweb://relay จากหน้าเว็บหลังสแกน QR: ถามยืนยันก่อน แล้วเริ่มต่อ relay */
    private void handleLink(Intent intent) {
        Uri d = intent == null ? null : intent.getData();
        if (d == null || !"droidweb".equals(d.getScheme()) || !"relay".equals(d.getHost())) return;
        intent.setData(null);
        final String url = d.getQueryParameter("u"), room = d.getQueryParameter("r");
        if (url == null || room == null || !url.startsWith("https://") || !room.matches("[\\w-]{22}\\.[\\w-]{22}")) {
            Toast.makeText(this, L.t("ลิงก์ไม่ถูกต้อง", "Invalid link"), Toast.LENGTH_LONG).show();
            return;
        }
        String host = Uri.parse(url).getHost();
        new AlertDialog.Builder(this)
                .setTitle(L.t("ให้ควบคุมเครื่องนี้ผ่านอินเทอร์เน็ต?", "Allow control of this phone over the internet?"))
                .setMessage(L.t("ผู้ที่ถือ QR นี้จะขอเชื่อมต่อ ADB กับเครื่องนี้ได้จากทุกที่ ผ่านเซิร์ฟเวอร์:\n\n", "Whoever holds this QR will be able to request an ADB connection to this phone from anywhere, through the server:\n\n")
                        + host + L.t("\n\nกดอนุญาตเฉพาะเมื่อ QR มาจาก PC ของคุณเอง", "\n\nAllow only if the QR came from your own PC"))
                .setPositiveButton(L.t("อนุญาต", "Allow"), (dlg, w) -> {
                    RelayService.save(this, url, room);
                    if (askNotifications()) RelayService.send(this, RelayService.ACTION_START);
                    showRelay();
                })
                .setNegativeButton(L.t("ยกเลิก", "Cancel"), null)
                .show();
    }

    private void showRelay() {
        boolean cfg = RelayService.configured(this), on = RelayService.isRunning();
        relayStatus.setText(!cfg ? L.t("ยังไม่ได้สแกน QR จาก PC", "No QR scanned from the PC yet")
                : (on ? RelayService.getLastStatus() : L.t("หยุดอยู่", "Stopped")) + "\n" + RelayService.host(this));
        relayButton.setEnabled(cfg);
        relayButton.setText(on ? L.t("หยุดการใช้งานผ่านอินเทอร์เน็ต", "Stop internet access") : L.t("เริ่มการใช้งานผ่านอินเทอร์เน็ต", "Start internet access"));
    }

    @Override
    public void onRelayStatus(String text) { showRelay(); }

    @Override
    protected void onResume() {
        super.onResume();
        PairService.setListener(this);
        RelayService.setListener(this);
        showRelay();
        status.setText(PairService.getLastStatus());
        String ip = PairService.wifiIp();
        address.setText(ip == null ? L.t("ยังไม่ได้ต่อ Wi-Fi", "Not connected to Wi-Fi") : L.t("IP ของเครื่องนี้: ", "This phone's IP: ") + ip);
    }

    @Override
    protected void onPause() {
        PairService.setListener(null);
        RelayService.setListener(null);
        super.onPause();
    }

    @Override
    public void onStatus(String text, boolean done) {
        status.setText(text);
    }

    private void startPairing() {
        if (!developerOptionsOn()) { explainDeveloperOptions(); return; }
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

    /** ตัวเลือกสำหรับนักพัฒนาถูกเปิดไว้แล้วหรือยัง (ถ้ายัง ระบบจะไม่ยอมเปิดหน้านั้นให้) */
    private boolean developerOptionsOn() {
        return Settings.Global.getInt(getContentResolver(), Settings.Global.DEVELOPMENT_SETTINGS_ENABLED, 0) != 0;
    }

    private void openDeveloperOptions() {
        if (!developerOptionsOn()) { explainDeveloperOptions(); return; }
        try {
            // พาไปที่แถว "การแก้ไขข้อบกพร่องแบบไร้สาย" (เครื่องที่ไม่รองรับจะเปิดหน้าตามปกติ)
            Bundle args = new Bundle();
            args.putString(":settings:fragment_args_key", "toggle_adb_wireless");
            startActivity(new Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS)
                    .putExtra(":settings:fragment_args_key", "toggle_adb_wireless")
                    .putExtra(":settings:show_fragment_args", args)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (Exception e) {
            explainDeveloperOptions();
        }
    }

    /** เครื่องนี้ยังไม่ได้เปิดตัวเลือกสำหรับนักพัฒนา: บอกวิธีเปิด แล้วพาไปหน้าเกี่ยวกับโทรศัพท์ */
    private void explainDeveloperOptions() {
        String msg = L.t("มือถือเครื่องนี้ยังไม่ได้เปิด “ตัวเลือกสำหรับนักพัฒนา” ต้องเปิดก่อนหนึ่งครั้ง:\n\n1. กด “ไปที่เกี่ยวกับโทรศัพท์”\n2. แตะ “ข้อมูลซอฟต์แวร์” (Samsung) — ยี่ห้ออื่นข้ามข้อนี้\n3. แตะ “หมายเลขบิวด์” ติดกัน 7 ครั้ง แล้วใส่รหัสล็อกหน้าจอ\n4. กลับมาที่แอปนี้ แล้วกด “เริ่มจับคู่” อีกครั้ง",
                "Developer options are not turned on for this phone yet. Turn them on once:\n\n1. The app has opened the page with “Build number” (if not: Settings → About phone → Software information)\n2. Tap “Software information” (Samsung) — skip on other brands\n3. Tap “Build number” 7 times in a row, then enter your screen lock\n4. Come back to this app and press “Start pairing” again");
        status.setText(msg);
        Toast.makeText(this, L.t("แตะ “หมายเลขบิวด์” 7 ครั้ง แล้วกลับมาที่แอป DroidWeb Helper", "Tap “Build number” 7 times, then come back to DroidWeb Helper"), Toast.LENGTH_LONG).show();
        openBuildNumberPage();
    }

    /** พาไปหน้าที่มี "หมายเลขบิวด์" ให้ใกล้ที่สุดเท่าที่เครื่องยอม (Android ไม่ให้แอปเปิดตัวเลือกนักพัฒนาแทนผู้ใช้) */
    private void openBuildNumberPage() {
        Bundle args = new Bundle();
        args.putString(":settings:fragment_args_key", "build_number");
        Intent[] tries = {
                // Samsung: หน้า "ข้อมูลซอฟต์แวร์" ซึ่งมีหมายเลขบิวด์อยู่ในนั้น
                new Intent().setClassName("com.android.settings", "com.android.settings.Settings$SoftwareInfoSettingsActivity"),
                new Intent(Settings.ACTION_DEVICE_INFO_SETTINGS)
                        .putExtra(":settings:fragment_args_key", "build_number")
                        .putExtra(":settings:show_fragment_args", args),
                new Intent(Settings.ACTION_SETTINGS),
        };
        for (Intent i : tries) {
            try { startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); return; } catch (Exception ignored) {}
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
