package io.github.xarif09.droidweb.helper;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.os.Environment;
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
    private TextView relayHint;
    private Button relayButton;
    private Button filesButton;
    private Button touchButton;
    private Button forgetButton;
    private Button manageButton;
    private Button updateButton;
    private Button scanButton;
    private Button easyTab, advTab;
    private LinearLayout easy, adv;
    private boolean hasUpdate;
    private boolean asking;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        requestWindowFeature(android.view.Window.FEATURE_NO_TITLE);   // ไม่ใช้แถบหัวของระบบ: บน Android 15+ มันบังเนื้อหา
        super.onCreate(savedInstanceState);
        boolean fresh = savedInstanceState == null && Intent.ACTION_MAIN.equals(getIntent().getAction());
        int pad = dp(20);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(pad, pad, pad, pad);

        root.addView(text("DroidWeb Helper", 26, true));
        String ver = "";
        try { ver = getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception ignored) {}
        root.addView(text(L.t("เวอร์ชัน ", "Version ") + ver, 13, false));
        root.addView(text(L.t("ให้ PC ของคุณจัดการมือถือเครื่องนี้ผ่านหน้าเว็บ DroidWeb: ดูข้อมูลเครื่อง ไฟล์ และแอป",
                "Lets your PC manage this phone from the DroidWeb web page: device info, files and apps."), 14, false));

        updateButton = button(L.t("ตรวจหาอัปเดต", "Check for updates"), v -> {
            updateButton.setEnabled(false);
            if (hasUpdate) { Updater.install(this, (text, done) -> { updateButton.setText(text); if (done) updateButton.setEnabled(true); }); return; }
            updateButton.setText(L.t("กำลังตรวจ…", "Checking…"));
            Updater.check(this, latest -> { updateButton.setEnabled(true); showUpdate(latest, true); });
        });
        root.addView(updateButton);

        // ---------- ปุ่มสลับโหมด ----------
        LinearLayout tabs = new LinearLayout(this);
        tabs.setOrientation(LinearLayout.HORIZONTAL);
        tabs.setPadding(0, dp(10), 0, 0);
        easyTab = button("", v -> showMode(false));
        advTab = button("", v -> showMode(true));
        for (Button b : new Button[]{easyTab, advTab}) {
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1);
            b.setLayoutParams(lp);
            tabs.addView(b);
        }
        root.addView(tabs);
        easy = new LinearLayout(this);
        easy.setOrientation(LinearLayout.VERTICAL);
        root.addView(easy);

        relayStatus = text("", 17, true);
        easy.addView(relayStatus);
        relayHint = text("", 14, false);
        easy.addView(relayHint);
        scanButton = button("", v -> scanQr());
        easy.addView(scanButton);
        manageButton = button(L.t("เปิดหน้าจัดการ", "Open the manager"), v -> WebActivity.open(this));
        easy.addView(manageButton);
        filesButton = button(L.t("อนุญาตการเข้าถึงไฟล์", "Allow file access"), v -> openFilesAccess());
        easy.addView(filesButton);
        touchButton = button(L.t("อนุญาตให้ PC แตะหน้าจอ (ทำครั้งเดียว)", "Let the PC tap the screen (once)"), v -> {
            new AlertDialog.Builder(this).setTitle(L.t("อนุญาตให้ PC แตะหน้าจอ", "Let the PC tap the screen"))
                .setMessage(L.t("1. กด \"ไปที่การตั้งค่า\"\n2. แตะ \"แอปที่ติดตั้ง\" แล้วแตะ \"DroidWeb Helper\"\n3. เปิดสวิตช์ แล้วกด \"อนุญาต\"\n\nถ้าสวิตช์กดไม่ได้ (Samsung/Android 13 ขึ้นไป): ไปที่ การตั้งค่า > แอป > DroidWeb Helper > แตะ ⋮ มุมขวาบน > \"อนุญาตการตั้งค่าที่ถูกจำกัด\" แล้วกลับมาทำข้อ 1 ใหม่",
                    "1. Tap \"Open settings\"\n2. Tap \"Installed apps\" then \"DroidWeb Helper\"\n3. Turn it on and tap \"Allow\"\n\nIf the switch is greyed out (Android 13+): Settings > Apps > DroidWeb Helper > ⋮ > \"Allow restricted settings\", then try again"))
                .setPositiveButton(L.t("ไปที่การตั้งค่า", "Open settings"), (d, w) -> startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)))
                .setNegativeButton(L.t("ปิด", "Close"), null).show();
        });
        easy.addView(touchButton);
        relayButton = button("", v -> {
            if (RelayService.isRunning()) RelayService.send(this, RelayService.ACTION_STOP);
            else { askNotifications(); RelayService.send(this, RelayService.ACTION_START); }
        });
        easy.addView(relayButton);
        forgetButton = button(L.t("เลิกเชื่อมกับ PC นี้", "Unlink this PC"), v -> {
            if (RelayService.isRunning()) RelayService.send(this, RelayService.ACTION_STOP);
            RelayService.clear(this);
            showRelay();
        });
        easy.addView(forgetButton);

        // ---------- โหมดขั้นสูง (ADB) ซ่อนไว้จนกว่าจะกดเปิด ----------
        adv = new LinearLayout(this);
        adv.setOrientation(LinearLayout.VERTICAL);
        root.addView(adv);

        adv.addView(text(L.t("เปิด ADB ผ่าน Wi-Fi ให้เครื่องนี้โดยไม่ต้องใช้สาย สำหรับงานที่แอปทั่วไปทำไม่ได้ เช่น Logcat หรือดูหน้าจอ ต้องเปิดตัวเลือกสำหรับนักพัฒนา",
                "Turns on ADB over Wi-Fi without a cable, for things a normal app cannot do such as Logcat or screen view. Needs Developer options."), 14, false));
        address = text("", 14, true);
        adv.addView(address);
        status = text(PairService.getLastStatus(), 15, false);
        status.setPadding(0, dp(8), 0, dp(8));
        adv.addView(status);

        adv.addView(text(L.t("ครั้งแรก (จับคู่)", "First time (pair)"), 18, true));
        adv.addView(text(L.t("1. กด “เริ่มจับคู่” ด้านล่าง แอปจะเปิดตัวเลือกสำหรับนักพัฒนาให้\n2. เปิดสวิตช์ “การแก้ไขข้อบกพร่องแบบไร้สาย” แล้วแตะเข้าไป\n3. แตะ “จับคู่อุปกรณ์ด้วยรหัสการจับคู่”\n4. ดึงแถบแจ้งเตือนลง แตะ “ใส่รหัส” ที่การแจ้งเตือนของแอปนี้ แล้วพิมพ์รหัส 6 หลัก",
                "1. Press “Start pairing” below; the app opens Developer options\n2. Turn on “Wireless debugging” and tap into it\n3. Tap “Pair device with pairing code”\n4. Pull down the notification shade, tap “Enter code” on this app's notification and type the 6-digit code"), 14, false));
        adv.addView(button(L.t("เริ่มจับคู่", "Start pairing"), v -> startPairing()));

        adv.addView(text(L.t("ครั้งถัดไป (เคยจับคู่แล้ว)", "Next times (already paired)"), 18, true));
        adv.addView(text(L.t("เปิดสวิตช์ “การแก้ไขข้อบกพร่องแบบไร้สาย” ไว้ แล้วกดปุ่มนี้ ต้องกดใหม่ทุกครั้งหลังรีบูตมือถือ",
                "Keep “Wireless debugging” on and press this button. Press it again after every reboot."), 14, false));
        adv.addView(button(L.t("เปิด ADB ผ่าน Wi-Fi (พอร์ต 5555)", "Enable ADB over Wi-Fi (port 5555)"), v -> { if (!developerOptionsOn()) explainDeveloperOptions(); else if (askNotifications()) PairService.send(this, PairService.ACTION_ENABLE); }));
        adv.addView(button(L.t("เปิดตัวเลือกสำหรับนักพัฒนา", "Open Developer options"), v -> openDeveloperOptions()));

        adv.addView(text(L.t("ถ้าการแจ้งเตือนไม่ขึ้น: ใส่รหัสตรงนี้แทนได้ (ต้องใช้โหมดแบ่งจอ เพราะหน้าจับคู่จะปิดเมื่อสลับแอป)",
                "If no notification appears: enter the code here instead (use split screen, because the pairing screen closes when you switch apps)"), 12, false));
        EditText code = new EditText(this);
        code.setHint(L.t("รหัส 6 หลัก", "6-digit code"));
        code.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
        adv.addView(code);
        adv.addView(button(L.t("จับคู่ด้วยรหัสนี้", "Pair with this code"), v -> {
            startService(new Intent(this, PairService.class).setAction(PairService.ACTION_REPLY).putExtra("code", code.getText().toString()));
        }));

        adv.addView(text(L.t("ข้อควรรู้: เมื่อเปิดแล้ว อุปกรณ์อื่นใน Wi-Fi วงเดียวกันจะขอเชื่อมต่อ ADB ได้ (มือถือจะถามอนุญาตก่อนเสมอ) จึงควรใช้ในเครือข่ายที่ไว้ใจ พอร์ตจะปิดเองเมื่อรีบูตมือถือ",
                "Note: once on, other devices on the same Wi-Fi can ask to connect by ADB (the phone always asks first), so use it on trusted networks. The port closes when the phone reboots."), 12, false));

        adv.addView(button(L.t("← กลับโหมดปกติ", "← Back to normal mode"), v -> showMode(false)));
        ScrollView scroll = new ScrollView(this);
        scroll.addView(root);
        Ui.fit(scroll);
        setContentView(scroll);
        showMode(savedInstanceState != null && savedInstanceState.getBoolean("adv"));
        handleLink(getIntent());
        if (fresh && RelayService.configured(this)) {
            if (!RelayService.isRunning()) RelayService.send(this, RelayService.ACTION_START);
            WebActivity.open(this);
        }
    }

    /** สลับระหว่างโหมดปกติ (ผ่านแอป) กับโหมดขั้นสูง (ADB) */
    private void showMode(boolean advanced) {
        easy.setVisibility(advanced ? View.GONE : View.VISIBLE);
        adv.setVisibility(advanced ? View.VISIBLE : View.GONE);
        easyTab.setText((advanced ? "" : "● ") + L.t("โหมดปกติ", "Normal mode"));
        advTab.setText((advanced ? "● " : "") + L.t("โหมดขั้นสูง (ADB)", "Advanced (ADB)"));
        easyTab.setAlpha(advanced ? 0.6f : 1f);
        advTab.setAlpha(advanced ? 1f : 0.6f);
    }

    private void showUpdate(int latest, boolean asked) {
        hasUpdate = latest > Updater.current(this);
        if (hasUpdate) updateButton.setText(L.t("มีรุ่นใหม่ — กดเพื่ออัปเดต", "New version available — tap to update"));
        else if (asked) updateButton.setText(latest < 0 ? L.t("ตรวจไม่ได้ — ไม่มีอินเทอร์เน็ต กดเพื่อลองใหม่", "Could not check — no internet. Tap to retry")
                : L.t("เป็นรุ่นล่าสุดแล้ว — กดเพื่อตรวจอีกครั้ง", "Up to date — tap to check again"));
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putBoolean("adv", adv.getVisibility() == View.VISIBLE);
    }

    @Override
    public void onBackPressed() {
        if (adv.getVisibility() == View.VISIBLE) showMode(false); else super.onBackPressed();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleLink(intent);
    }

    /** ลิงก์ droidweb://relay จากหน้าเว็บหลังสแกน QR (มาทางปุ่ม "เปิดแอป" หรือคลิปบอร์ด): ถามยืนยันครั้งเดียว แล้วเริ่มทำงาน */
    private void handleLink(Intent intent) {
        Uri d = intent == null ? null : intent.getData();
        if (d == null) return;
        intent.setData(null);
        offer(d, true);
    }

    /** สแกน QR ที่หน้า DroidWeb บน PC แสดง (ลิงก์ ...#join=... หรือ droidweb://relay?...) ด้วยกล้อง ในตัวแอปเลย */
    private void scanQr() {
        try {
            com.google.mlkit.vision.codescanner.GmsBarcodeScanning.getClient(this).startScan()
                    .addOnSuccessListener(code -> {
                        Uri d = fromQr(code.getRawValue());
                        if (d == null) Toast.makeText(this, L.t("QR นี้ไม่ใช่ของ DroidWeb — สแกน QR ที่หน้า DroidWeb บน PC", "Not a DroidWeb QR — scan the one shown on the DroidWeb page on the PC"), Toast.LENGTH_LONG).show();
                        else offer(d, true);
                    })
                    .addOnFailureListener(e -> scanFailed());
        } catch (Throwable e) { scanFailed(); }
    }

    private void scanFailed() {
        Toast.makeText(this, L.t("เปิดตัวสแกนไม่ได้ — ใช้แอปกล้องของมือถือสแกน QR แทนได้", "Could not open the scanner — scan the QR with the phone's camera app instead"), Toast.LENGTH_LONG).show();
    }

    /** ข้อความใน QR -> droidweb://relay?u=..&r=.. */
    static Uri fromQr(String raw) {
        if (raw == null) return null;
        raw = raw.trim();
        if (raw.startsWith("droidweb://relay?")) return Uri.parse(raw);
        int i = raw.indexOf("#join=");
        if (i < 0) return null;
        try {
            String b = raw.substring(i + 6);
            int end = b.indexOf('&');
            if (end >= 0) b = b.substring(0, end);
            org.json.JSONObject j = new org.json.JSONObject(new String(android.util.Base64.decode(b, android.util.Base64.URL_SAFE), java.nio.charset.StandardCharsets.UTF_8));
            return new Uri.Builder().scheme("droidweb").authority("relay")
                    .appendQueryParameter("u", j.getString("u")).appendQueryParameter("r", j.getString("r")).build();
        } catch (Exception e) { return null; }
    }

    private boolean offer(Uri d, boolean complain) {
        if (d == null || !"droidweb".equals(d.getScheme()) || !"relay".equals(d.getHost())) return false;
        final String url = d.getQueryParameter("u"), room = d.getQueryParameter("r");
        if (url == null || room == null || !url.startsWith("https://") || !room.matches("[\\w-]{22}\\.[\\w-]{22}")) {
            if (complain) Toast.makeText(this, L.t("ลิงก์ไม่ถูกต้อง", "Invalid link"), Toast.LENGTH_LONG).show();
            return false;
        }
        if (asking) return true;
        asking = true;
        String host = Uri.parse(url).getHost();
        new AlertDialog.Builder(this)
                .setTitle(L.t("ให้ PC ของคุณจัดการมือถือเครื่องนี้?", "Let your PC manage this phone?"))
                .setMessage(L.t("PC ที่แสดง QR นี้จะดูข้อมูลเครื่อง ไฟล์ และแอปของเครื่องนี้ได้ ผ่านเซิร์ฟเวอร์:\n\n", "The PC that showed this QR will be able to see this phone's info, files and apps, through the server:\n\n")
                        + host + L.t("\n\nกดอนุญาตเฉพาะเมื่อ QR มาจาก PC ของคุณเอง", "\n\nAllow only if the QR came from your own PC"))
                .setPositiveButton(L.t("อนุญาต", "Allow"), (dlg, w) -> {
                    RelayService.save(this, url, room);
                    askNotifications();
                    RelayService.send(this, RelayService.ACTION_START);
                    showRelay();
                    if (!Environment.isExternalStorageManager()) openFilesAccess(); else WebActivity.open(this);
                })
                .setNegativeButton(L.t("ยกเลิก", "Cancel"), null)
                .setOnDismissListener(dlg -> asking = false)
                .show();
        return true;
    }

    /** แอปที่เพิ่งติดตั้ง: หน้าเว็บฝากลิงก์เชื่อมต่อไว้ในคลิปบอร์ด จึงเชื่อมได้โดยไม่ต้องกลับไปที่เบราว์เซอร์ */
    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (!hasFocus || RelayService.configured(this) || asking) return;
        try {
            ClipboardManager cm = getSystemService(ClipboardManager.class);
            ClipData clip = cm.getPrimaryClip();
            if (clip == null || clip.getItemCount() == 0) return;
            CharSequence t = clip.getItemAt(0).getText();
            if (t == null || !t.toString().startsWith("droidweb://relay?")) return;
            if (offer(Uri.parse(t.toString().trim()), false)) cm.clearPrimaryClip();
        } catch (Exception ignored) {}
    }

    /** หน้าตั้งค่า "เข้าถึงไฟล์ทั้งหมด" ของแอปนี้ (สวิตช์เดียว) */
    private void openFilesAccess() {
        Toast.makeText(this, L.t("เปิดสวิตช์อนุญาต แล้วกดย้อนกลับ", "Turn the switch on, then go back"), Toast.LENGTH_LONG).show();
        try {
            startActivity(new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:" + getPackageName())));
        } catch (Exception e) {
            try { startActivity(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)); } catch (Exception ignored) {}
        }
    }

    private void showRelay() {
        boolean cfg = RelayService.configured(this), on = RelayService.isRunning();
        boolean files = Environment.isExternalStorageManager();
        relayStatus.setText(!cfg ? L.t("ยังไม่ได้เชื่อมกับ PC", "Not linked to a PC yet")
                : on ? RelayService.getLastStatus() : L.t("หยุดอยู่", "Stopped"));
        relayHint.setText(!cfg ? L.t("บน PC เปิดหน้า DroidWeb แล้วกดปุ่ม “สแกน QR” ด้านล่าง ส่องไปที่ QR บนจอ PC",
                "On the PC open DroidWeb, then press “Scan QR” below and point at the QR on the PC screen")
                : (files ? "" : L.t("ยังดูไฟล์จาก PC ไม่ได้ จนกว่าจะอนุญาตการเข้าถึงไฟล์\n", "Files are not available to the PC until you allow file access\n")) + RelayService.host(this));
        filesButton.setVisibility(cfg && !files ? View.VISIBLE : View.GONE);
        touchButton.setVisibility(cfg && InputService.instance == null ? View.VISIBLE : View.GONE);
        scanButton.setText(cfg ? L.t("สแกน QR เพื่อจับคู่กับ PC เครื่องอื่น", "Scan a QR to pair with another PC") : L.t("สแกน QR เพื่อจับคู่กับ PC", "Scan QR to pair with the PC"));
        manageButton.setVisibility(cfg && on ? View.VISIBLE : View.GONE);
        relayButton.setVisibility(cfg ? View.VISIBLE : View.GONE);
        forgetButton.setVisibility(cfg ? View.VISIBLE : View.GONE);
        relayButton.setText(on ? L.t("หยุดชั่วคราว", "Pause") : L.t("เริ่มทำงาน", "Start"));
    }

    @Override
    public void onRelayStatus(String text) { showRelay(); }

    @Override
    protected void onResume() {
        super.onResume();
        PairService.setListener(this);
        RelayService.setListener(this);
        showRelay();
        Updater.check(this, latest -> showUpdate(latest, false));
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
