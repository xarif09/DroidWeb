package io.github.xarif09.droidweb.helper;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;

/**
 * หน้าจัดการในแอป: เปิดหน้าเว็บ DroidWeb ของ server ที่เชื่อมไว้ ด้วยลิงก์ประจำตัวของเครื่องนี้
 * จึงใช้ข้อมูลเครื่อง ไฟล์ และแอปได้จากมือถือเอง พร้อมกับที่ PC เปิดหน้าเดียวกันอยู่
 */
public class WebActivity extends Activity {
    private static final int PICK = 41;
    private WebView web;
    private ValueCallback<Uri[]> picking;

    static boolean open(Activity from) {
        if (!RelayService.configured(from)) return false;
        MainActivity.fromManager = true;
        from.startActivity(new Intent(from, WebActivity.class));
        return true;
    }

    @Override
    protected void onCreate(Bundle state) {
        requestWindowFeature(android.view.Window.FEATURE_NO_TITLE);
        super.onCreate(state);
        web = new WebView(this);
        // แถบบนของแอป (แถบเดียว — หน้าเว็บข้างในซ่อนแถบของตัวเอง): ชื่อ + สแกน QR จับคู่ + ตั้งค่า
        Ui ui = new Ui(this);
        android.widget.Button scan = ui.small(ui.tonal(L.t("สแกน QR", "Scan QR"), v -> { MainActivity.pendingScan = true; finish(); }));
        android.widget.Button settings = ui.small(ui.plain(L.t("ตั้งค่า", "Settings"), v -> finish()));
        android.widget.LinearLayout page = new android.widget.LinearLayout(this);
        page.setOrientation(android.widget.LinearLayout.VERTICAL);
        page.setBackgroundColor(ui.surface);
        page.addView(ui.bar(null, ui.text("DroidWeb", 19, true), scan, settings), new android.widget.LinearLayout.LayoutParams(-1, -2));
        page.addView(web, new android.widget.LinearLayout.LayoutParams(-1, 0, 1));
        Ui.fit(page);
        setContentView(page);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        // บอกหน้าเว็บว่าเปิดอยู่ในแอป: หน้าเว็บจะซ่อนแถบบน เมนูเชื่อมต่อ และหน้าที่ใช้ไม่ได้บนเครื่องตัวเอง
        s.setUserAgentString(s.getUserAgentString() + " DroidWebApp/1 DroidWebLang/" + L.lang());   // ภาษาเดียวกับที่เลือกในแอป
        final String base = RelayService.url(this);
        final String host = Uri.parse(base).getHost();
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (host != null && host.equals(u.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) {}
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (picking != null) picking.onReceiveValue(null);
                picking = cb;
                try {
                    startActivityForResult(new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true), PICK);
                } catch (Exception e) { picking = null; return false; }
                return true;
            }
        });
        if (state != null) { web.restoreState(state); return; }
        try {
            String link = new JSONObject().put("u", base).put("r", RelayService.room(this)).toString();
            String b64 = Base64.encodeToString(link.getBytes(StandardCharsets.UTF_8), Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
            web.loadUrl(base + "/#link=" + b64);
        } catch (Exception e) { finish(); }
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (request != PICK || picking == null) return;
        Uri[] out = null;
        if (result == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                out = new Uri[data.getClipData().getItemCount()];
                for (int i = 0; i < out.length; i++) out[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data.getData() != null) out = new Uri[]{data.getData()};
        }
        picking.onReceiveValue(out);
        picking = null;
    }

    @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); web.saveState(out); }

    @Override
    public void onBackPressed() {
        // หน้าจัดการคือหน้าหลักของแอป: ย้อนกลับจากที่นี่ = ออกจากแอป (หน้าตั้งค่าเข้าจากปุ่มบนแถบ)
        if (web.canGoBack()) web.goBack(); else finishAffinity();
    }
}
