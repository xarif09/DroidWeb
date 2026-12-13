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

/** หน้าจับคู่และตั้งค่าของแอป แบ่งเป็นหมวด: จับคู่ / สิทธิ์ / ภาษา / เกี่ยวกับแอป / ขั้นสูง (ADB) */
public class MainActivity extends Activity implements PairService.Listener, RelayService.Listener {
    /** หน้าจัดการ (WebActivity) ขอให้เปิดตัวสแกนทันทีที่กลับมาหน้านี้ */
    static boolean pendingScan;
    /** มาจากหน้าจัดการ: ปุ่มย้อนกลับของเครื่องพากลับไปหน้าจัดการ */
    static boolean fromManager;

    private Ui ui;
    private TextView title, status, address, relayStatus, relayHint;
    private Button backButton, scanFirst, scanAgain, manageButton, relayButton, forgetButton, updateButton;
    private Ui.Row filesRow, touchRow, notifyRow, batteryRow;
    private TextView permNote;
    private LinearLayout home, adv;
    private ScrollView scroll;
    private boolean hasUpdate, asking, scanFromManager, notifyAsked;
    private android.widget.Switch adbSwitch;
    private TextView adbNote;
    /** สวิตช์ ADB: สั่งงานผ่าน PairService (เปิด Wireless debugging เอง ต่อ adbd แล้วเปิด/ปิดพอร์ต 5555) */
    private final android.widget.CompoundButton.OnCheckedChangeListener adbToggle = (b, on) -> {
        if (!askNotifications()) { showAdb(); return; }
        adbSwitch.setEnabled(false);
        adbNote.setText(on ? L.t("กำลังเปิด…", "Turning on…") : L.t("กำลังปิด…", "Turning off…"));
        PairService.send(this, on ? PairService.ACTION_ENABLE : PairService.ACTION_DISABLE);
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        requestWindowFeature(android.view.Window.FEATURE_NO_TITLE);   // ไม่ใช้แถบหัวของระบบ: บน Android 15+ มันบังเนื้อหา
        super.onCreate(savedInstanceState);
        if (!PairService.busy) Adb.restore(this);
        boolean fresh = savedInstanceState == null && Intent.ACTION_MAIN.equals(getIntent().getAction());
        ui = new Ui(this);

        title = ui.text("", 19, true);
        backButton = ui.back(v -> { if (adv.getVisibility() == View.VISIBLE) showMode(false); else WebActivity.open(this); });
        LinearLayout page = column();
        page.setBackgroundColor(ui.surface);
        page.addView(ui.bar(backButton, title));
        LinearLayout root = column();
        root.setPadding(ui.dp(14), ui.dp(6), ui.dp(14), ui.dp(24));
        home = column();
        adv = column();
        root.addView(home);
        root.addView(adv);

        // ---------- 1. จับคู่ ----------
        LinearLayout pair = ui.card(L.t("จับคู่กับ PC", "Pair with a PC"), null);
        relayStatus = ui.text("", 18, true);
        pair.addView(relayStatus);
        relayHint = ui.note("");
        pair.addView(relayHint);
        scanFirst = ui.primary(L.t("สแกน QR เพื่อจับคู่", "Scan QR to pair"), v -> scanQr());
        pair.addView(scanFirst);
        manageButton = ui.primary(L.t("เปิดหน้าจัดการ", "Open the manager"), v -> WebActivity.open(this));
        pair.addView(manageButton);
        scanAgain = ui.tonal(L.t("สแกน QR จับคู่ PC เครื่องอื่น", "Scan QR to pair another PC"), v -> scanQr());
        pair.addView(scanAgain);
        relayButton = ui.plain("", v -> {
            if (RelayService.isRunning()) RelayService.send(this, RelayService.ACTION_STOP);
            else RelayService.send(this, RelayService.ACTION_START);
        });
        forgetButton = ui.risky(L.t("เลิกจับคู่", "Unpair"), v -> new AlertDialog.Builder(this)
                .setTitle(L.t("เลิกจับคู่กับ PC นี้?", "Unpair from this PC?"))
                .setMessage(L.t("PC จะเข้าถึงมือถือเครื่องนี้ไม่ได้อีก จนกว่าจะสแกน QR ใหม่", "The PC loses access to this phone until you scan a QR again"))
                .setPositiveButton(L.t("เลิกจับคู่", "Unpair"), (d, w) -> {
                    if (RelayService.isRunning()) RelayService.send(this, RelayService.ACTION_STOP);
                    RelayService.clear(this);
                    showRelay();
                })
                .setNegativeButton(L.t("ยกเลิก", "Cancel"), null).show());
        pair.addView(pairOf(relayButton, forgetButton));
        home.addView(pair);

        // ---------- 2. สิทธิ์ ----------
        LinearLayout perm = ui.card(L.t("สิทธิ์ของแอป", "Permissions"), null);
        permNote = ui.note("");
        perm.addView(permNote);
        filesRow = ui.new Row(L.t("ไฟล์", "Files"), L.t("ให้ PC ดูและจัดการไฟล์ในเครื่อง", "Lets the PC browse and manage files"),
                v -> { if (direct(filesRow, "appops set " + Adb.PKG + " MANAGE_EXTERNAL_STORAGE allow")) return; openFilesAccess(); },
                v -> { if (direct(filesRow, "appops set " + Adb.PKG + " MANAGE_EXTERNAL_STORAGE default")) return; openFilesAccess(); });
        touchRow = ui.new Row(L.t("แตะหน้าจอ", "Screen touch"), L.t("ให้ PC แตะและปัดขณะดูหน้าจอ", "Lets the PC tap and swipe while viewing the screen"),
                v -> {
                    if (!Adb.canSwitch(this)) { explainTouch(); return; }
                    touchRow.busy();
                    try { Adb.setTouch(this, true); } catch (Throwable e) { explainTouch(); }
                    touchRow.view.postDelayed(this::showRelay, 1200);
                    touchRow.view.postDelayed(this::showRelay, 3500);
                },
                v -> {   // บริการปิดตัวเองได้เสมอ ไม่ต้องใช้สิทธิ์พิเศษ
                    touchRow.busy();
                    InputService s = InputService.instance;
                    if (s != null) s.disableSelf();
                    touchRow.view.postDelayed(this::showRelay, 800);
                });
        notifyRow = ui.new Row(L.t("การแจ้งเตือน", "Notifications"), L.t("แสดงสถานะขณะทำงานเบื้องหลัง", "Shows status while running in the background"),
                v -> { if (Build.VERSION.SDK_INT >= 33 && direct(notifyRow, "pm grant " + Adb.PKG + " android.permission.POST_NOTIFICATIONS")) return; grantNotifications(); },
                v -> openNotifications());   // ถอนสิทธิ์นี้ด้วยคำสั่งจะทำให้ระบบปิดแอป จึงพาไปที่สวิตช์ของระบบแทน
        batteryRow = ui.new Row(L.t("ทำงานเบื้องหลัง", "Background use"), L.t("ไม่ให้ระบบประหยัดแบตปิดแอป PC จึงต่อได้ตลอด", "Keeps battery saving from stopping the app, so the PC can always connect"),
                v -> {
                    if (direct(batteryRow, "dumpsys deviceidle whitelist +" + Adb.PKG)) return;
                    try { startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()))); } catch (Exception ignored) {}
                },
                v -> {
                    if (direct(batteryRow, "dumpsys deviceidle whitelist -" + Adb.PKG)) return;
                    try { startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)); } catch (Exception ignored) {}
                });
        perm.addView(filesRow.view);
        perm.addView(touchRow.view);
        perm.addView(notifyRow.view);
        perm.addView(batteryRow.view);
        home.addView(perm);

        // ---------- 3. ภาษา ---------- (หัวข้อสองภาษาเสมอ คนที่อ่านอีกภาษาไม่ออกจึงยังหาเจอ)
        LinearLayout language = ui.card("ภาษา / Language", null);
        language.addView(pairOf(languageButton("ไทย", "th"), languageButton("English", "en")));
        home.addView(language);

        // ---------- 4. เกี่ยวกับแอป ----------
        String ver = "";
        try { ver = getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception ignored) {}
        LinearLayout about = ui.card(L.t("เกี่ยวกับแอป", "About"), null);
        about.addView(ui.text("DroidWeb Helper " + ver, 15, false));
        updateButton = ui.plain(L.t("ตรวจหาอัปเดต", "Check for updates"), v -> {
            updateButton.setEnabled(false);
            if (hasUpdate) { Updater.install(this, (text, done) -> { updateButton.setText(text); if (done) updateButton.setEnabled(true); }); return; }
            updateButton.setText(L.t("กำลังตรวจ…", "Checking…"));
            Updater.check(this, latest -> { updateButton.setEnabled(true); showUpdate(latest, true); });
        });
        about.addView(updateButton);
        home.addView(about);

        // ---------- 5. ขั้นสูง ----------
        LinearLayout more = ui.card(L.t("ขั้นสูง", "Advanced"),
                L.t("สำหรับนักพัฒนา: เปิด ADB ผ่าน Wi-Fi โดยไม่ใช้สาย การใช้งานทั่วไปไม่ต้องใช้", "For developers: turn on ADB over Wi-Fi without a cable. Not needed for normal use."));
        adbSwitch = new android.widget.Switch(this);
        adbSwitch.setText(L.t("ADB ผ่าน Wi-Fi", "ADB over Wi-Fi"));
        adbSwitch.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 16);
        adbSwitch.setTextColor(ui.text);
        adbSwitch.setPadding(0, ui.dp(10), 0, ui.dp(2));
        adbSwitch.setOnCheckedChangeListener(adbToggle);
        more.addView(adbSwitch);
        adbNote = ui.note("");
        more.addView(adbNote);
        more.addView(ui.plain(L.t("จับคู่ครั้งแรก และรายละเอียด", "First-time pairing and details"), v -> showMode(true)));
        home.addView(more);

        // ---------- หน้า ADB ผ่าน Wi-Fi ----------
        LinearLayout st = ui.card(L.t("สถานะ", "Status"), null);
        address = ui.text("", 15, true);
        st.addView(address);
        status = ui.text(PairService.getLastStatus(), 14, false);
        status.setTextIsSelectable(true);
        st.addView(status);
        adv.addView(st);

        LinearLayout first = ui.card(L.t("ครั้งแรก: จับคู่", "First time: pair"), null);
        first.addView(ui.text(L.t("1. กด “เริ่มจับคู่” แอปจะเปิดตัวเลือกสำหรับนักพัฒนาให้\n2. เปิดสวิตช์ “การแก้ไขข้อบกพร่องแบบไร้สาย” แล้วแตะเข้าไป\n3. แตะ “จับคู่อุปกรณ์ด้วยรหัสการจับคู่”\n4. ดึงแถบแจ้งเตือนลง แตะ “ใส่รหัส” ที่การแจ้งเตือนของแอปนี้ แล้วพิมพ์รหัส 6 หลัก",
                "1. Press “Start pairing”; the app opens Developer options\n2. Turn on “Wireless debugging” and tap into it\n3. Tap “Pair device with pairing code”\n4. Pull down the notification shade, tap “Enter code” on this app's notification and type the 6-digit code"), 14, false));
        first.addView(ui.primary(L.t("เริ่มจับคู่", "Start pairing"), v -> startPairing()));
        adv.addView(first);

        LinearLayout next = ui.card(L.t("ครั้งถัดไป", "Next times"),
                L.t("เปิด “การแก้ไขข้อบกพร่องแบบไร้สาย” ไว้ แล้วกดปุ่มนี้ ต้องกดใหม่หลังรีบูตทุกครั้ง", "Keep “Wireless debugging” on and press this button. Press it again after every reboot."));
        next.addView(ui.tonal(L.t("เปิด ADB ผ่าน Wi-Fi (พอร์ต 5555)", "Enable ADB over Wi-Fi (port 5555)"), v -> { if (!developerOptionsOn()) explainDeveloperOptions(); else if (askNotifications()) PairService.send(this, PairService.ACTION_ENABLE); }));
        next.addView(ui.plain(L.t("เปิดตัวเลือกสำหรับนักพัฒนา", "Open Developer options"), v -> openDeveloperOptions()));
        adv.addView(next);

        LinearLayout manual = ui.card(L.t("ถ้าการแจ้งเตือนไม่ขึ้น", "If no notification appears"),
                L.t("ใส่รหัสตรงนี้แทน โดยใช้โหมดแบ่งจอ เพราะหน้าจับคู่จะปิดเมื่อสลับแอป", "Enter the code here instead, using split screen, because the pairing screen closes when you switch apps."));
        EditText code = new EditText(this);
        code.setHint(L.t("รหัส 6 หลัก", "6-digit code"));
        code.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
        manual.addView(code);
        manual.addView(ui.plain(L.t("จับคู่ด้วยรหัสนี้", "Pair with this code"), v ->
                startService(new Intent(this, PairService.class).setAction(PairService.ACTION_REPLY).putExtra("code", code.getText().toString()))));
        adv.addView(manual);

        // ทุกอย่างที่ Android ไม่ยอมให้แอปสั่งเอง: ปุ่มพาไปหน้านั้นตรง ๆ
        LinearLayout links = ui.card(L.t("ทางลัดไปการตั้งค่า Android", "Shortcuts to Android settings"),
                L.t("สำหรับส่วนที่ Android ให้ผู้ใช้กดเองเท่านั้น", "For the parts Android only lets you change yourself"));
        links.addView(ui.plain(L.t("การแก้ไขข้อบกพร่องแบบไร้สาย", "Wireless debugging"), v -> openDeveloperOptions()));
        links.addView(ui.plain(L.t("หมายเลขบิวด์ (เปิดตัวเลือกสำหรับนักพัฒนา)", "Build number (turn on Developer options)"), v -> openBuildNumberPage()));
        links.addView(ui.plain("Wi-Fi", v -> open(new Intent(Settings.ACTION_WIFI_SETTINGS))));
        links.addView(ui.plain(L.t("การช่วยเหลือพิเศษ (แตะหน้าจอ)", "Accessibility (screen touch)"), v -> open(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))));
        links.addView(ui.plain(L.t("ข้อมูลแอปนี้ (สิทธิ์ แบตเตอรี่ การตั้งค่าที่ถูกจำกัด)", "This app's info (permissions, battery, restricted settings)"), v -> openAppInfo()));
        links.addView(ui.plain(L.t("อนุญาตให้ติดตั้งอัปเดตของแอป", "Allow installing app updates"), v -> open(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())))));
        adv.addView(links);
        adv.addView(ui.note(L.t("เมื่อเปิดแล้ว อุปกรณ์อื่นใน Wi-Fi วงเดียวกันจะขอเชื่อมต่อ ADB ได้ (มือถือถามอนุญาตก่อนเสมอ) จึงควรใช้ในเครือข่ายที่ไว้ใจ พอร์ตปิดเองเมื่อรีบูต",
                "Once on, other devices on the same Wi-Fi can ask to connect by ADB (the phone always asks first), so use it on trusted networks. The port closes on reboot.")));

        scroll = new ScrollView(this);
        scroll.addView(root);
        page.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        Ui.fit(page);
        setContentView(page);
        showMode(savedInstanceState != null && savedInstanceState.getBoolean("adv"));
        if (savedInstanceState != null) { final int y = savedInstanceState.getInt("y"); scroll.post(() -> scroll.scrollTo(0, y)); }
        handleLink(getIntent());
        if (fresh && RelayService.configured(this)) {
            if (!RelayService.isRunning()) RelayService.send(this, RelayService.ACTION_START);
            fromManager = true;
            WebActivity.open(this);
        }
    }

    /** เปลี่ยนแล้วมีผลทันทีทั้งหน้านี้ หน้าจัดการ และการแจ้งเตือน */
    private Button languageButton(String name, String lang) {
        boolean on = lang.equals(L.lang());
        Button b = on ? ui.tonal("✓ " + name, null) : ui.plain(name, v -> {
            L.choose(this, lang);
            PairService.forgetStatus();
            if (RelayService.isRunning()) RelayService.send(this, RelayService.ACTION_START);   // วาดการแจ้งเตือนใหม่ ไม่ได้ต่อใหม่
            recreate();
        });
        b.setSelected(on);
        return b;
    }

    private LinearLayout column() {
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        return l;
    }

    /** ปุ่มสองปุ่มเคียงกัน กว้างเท่ากัน */
    private LinearLayout pairOf(Button a, Button b) {
        LinearLayout row = new LinearLayout(this);
        for (Button x : new Button[]{a, b}) {
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1);
            lp.topMargin = ui.dp(8);
            if (x == b) lp.leftMargin = ui.dp(8);
            row.addView(x, lp);
        }
        return row;
    }

    /** สลับระหว่างหน้าหลัก (จับคู่และตั้งค่า) กับหน้า ADB ผ่าน Wi-Fi */
    private void showMode(boolean advanced) {
        home.setVisibility(advanced ? View.GONE : View.VISIBLE);
        adv.setVisibility(advanced ? View.VISIBLE : View.GONE);
        showBar();
    }

    private void showBar() {
        boolean advanced = adv.getVisibility() == View.VISIBLE;
        boolean manager = RelayService.configured(this) && RelayService.isRunning();
        title.setText(advanced ? L.t("ADB ผ่าน Wi-Fi", "ADB over Wi-Fi") : manager ? L.t("จับคู่และตั้งค่า", "Pairing & settings") : "DroidWeb Helper");
        backButton.setVisibility(advanced || manager ? View.VISIBLE : View.GONE);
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
        out.putInt("y", scroll.getScrollY());
    }

    @Override
    public void onBackPressed() {
        if (adv.getVisibility() == View.VISIBLE) { showMode(false); return; }
        if (fromManager && RelayService.configured(this) && RelayService.isRunning()) { WebActivity.open(this); return; }
        super.onBackPressed();
    }

    /** สั่งระบบโดยตรงผ่าน ADB ของแอปเอง (ได้เมื่อจับคู่แล้ว) — คืน false ถ้ายังทำไม่ได้ ให้ผู้เรียกพาไปหน้าตั้งค่าแทน */
    private boolean direct(Ui.Row row, String... cmds) {
        if (!Adb.canSwitch(this)) return false;
        row.busy();
        PairService.shell(this, cmds);
        return true;
    }

    private void explainTouch() {
        new AlertDialog.Builder(this).setTitle(L.t("อนุญาตให้ PC แตะหน้าจอ", "Let the PC tap the screen"))
                .setMessage(L.t("สิทธิ์นี้คือ \"การช่วยเหลือพิเศษ\" ของ Android ซึ่งแอปเปิดเองไม่ได้\n\n"
                                + "1. กด \"เปิดสวิตช์\" จะไปที่หน้า DroidWeb Helper ในการช่วยเหลือพิเศษ\n"
                                + "2. เปิดสวิตช์ แล้วกด \"อนุญาต\"\n\n"
                                + "ถ้าสวิตช์เป็นสีเทาหรือขึ้นว่า \"การตั้งค่าที่ถูกจำกัด\": กด \"ข้อมูลแอป\" > แตะ ⋮ มุมขวาบน > \"อนุญาตการตั้งค่าที่ถูกจำกัด\" แล้วกลับมาทำข้อ 1 ใหม่ (เมนู ⋮ นี้จะขึ้นหลังจากลองเปิดสวิตช์ไม่ได้มาแล้วหนึ่งครั้ง)\n\n"
                                + "หรือจับคู่ ADB หนึ่งครั้ง (การ์ด \"ขั้นสูง\") แล้วปุ่มอนุญาตจะเปิดให้เองโดยไม่ต้องทำขั้นตอนนี้",
                        "This is Android's \"Accessibility\" permission, which apps cannot turn on themselves.\n\n"
                                + "1. Tap \"Open switch\" to go to DroidWeb Helper under Accessibility\n"
                                + "2. Turn it on and tap \"Allow\"\n\n"
                                + "If the switch is grey or says \"Restricted setting\": tap \"App info\" > ⋮ at the top right > \"Allow restricted settings\", then do step 1 again (the ⋮ item only appears after one failed try)\n\n"
                                + "Or pair ADB once (the \"Advanced\" card) and the Allow button will do it for you"))
                .setPositiveButton(L.t("เปิดสวิตช์", "Open switch"), (d, w) -> openTouchSwitch())
                .setNeutralButton(L.t("ข้อมูลแอป", "App info"), (d, w) -> openAppInfo())
                .setNegativeButton(L.t("ปิด", "Close"), null).show();
    }

    /** หน้าสวิตช์ของบริการนี้ในการช่วยเหลือพิเศษโดยตรง (ถ้าเครื่องไม่รองรับ เปิดหน้ารวมแทน) */
    private void openTouchSwitch() {
        String me = new android.content.ComponentName(this, InputService.class).flattenToString();
        try {
            startActivity(new Intent("android.settings.ACCESSIBILITY_DETAILS_SETTINGS").putExtra(Intent.EXTRA_COMPONENT_NAME, me));
        } catch (Exception e) {
            open(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS));
        }
    }

    private void open(Intent i) {
        try { startActivity(i); } catch (Exception e) { try { startActivity(new Intent(Settings.ACTION_SETTINGS)); } catch (Exception ignored) {} }
    }

    private void openAppInfo() { open(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()))); }

    private void openNotifications() { open(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName())); }

    private boolean notificationsOn() {
        return getSystemService(android.app.NotificationManager.class).areNotificationsEnabled();
    }

    /** ขอสิทธิ์แจ้งเตือน: ครั้งแรกถามด้วยหน้าต่างของระบบ ถ้าเคยปฏิเสธแล้วพาไปหน้าตั้งค่าของแอป */
    private void grantNotifications() {
        if (Build.VERSION.SDK_INT >= 33 && !notifyAsked && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            notifyAsked = true;
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
            return;
        }
        openNotifications();
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        showRelay();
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
        if ("https".equals(d.getScheme())) d = fromQr(d.toString());   // เปิดจาก QR โดยตรง (App Link)
        offer(d, true);
    }

    /** สแกน QR ที่หน้า DroidWeb บน PC แสดง (ลิงก์ ...#join=... หรือ droidweb://relay?...) ด้วยกล้อง ในตัวแอปเลย */
    private void scanQr() {
        try {
            com.google.mlkit.vision.codescanner.GmsBarcodeScanning.getClient(this).startScan()
                    .addOnSuccessListener(code -> {
                        Uri d = fromQr(code.getRawValue());
                        if (d == null) { Toast.makeText(this, L.t("QR นี้ไม่ใช่ของ DroidWeb — สแกน QR ที่หน้า DroidWeb บน PC", "Not a DroidWeb QR — scan the one shown on the DroidWeb page on the PC"), Toast.LENGTH_LONG).show(); scanDone(); }
                        else if (!offer(d, true)) scanDone();
                    })
                    .addOnCanceledListener(this::scanDone)
                    .addOnFailureListener(e -> scanFailed());
        } catch (Throwable e) { scanFailed(); }
    }

    private void scanFailed() {
        Toast.makeText(this, L.t("เปิดตัวสแกนไม่ได้ — ใช้แอปกล้องของมือถือสแกน QR แทนได้", "Could not open the scanner — scan the QR with the phone's camera app instead"), Toast.LENGTH_LONG).show();
        scanDone();
    }

    /** สแกนจบโดยไม่ได้จับคู่ใหม่: ถ้ากดสแกนมาจากหน้าจัดการ ก็กลับไปหน้าจัดการ */
    private void scanDone() {
        if (!scanFromManager) return;
        scanFromManager = false;
        if (RelayService.configured(this) && RelayService.isRunning()) WebActivity.open(this);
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
        final boolean replace = RelayService.configured(this) && !(url.equals(RelayService.url(this)) && room.equals(RelayService.room(this)));
        final boolean[] allowed = {false};
        new AlertDialog.Builder(this)
                .setTitle(L.t("ให้ PC ของคุณจัดการมือถือเครื่องนี้?", "Let your PC manage this phone?"))
                .setMessage(L.t("PC ที่แสดง QR นี้จะดูข้อมูลเครื่อง ไฟล์ และแอปของเครื่องนี้ได้ ผ่านเซิร์ฟเวอร์:\n\n", "The PC that showed this QR will be able to see this phone's info, files and apps, through the server:\n\n")
                        + host + L.t("\n\nกดอนุญาตเฉพาะเมื่อ QR มาจาก PC ของคุณเอง", "\n\nAllow only if the QR came from your own PC")
                        + (replace ? L.t("\n\nการจับคู่เดิมจะถูกแทนที่", "\n\nThis replaces the current pairing") : ""))
                .setPositiveButton(L.t("อนุญาต", "Allow"), (dlg, w) -> {
                    allowed[0] = true;
                    scanFromManager = false;
                    // จับคู่ใหม่ขณะทำงานอยู่: หยุดก่อน เพื่อให้ต่อใหม่ด้วยห้องใหม่
                    if (replace && RelayService.isRunning()) RelayService.send(this, RelayService.ACTION_STOP);
                    RelayService.save(this, url, room);
                    askNotifications();
                    RelayService.send(this, RelayService.ACTION_START);
                    showRelay();
                    fromManager = true;
                    if (!Environment.isExternalStorageManager()) openFilesAccess(); else WebActivity.open(this);
                })
                .setNegativeButton(L.t("ยกเลิก", "Cancel"), null)
                .setOnDismissListener(dlg -> { asking = false; if (!allowed[0]) scanDone(); })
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
        relayStatus.setText(!cfg ? L.t("ยังไม่ได้จับคู่", "Not paired yet")
                : on ? RelayService.getLastStatus() : L.t("หยุดชั่วคราว", "Paused"));
        relayHint.setText(!cfg ? L.t("เปิดหน้า DroidWeb บน PC แล้วสแกน QR ที่แสดงบนจอ", "Open DroidWeb on the PC, then scan the QR shown on its screen")
                : L.t("ผ่านเซิร์ฟเวอร์ ", "Through ") + RelayService.host(this));
        scanFirst.setVisibility(cfg ? View.GONE : View.VISIBLE);
        scanAgain.setVisibility(cfg ? View.VISIBLE : View.GONE);
        manageButton.setVisibility(cfg && on ? View.VISIBLE : View.GONE);
        relayButton.setVisibility(cfg ? View.VISIBLE : View.GONE);
        forgetButton.setVisibility(cfg ? View.VISIBLE : View.GONE);
        relayButton.setText(on ? L.t("หยุดชั่วคราว", "Pause") : L.t("เริ่มทำงาน", "Start"));
        filesRow.set(Environment.isExternalStorageManager());
        touchRow.set(InputService.instance != null);
        notifyRow.set(notificationsOn());
        batteryRow.set(getSystemService(android.os.PowerManager.class).isIgnoringBatteryOptimizations(getPackageName()));
        permNote.setText(Adb.canSwitch(this)
                ? L.t("เปิด/ปิดได้จากตรงนี้เลย ไม่ต้องเข้าการตั้งค่าของ Android", "Turn these on or off right here, with no trip to Android settings")
                : L.t("ตอนนี้ปุ่มจะพาไปหน้าตั้งค่าของ Android — จับคู่ ADB หนึ่งครั้ง (การ์ด “ขั้นสูง”) แล้วจะเปิด/ปิดทั้งหมดได้จากตรงนี้", "For now these buttons open Android settings. Pair ADB once (the “Advanced” card) and they all switch right here"));
        showBar();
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
        showAdb();
        if (pendingScan) { pendingScan = false; scanFromManager = true; scanQr(); }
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
        if (done) { showRelay(); status.postDelayed(this::showRelay, 1500); }
        if (done && text.contains("Wi-Fi") && (text.contains("ต้องต่อ") || text.contains("connect to Wi-Fi")))
            Toast.makeText(this, text, Toast.LENGTH_LONG).show();
        if (done) { adbNote.setText(text); adbSwitch.postDelayed(this::showAdb, 1500); }   // adbd เริ่มใหม่ครู่หนึ่งหลังสลับ
    }

    /** สถานะสวิตช์ ADB: มีให้กดเมื่อแอปได้สิทธิ์แล้ว (หลังจับคู่ครั้งแรก) และติ๊กตามพอร์ต 5555 ที่เปิดอยู่จริง */
    private void showAdb() {
        boolean can = Adb.canSwitch(this);
        adbSwitch.setVisibility(can ? View.VISIBLE : View.GONE);
        if (!can) {
            adbNote.setText(L.t("จับคู่ครั้งแรกหนึ่งครั้ง จากนั้นจะมีสวิตช์เปิด/ปิดตรงนี้ ไม่ต้องเข้าการตั้งค่าของ Android อีก",
                    "Pair once. After that a switch appears here, with no more trips to Android settings."));
            return;
        }
        new Thread(() -> {
            final boolean open = Adb.portOpen();
            runOnUiThread(() -> {
                adbSwitch.setOnCheckedChangeListener(null);
                adbSwitch.setChecked(open);
                adbSwitch.setOnCheckedChangeListener(adbToggle);
                adbSwitch.setEnabled(true);
                String ip = PairService.wifiIp();
                adbNote.setText(open ? L.t("เปิดอยู่ที่ ", "On at ") + (ip == null ? "?" : ip) + ":" + PairService.TCP_PORT
                        : L.t("ปิดอยู่", "Off"));
            });
        }).start();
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
}
