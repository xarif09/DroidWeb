package io.github.xarif09.droidweb.helper;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.Binder;
import android.os.ParcelFileDescriptor;
import android.os.Process;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;

/**
 * ให้หน้าเว็บที่เชื่อมต่อด้วย ADB (USB/Wi-Fi) ขอชื่อและไอคอนแอปได้ด้วยคำสั่ง
 * content read --uri content://io.github.xarif09.droidweb.helper.apps/list (หรือ /icons) — ตอบเฉพาะ adb shell เท่านั้น
 */
public class AppsProvider extends ContentProvider {
    @Override public boolean onCreate() { return true; }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        int uid = Binder.getCallingUid();
        if (uid != Process.SHELL_UID && uid != Process.ROOT_UID && uid != Process.myUid()) throw new SecurityException("adb shell only");
        boolean all = "1".equals(uri.getQueryParameter("all"));
        String what = String.valueOf(uri.getLastPathSegment());
        try {
            String json = ("icons".equals(what) ? AppList.icons(getContext(), all) : AppList.list(getContext(), all)).toString();
            File f = new File(getContext().getCacheDir(), "apps-" + what.replaceAll("\\W", "") + ".json");
            try (FileOutputStream out = new FileOutputStream(f)) { out.write(json.getBytes(StandardCharsets.UTF_8)); }
            return ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY);
        } catch (FileNotFoundException | SecurityException e) {
            throw e;
        } catch (Exception e) {
            throw new FileNotFoundException(String.valueOf(e.getMessage()));
        }
    }

    @Override public String getType(Uri uri) { return "application/json"; }
    @Override public Cursor query(Uri uri, String[] p, String s, String[] a, String o) { return null; }
    @Override public Uri insert(Uri uri, ContentValues v) { return null; }
    @Override public int delete(Uri uri, String s, String[] a) { return 0; }
    @Override public int update(Uri uri, ContentValues v, String s, String[] a) { return 0; }
}
