# DroidWeb

จัดการมือถือ Android และทำ RE ตามคู่มือ "Android App Reverse Engineering" ผ่านหน้าเว็บ
Chrome/Edge คุยกับมือถือผ่าน **WebUSB** ด้วยโปรโตคอล ADB โดยตรง จึงไม่ต้องติดตั้ง adb, Java หรือแอปบนมือถือ

## ใช้งานออนไลน์ (ไม่ต้องติดตั้ง)

เปิด **https://xarif09.github.io/DroidWeb/** ด้วย Chrome หรือ Edge ได้จากทุกที่

- **บน PC**: เปิด Developer options → USB debugging บนมือถือ → เสียบสาย → กด "เชื่อมต่อ USB" → เลือกเครื่อง → กดอนุญาต (Allow USB debugging) บนมือถือ
- **บนมือถือ Android**: เปิดใน Chrome แล้วต่อมือถืออีกเครื่องผ่านสาย OTG (USB-C ↔ USB-C) เพื่อจัดการเครื่องนั้น
- **ติดตั้งเป็นแอป**: เมนูของ Chrome → "ติดตั้ง DroidWeb" หลังเปิดครั้งแรกแล้วจะเปิดได้แม้ไม่มีเน็ต
- ข้อมูลโปรเจกต์ RE เก็บในเบราว์เซอร์ของเครื่องที่ใช้ (localStorage) ไม่ถูกส่งไปที่ไหน ย้ายเครื่องให้ใช้ Export Markdown

## รันบน PC เอง (รองรับ Emulator)

```powershell
cd D:\Coding\DroidWeb
npm install
npm start
```

เปิด **http://localhost:8765** แล้วใส่พอร์ต adb ของ emulator (ปกติ 5555) → กด "Emulator" (เชื่อมผ่าน bridge ใน `server.js`) ปุ่ม Emulator มีเฉพาะตอนรันบน localhost
ทุกครั้งที่ push ขึ้น `main` เว็บออนไลน์จะ build และ deploy ใหม่อัตโนมัติ (`.github/workflows/pages.yml`)
- ถ้ามี adb server, Android Studio หรือ scrcpy ทำงานอยู่ ต้องปิดก่อน (`adb kill-server`) เพราะเชื่อมต่อได้ทีละโปรแกรม

## หน้าในแอป

| กลุ่ม | หน้า | ทำอะไร |
| --- | --- | --- |
| จัดการมือถือ | ภาพรวมเครื่อง | รุ่น, Android, แบต, พื้นที่, IP, adb root, รีบูต, จับภาพหน้าจอ |
| | หน้าจอ & Layout | ดูหน้าจอสด, คลิก=แตะ, ลาก=ปัด, ปุ่ม Back/Home, พิมพ์ข้อความ, `uiautomator dump` แล้วชี้ node บนภาพ |
| | ไฟล์ | เปิดดูโฟลเดอร์, ดาวน์โหลด, อัปโหลด (ลากวางได้), ลบ, สร้างโฟลเดอร์ |
| | แอป | รายการแอป, เปิด/หยุด/ถอน, ติดตั้ง APK (รวม split APK), ตั้งเป็นเป้าหมาย RE |
| | Shell | รันคำสั่ง shell พร้อมประวัติคำสั่ง |
| RE Workbench | 1. เริ่มโปรเจกต์ | หลัก 6 ข้อ, คำถาม 1–3 ข้อ, versionName |
| | 2. APK & Manifest | ดึง APK ทุก split หรือเปิดไฟล์บน PC (.apk/.apks/.xapk) → ถอด manifest, สิทธิ์, activity (เปิดหน้าตรง ๆ ได้), framework, ABI, ไลบรารี |
| | 3. ค้นในโค้ด (DEX) | ค้น string/คลาสใน DEX: URL, path ของ API, ชื่อตาราง, header แล้วนำไปค้นต่อใน jadx-gui |
| | 4. Logcat | กรองตาม PID ของแอป, ระดับ log, regex, ใส่ Marker ก่อนกดปุ่ม, บันทึกเป็น .txt |
| | 5. ข้อมูลแอป ก่อน/หลัง | snapshot `/data/data/<pkg>` (ผ่าน adb root หรือ run-as) แล้วเทียบ: diff ไฟล์ XML/JSON และ diff แถวในตาราง SQLite พร้อมช่องรัน SQL |
| | 6. เครือข่าย | ตั้ง/คืนค่า proxy ไปยัง mitmproxy, วิธีให้แอปเชื่อ CA, บันทึก request ลงสเปก |
| | 7. สเปก & Checklist | checklist ตามคู่มือ, ตารางสเปก API, schema DB จาก snapshot, timeline, export Markdown |

ทุกการกระทำสำคัญจะถูกจดลง timeline ของโปรเจกต์อัตโนมัติ (เก็บใน localStorage ของเบราว์เซอร์)

## ข้อจำกัด

- ต้องใช้ Chrome หรือ Edge บน PC (Firefox และ Safari ไม่มี WebUSB)
- ข้อมูลใน `/data/data` ของแอปคนอื่นเปิดได้เฉพาะบน emulator image แบบ Google APIs หลังกด adb root ตามที่คู่มือแนะนำ
- การอ่านโค้ดแบบเต็มยังต้องใช้ jadx-gui ส่วนหน้า DEX มีไว้หาจุดเริ่มต้นให้เร็วขึ้น
- ไม่มีฟีเจอร์ปิด certificate pinning หรือ root detection ตามหลักข้อ 5 ของคู่มือ
