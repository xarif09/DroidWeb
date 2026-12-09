package io.github.xarif09.droidweb.helper;

import android.app.Activity;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/** หน้าตาของแอป: สีชุดเดียวกับหน้าเว็บ (สว่าง/มืดตามเครื่อง) การ์ดแบ่งหมวด และปุ่มสามระดับ */
final class Ui {
    final Activity a;
    final int primary, onPrimary, surface, card, text, muted, tonal, onTonal, danger, outline, ok;

    Ui(Activity a) {
        this.a = a;
        boolean night = (a.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        primary = night ? 0xffa8c7fa : 0xff0b57d0;
        onPrimary = night ? 0xff062e6f : 0xffffffff;
        surface = night ? 0xff101010 : 0xfffafafa;
        card = night ? 0xff1d1d1d : 0xffefefef;
        text = night ? 0xffe4e4e4 : 0xff1a1a1a;
        muted = night ? 0xffc4c4c4 : 0xff474747;
        tonal = night ? 0xff1f3a66 : 0xffdce8fb;
        onTonal = night ? 0xffd3e3fd : 0xff0a2a5e;
        danger = night ? 0xffffb4ab : 0xffba1a1a;
        outline = night ? 0xff444444 : 0xffc6c6c6;
        ok = night ? 0xff81c995 : 0xff188038;
    }

    /** Android 15+ วาดแอปเต็มจอใต้แถบสถานะ/แถบนำทาง: เว้นขอบให้เนื้อหาไม่โดนบัง (รวมแป้นพิมพ์) */
    static void fit(View v) {
        v.setOnApplyWindowInsetsListener((view, insets) -> {
            android.graphics.Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(i.left, i.top, i.right, i.bottom);
            return WindowInsets.CONSUMED;
        });
    }

    int dp(int v) { return Math.round(v * a.getResources().getDisplayMetrics().density); }

    TextView text(String s, int sp, boolean bold) {
        TextView t = new TextView(a);
        t.setText(s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(text);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setPadding(0, dp(2), 0, dp(2));
        return t;
    }

    TextView note(String s) {
        TextView t = text(s, 13, false);
        t.setTextColor(muted);
        return t;
    }

    private Button button(String s, int bg, int fg, int stroke, View.OnClickListener on) {
        Button b = new Button(a);
        b.setText(s);
        b.setAllCaps(false);
        b.setTextColor(fg);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        b.setStateListAnimator(null);
        b.setMinHeight(dp(46));
        b.setMinimumHeight(dp(46));
        b.setPadding(dp(18), 0, dp(18), 0);
        GradientDrawable g = new GradientDrawable();
        g.setColor(bg);
        g.setCornerRadius(dp(23));
        if (stroke != 0) g.setStroke(dp(1), stroke);
        GradientDrawable mask = new GradientDrawable();
        mask.setColor(0xffffffff);
        mask.setCornerRadius(dp(23));
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(0x33808080), g, mask));
        b.setOnClickListener(on);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(8);
        b.setLayoutParams(lp);
        return b;
    }

    /** ปุ่มหลักของหมวด (มีได้ปุ่มเดียวต่อการ์ด) */
    Button primary(String s, View.OnClickListener on) { return button(s, primary, onPrimary, 0, on); }
    /** ปุ่มรอง */
    Button tonal(String s, View.OnClickListener on) { return button(s, tonal, onTonal, 0, on); }
    /** ปุ่มที่ใช้นาน ๆ ครั้ง */
    Button plain(String s, View.OnClickListener on) { return button(s, 0, primary, outline, on); }
    Button risky(String s, View.OnClickListener on) { return button(s, 0, danger, outline, on); }

    /** ปุ่มเล็กสำหรับแถบบนและท้ายแถว */
    Button small(Button b) {
        b.setMinHeight(dp(38));
        b.setMinimumHeight(dp(38));
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        b.setPadding(dp(14), 0, dp(14), 0);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.leftMargin = dp(6);
        b.setLayoutParams(lp);
        return b;
    }

    /** การ์ดหนึ่งหมวด: หัวข้อ + คำอธิบายบรรทัดเดียว (ไม่ใส่ก็ได้) */
    LinearLayout card(String title, String desc) {
        LinearLayout c = new LinearLayout(a);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setPadding(dp(16), dp(14), dp(16), dp(16));
        GradientDrawable g = new GradientDrawable();
        g.setColor(card);
        g.setCornerRadius(dp(20));
        c.setBackground(g);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(12);
        c.setLayoutParams(lp);
        if (title != null) {
            TextView t = text(title, 13, true);
            t.setTextColor(primary);
            c.addView(t);
        }
        if (desc != null) c.addView(note(desc));
        return c;
    }

    /** แถวสิทธิ์: ชื่อ + คำอธิบายสั้น ทางซ้าย, สถานะหรือปุ่ม "อนุญาต" ทางขวา */
    final class Row {
        final LinearLayout view;
        private final TextView state;
        private final Button act, off;

        Row(String title, String desc, View.OnClickListener grant, View.OnClickListener revoke) {
            view = new LinearLayout(a);
            view.setGravity(Gravity.CENTER_VERTICAL);
            view.setPadding(0, dp(8), 0, 0);
            LinearLayout left = new LinearLayout(a);
            left.setOrientation(LinearLayout.VERTICAL);
            left.addView(text(title, 15, false));
            left.addView(note(desc));
            view.addView(left, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
            state = text(L.t("อนุญาตแล้ว", "Allowed"), 13, true);
            state.setTextColor(ok);
            state.setPadding(dp(10), 0, 0, 0);
            view.addView(state);
            act = small(tonal(L.t("อนุญาต", "Allow"), grant));
            view.addView(act);
            off = revoke == null ? null : small(plain(L.t("ปิด", "Turn off"), revoke));
            if (off != null) view.addView(off);
        }

        void set(boolean granted) {
            state.setVisibility(granted ? View.VISIBLE : View.GONE);
            act.setVisibility(granted ? View.GONE : View.VISIBLE);
            if (off != null) off.setVisibility(granted ? View.VISIBLE : View.GONE);
            act.setEnabled(true);
            if (off != null) off.setEnabled(true);
        }

        /** กำลังสั่งงานอยู่: กันกดซ้ำจนกว่าจะรู้ผล */
        void busy() { act.setEnabled(false); if (off != null) off.setEnabled(false); }
    }

    /** แถบบนของแอป: ปุ่มย้อนกลับ (ซ่อนได้) ชื่อหน้า แล้วตามด้วยปุ่มทางขวา */
    LinearLayout bar(Button back, TextView title, View... actions) {
        LinearLayout bar = new LinearLayout(a);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(dp(8), dp(6), dp(10), dp(6));
        bar.setBackgroundColor(surface);
        if (back != null) bar.addView(back);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 19);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setSingleLine(true);
        title.setEllipsize(android.text.TextUtils.TruncateAt.END);
        title.setPadding(dp(8), 0, 0, 0);
        bar.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        for (View v : actions) bar.addView(v);
        return bar;
    }

    /** ปุ่มลูกศรย้อนกลับของแถบบน */
    Button back(View.OnClickListener on) {
        Button b = small(button("←", 0, text, 0, on));
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        b.setPadding(dp(10), 0, dp(10), 0);
        b.setContentDescription(L.t("ย้อนกลับ", "Back"));
        ((LinearLayout.LayoutParams) b.getLayoutParams()).leftMargin = 0;
        return b;
    }
}
