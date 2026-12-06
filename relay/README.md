# DroidWeb relay

ตัวกลางให้ DroidWeb ในเบราว์เซอร์ต่อกับมือถือที่อยู่ **คนละเครือข่าย** ได้
มือถือ (แอป DroidWeb Helper) และเบราว์เซอร์ต่างต่อออกมาหา relay ด้วย WebSocket แล้ว relay ส่งต่อข้อมูล ADB ระหว่างกัน

## ติดตั้ง (Raspberry Pi / Debian)

```bash
git clone https://github.com/xarif09/DroidWeb
cd DroidWeb/relay
sudo bash install.sh
```

relay ฟังที่ `127.0.0.1:8770` เท่านั้น ต้องเปิดออกอินเทอร์เน็ตเป็น **https/wss** ด้วย reverse proxy ของคุณเอง เช่น Tailscale Funnel:

```bash
sudo tailscale funnel --bg --set-path /droidweb http://127.0.0.1:8770
```

จากนั้นในหน้า Wi-Fi ของ DroidWeb ใส่ที่อยู่ (เช่น `https://<ชื่อเครื่อง>.ts.net/droidweb`) และรหัส relay หนึ่งครั้ง

## ความปลอดภัย

- ต้องมีรหัส relay (`RELAY_KEY`) จึงจะออก "ห้อง" ใหม่ได้ คนอื่นจึงใช้ relay ของคุณไม่ได้
- ห้องคือโทเค็นสุ่มที่ relay เซ็นกำกับ อยู่ใน QR ที่ PC แสดง ใครมี QR จะ *ขอ* เชื่อมต่อ ADB กับมือถือเครื่องนั้นได้ จึงอย่าส่งต่อ
- มือถือยังถาม "อนุญาตการแก้ไขข้อบกพร่อง" สำหรับกุญแจ ADB ของเบราว์เซอร์แต่ละตัวตามปกติ
- relay ไม่เก็บข้อมูลที่ส่งผ่าน แต่เห็นข้อมูล ADB ที่วิ่งผ่าน (ADB ไม่ได้เข้ารหัสในตัว) จึงควรรัน relay บนเครื่องของคุณเอง
