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
        from.startActivity(new Intent(from, WebActivity.class));
        return true;
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setTitle("DroidWeb");
        web = new WebView(this);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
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

    /** ปุ่มบนแถบหัว: กลับไปหน้าจับคู่/ตั้งค่า (สแกน QR, อนุญาตสิทธิ์, หยุด, เลิกเชื่อม) */
    @Override
    public boolean onCreateOptionsMenu(android.view.Menu menu) {
        menu.add(0, 1, 0, L.t("จับคู่ / ตั้งค่า", "Pair / settings")).setShowAsAction(android.view.MenuItem.SHOW_AS_ACTION_ALWAYS);
        return true;
    }

    @Override
    public boolean onOptionsItemSelected(android.view.MenuItem item) {
        if (item.getItemId() == 1) { finish(); return true; }
        return super.onOptionsItemSelected(item);
    }

    @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); web.saveState(out); }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack(); else super.onBackPressed();
    }
}
