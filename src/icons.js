// ไอคอน Material Symbols (Rounded) ฝังเป็น SVG ในหน้าเว็บ — ไม่ต้องโหลดฟอนต์จากภายนอก ใช้ได้แม้ไม่มีอินเทอร์เน็ต
import globe from "@material-symbols/svg-400/rounded/globe.svg?raw";
import wifi from "@material-symbols/svg-400/rounded/wifi.svg?raw";
import mobile from "@material-symbols/svg-400/rounded/mobile.svg?raw";
import screen from "@material-symbols/svg-400/rounded/screenshot_monitor.svg?raw";
import folder from "@material-symbols/svg-400/rounded/folder.svg?raw";
import apps from "@material-symbols/svg-400/rounded/apps.svg?raw";
import terminal from "@material-symbols/svg-400/rounded/terminal.svg?raw";
import rocket from "@material-symbols/svg-400/rounded/rocket_launch.svg?raw";
import pkg from "@material-symbols/svg-400/rounded/package_2.svg?raw";
import search from "@material-symbols/svg-400/rounded/manage_search.svg?raw";
import logcat from "@material-symbols/svg-400/rounded/receipt_long.svg?raw";
import diff from "@material-symbols/svg-400/rounded/difference.svg?raw";
import net from "@material-symbols/svg-400/rounded/public.svg?raw";
import spec from "@material-symbols/svg-400/rounded/fact_check.svg?raw";
import menu from "@material-symbols/svg-400/rounded/menu.svg?raw";
import usb from "@material-symbols/svg-400/rounded/usb.svg?raw";
import linkOff from "@material-symbols/svg-400/rounded/link_off.svg?raw";
import cable from "@material-symbols/svg-400/rounded/cable.svg?raw";
import touch from "@material-symbols/svg-400/rounded/touch_app.svg?raw";
import radar from "@material-symbols/svg-400/rounded/radar.svg?raw";
import android from "@material-symbols/svg-400/rounded/android.svg?raw";

const RAW = { globe, wifi, mobile, screen, folder, apps, terminal, rocket, pkg, search, logcat, diff, net, spec, menu, usb, linkOff, cable, touch, radar, android };

/** คืน SVG ของไอคอน (สีตามตัวอักษรรอบข้าง ขนาดคุมด้วย CSS .ic) */
export const icon = (name, cls = "") => (RAW[name] || "").replace("<svg ", `<svg class="ic ${cls}" aria-hidden="true" focusable="false" `);
