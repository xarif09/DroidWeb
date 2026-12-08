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

import image from "@material-symbols/svg-400/rounded/image.svg?raw";
import movie from "@material-symbols/svg-400/rounded/movie.svg?raw";
import music from "@material-symbols/svg-400/rounded/music_note.svg?raw";
import doc from "@material-symbols/svg-400/rounded/description.svg?raw";
import zip from "@material-symbols/svg-400/rounded/folder_zip.svg?raw";
import file from "@material-symbols/svg-400/rounded/draft.svg?raw";
import pdf from "@material-symbols/svg-400/rounded/picture_as_pdf.svg?raw";
import apk from "@material-symbols/svg-400/rounded/apk_document.svg?raw";
import download from "@material-symbols/svg-400/rounded/download.svg?raw";
import del from "@material-symbols/svg-400/rounded/delete.svg?raw";
import upload from "@material-symbols/svg-400/rounded/upload.svg?raw";
import newFolder from "@material-symbols/svg-400/rounded/create_new_folder.svg?raw";
import up from "@material-symbols/svg-400/rounded/arrow_upward.svg?raw";
import refresh from "@material-symbols/svg-400/rounded/refresh.svg?raw";
import home from "@material-symbols/svg-400/rounded/home.svg?raw";
import chevron from "@material-symbols/svg-400/rounded/chevron_right.svg?raw";
import close from "@material-symbols/svg-400/rounded/close.svg?raw";
import back from "@material-symbols/svg-400/rounded/arrow_back.svg?raw";
import bell from "@material-symbols/svg-400/rounded/notifications.svg?raw";
import recents from "@material-symbols/svg-400/rounded/stacks.svg?raw";
import openNew from "@material-symbols/svg-400/rounded/open_in_new.svg?raw";
import forward from "@material-symbols/svg-400/rounded/arrow_forward.svg?raw";
import viewList from "@material-symbols/svg-400/rounded/view_list.svg?raw";
import viewGrid from "@material-symbols/svg-400/rounded/grid_view.svg?raw";
import viewCols from "@material-symbols/svg-400/rounded/view_column.svg?raw";
import sort from "@material-symbols/svg-400/rounded/sort.svg?raw";
import checklist from "@material-symbols/svg-400/rounded/checklist.svg?raw";
import paste from "@material-symbols/svg-400/rounded/content_paste.svg?raw";
import noteAdd from "@material-symbols/svg-400/rounded/note_add.svg?raw";
import eye from "@material-symbols/svg-400/rounded/visibility.svg?raw";
import copy from "@material-symbols/svg-400/rounded/content_copy.svg?raw";
import cut from "@material-symbols/svg-400/rounded/content_cut.svg?raw";
import edit from "@material-symbols/svg-400/rounded/edit.svg?raw";
import info from "@material-symbols/svg-400/rounded/info.svg?raw";
import fileCopy from "@material-symbols/svg-400/rounded/file_copy.svg?raw";
import folderUp from "@material-symbols/svg-400/rounded/drive_folder_upload.svg?raw";
import selectAll from "@material-symbols/svg-400/rounded/select_all.svg?raw";
import qr from "@material-symbols/svg-400/rounded/qr_code_scanner.svg?raw";
import settings from "@material-symbols/svg-400/rounded/settings.svg?raw";

const RAW = { globe, wifi, mobile, screen, folder, apps, terminal, rocket, pkg, search, logcat, diff, net, spec, menu, usb, linkOff, cable, touch, radar, android,
  image, movie, music, doc, zip, file, pdf, apk, download, del, upload, newFolder, up, refresh, home, chevron, close, openNew, back, bell, recents,
  forward, viewList, viewGrid, viewCols, sort, checklist, paste, noteAdd, eye, copy, cut, edit, info, fileCopy, folderUp, selectAll, qr, settings };

/** คืน SVG ของไอคอน (สีตามตัวอักษรรอบข้าง ขนาดคุมด้วย CSS .ic) */
export const icon = (name, cls = "") => (RAW[name] || "").replace("<svg ", `<svg class="ic ${cls}" aria-hidden="true" focusable="false" `);
