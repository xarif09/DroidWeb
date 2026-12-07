package io.github.xarif09.droidweb.helper;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.Handler;
import android.os.Looper;
import android.widget.Toast;

import java.io.InputStream;
import java.io.OutputStream;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

/**
 * อัปเดตแอปจากในแอปเอง: เทียบเลขรุ่นกับ build ล่าสุดบน GitHub แล้วดาวน์โหลดและติดตั้งทับ
 * (ติดตั้งทับได้เพราะทุก build เซ็นด้วยกุญแจเดียวกัน) Android จะถามยืนยันการติดตั้งหนึ่งครั้ง
 */
public class Updater extends BroadcastReceiver {
    private static final String BASE = "https://github.com/xarif09/DroidWeb/releases/download/helper-latest/";
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static volatile boolean busy;

    public interface Found { void onUpdate(int version); }
    public interface Progress { void onProgress(String text, boolean done); }

    static int current(Context c) {
        try { return (int) c.getPackageManager().getPackageInfo(c.getPackageName(), 0).getLongVersionCode(); } catch (Exception e) { return 0; }
    }

    /** เรียก found บนเธรดหลักเมื่อมีรุ่นใหม่กว่าที่ติดตั้งอยู่ (เงียบเมื่อไม่มีหรือเช็กไม่ได้) */
    static void check(Context c, Found found) {
        final int mine = current(c);
        new Thread(() -> {
            try (Response r = new OkHttpClient().newCall(new Request.Builder().url(BASE + "helper-version.txt").header("Cache-Control", "no-cache").build()).execute()) {
                if (!r.isSuccessful() || r.body() == null) return;
                int latest = Integer.parseInt(r.body().string().trim());
                if (latest > mine) MAIN.post(() -> found.onUpdate(latest));
            } catch (Exception ignored) {}
        }).start();
    }

    /** ดาวน์โหลด APK แล้วส่งให้ระบบติดตั้ง */
    static void install(Context context, Progress progress) {
        if (busy) return;
        busy = true;
        final Context c = context.getApplicationContext();
        new Thread(() -> {
            PackageInstaller.Session session = null;
            try (Response r = new OkHttpClient().newCall(new Request.Builder().url(BASE + "droidweb-helper.apk").build()).execute()) {
                if (!r.isSuccessful() || r.body() == null) throw new Exception("HTTP " + r.code());
                long total = r.body().contentLength();
                PackageInstaller pi = c.getPackageManager().getPackageInstaller();
                PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                params.setAppPackageName(c.getPackageName());
                session = pi.openSession(pi.createSession(params));
                try (InputStream in = r.body().byteStream(); OutputStream out = session.openWrite("apk", 0, total > 0 ? total : -1)) {
                    byte[] buf = new byte[64 * 1024];
                    long done = 0, shown = -1;
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n);
                        done += n;
                        final long pct = total > 0 ? done * 100 / total : -1;
                        if (pct != shown) { shown = pct; MAIN.post(() -> progress.onProgress(L.t("กำลังดาวน์โหลด… ", "Downloading… ") + (pct >= 0 ? pct + "%" : ""), false)); }
                    }
                    session.fsync(out);
                }
                PendingIntent result = PendingIntent.getBroadcast(c, 7, new Intent(c, Updater.class), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);
                session.commit(result.getIntentSender());
                MAIN.post(() -> progress.onProgress(L.t("กด “อัปเดต” ในหน้าต่างของ Android", "Press “Update” in the Android dialog"), true));
            } catch (Exception e) {
                if (session != null) session.abandon();
                final String why = String.valueOf(e.getMessage());
                MAIN.post(() -> progress.onProgress(L.t("อัปเดตไม่สำเร็จ: ", "Update failed: ") + why, true));
            } finally { busy = false; }
        }).start();
    }

    /** ผลจากตัวติดตั้งของระบบ */
    @Override
    public void onReceive(Context c, Intent i) {
        int status = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = i.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) try { c.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (Exception ignored) {}
        } else if (status != PackageInstaller.STATUS_SUCCESS && status != PackageInstaller.STATUS_FAILURE_ABORTED) {
            Toast.makeText(c, L.t("อัปเดตไม่สำเร็จ: ", "Update failed: ") + i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE), Toast.LENGTH_LONG).show();
        }
    }
}
