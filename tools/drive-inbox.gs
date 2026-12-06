// 2NK เงินสดย่อย: กล่องรับสลิปใน Google Drive
// มือถือส่งรูปสลิปเข้าโฟลเดอร์ "สลิป 2NK" ใน Google Drive แล้วแอปเงินสดย่อยมาดึงไปอ่านและบันทึกเอง
// ทุกครั้งที่มีคนเปิดแอป (และทุก 5 นาทีระหว่างเปิดค้างไว้)
//
// ติดตั้ง (ทำครั้งเดียว ด้วยบัญชี Google ที่มีโฟลเดอร์สลิป):
// 1. เปิด https://script.google.com → New project → ลบโค้ดเดิม แล้ววางไฟล์นี้ทั้งไฟล์
// 2. แก้ KEY ด้านล่างเป็นรหัสลับยาวๆ (สุ่มเอง อย่างน้อย 20 ตัว ห้ามซ้ำกับรหัสผ่านอื่น)
// 3. Deploy → New deployment → Select type: Web app
//      Execute as: Me · Who has access: Anyone → Deploy → อนุญาตสิทธิ์ (Advanced → Go to ... → Allow)
// 4. คัดลอก Web app URL ไปใส่ในแอป: ตั้งค่า → รับสลิปจาก Google Drive พร้อมรหัสลับเดียวกับ KEY
// แก้โค้ดทีหลัง: Deploy → Manage deployments → ✏️ → Version: New version → Deploy (ลิงก์เดิมใช้ต่อได้)
//
// สคริปต์นี้แตะเฉพาะโฟลเดอร์ "สลิป 2NK" และโฟลเดอร์ย่อยของมันเท่านั้น
//   สลิป 2NK/              ← มือถือส่งรูปมาที่นี่
//   สลิป 2NK/กำลังอ่าน/     ← แอปเครื่องหนึ่งรับไปอ่านแล้ว (เครื่องอื่นจะไม่รับซ้ำ) ค้างเกิน 30 นาทีจะคืนกลับ
//   สลิป 2NK/อ่านแล้ว/      ← อ่านเสร็จ (บันทึก/รอตรวจสอบ/ซ้ำ/ไม่ใช่สลิป) เก็บไว้เป็นหลักฐาน ลบได้ตามสะดวก
//   สลิป 2NK/อ่านไม่ได้/    ← เปิดรูปไม่ได้ (เช่นไฟล์เสีย) ให้คนดูเอง

const KEY = 'เปลี่ยนเป็นรหัสลับของคุณ';
const FOLDER = 'สลิป 2NK';
const BATCH = 8;              // รับไปอ่านครั้งละกี่รูป
const STALE = 30 * 60 * 1000; // รับไปแล้วเงียบเกินนี้ = เครื่องนั้นหลุด คืนกลับให้เครื่องอื่นอ่าน

function doGet(e) {
  const q = (e && e.parameter) || {};
  let res;
  try { res = handle(q); } catch (err) { res = { error: String(err && err.message || err) }; }
  return ContentService.createTextOutput(JSON.stringify(res)).setMimeType(ContentService.MimeType.JSON);
}

// มือถือส่งรูปเข้ามาเอง (iPhone: คำสั่งลัด "Get Contents of URL" แบบ POST) → เซฟลงโฟลเดอร์ "สลิป 2NK"
// ส่ง JSON: { "key": "<รหัสลับ>", "data": "<รูปแบบ base64>", "name": "<ชื่อไฟล์ ไม่ใส่ก็ได้>" }
function doPost(e) {
  let res;
  try {
    const b = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (KEY.length < 12 || KEY.indexOf('เปลี่ยนเป็น') === 0) throw new Error('ยังไม่ได้ตั้ง KEY ในสคริปต์');
    if (b.key !== KEY) throw new Error('รหัสลับไม่ถูกต้อง');
    const bytes = Utilities.base64Decode(String(b.data || '').replace(/^data:[^,]*,/, '').replace(/\s/g, ''));
    if (bytes.length < 1000) throw new Error('ไม่มีรูปมาด้วย');
    if (bytes.length > 20e6) throw new Error('รูปใหญ่เกินไป');
    // คำสั่งลัดส่งสลิปล่าสุดซ้ำทุกครั้งที่ปิดแอปธนาคาร: รูปเดิมที่เคยรับใน 3 วันนี้ไม่ต้องเก็บซ้ำ
    const hash = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, bytes).map(x => ((x + 256) % 256).toString(16).padStart(2, '0')).join('');
    const props = PropertiesService.getScriptProperties(), lock = LockService.getScriptLock(); lock.waitLock(20000);
    try {
      const all = props.getProperties(), now = Date.now();
      Object.keys(all).forEach(k => { if (k.indexOf('h:') === 0 && now - Number(all[k]) > 3 * 86400000) props.deleteProperty(k); });
      if (all['h:' + hash] && now - Number(all['h:' + hash]) <= 3 * 86400000) return json({ ok: true, dup: true });
    } finally { lock.releaseLock(); }
    const stamp = Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyyMMdd-HHmmss');
    const name = (String(b.name || '').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80) || 'slip') + '-' + stamp + '-' + Math.floor(Math.random() * 1e4) + '.jpg';
    folderIn(DriveApp, FOLDER).createFile(Utilities.newBlob(bytes, 'image/jpeg', name));
    props.setProperty('h:' + hash, String(Date.now())); // จำไว้หลังเก็บสำเร็จเท่านั้น
    res = { ok: true, name };
  } catch (err) { res = { error: String(err && err.message || err) }; }
  return json(res);
}
function json(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function handle(q) {
  if (KEY.length < 12 || KEY.indexOf('เปลี่ยนเป็น') === 0) return { error: 'ยังไม่ได้ตั้ง KEY ในสคริปต์' };
  if (q.key !== KEY) return { error: 'รหัสลับไม่ถูกต้อง' };
  const root = folderIn(DriveApp, FOLDER), busy = folderIn(root, 'กำลังอ่าน'), done = folderIn(root, 'อ่านแล้ว'), bad = folderIn(root, 'อ่านไม่ได้');
  const ids = String(q.ids || '').split(',').filter(Boolean);
  if (q.action === 'done' || q.action === 'bad') {
    const to = q.action === 'done' ? done : bad;
    ids.forEach(id => { try { const f = DriveApp.getFileById(id); if (inFolder(f, busy)) { f.setDescription(''); f.moveTo(to); } } catch (e) { } });
    return { ok: true };
  }
  const lock = LockService.getScriptLock(); lock.waitLock(20000); // two phones opening the app together never get the same picture
  try {
    const now = Date.now();
    eachFile(busy, f => { const t = Number(String(f.getDescription() || '').replace('claim:', '')) || 0; if (now - t > STALE) { f.setDescription(''); f.moveTo(root); } });
    const waiting = [];
    eachFile(root, f => { if (/^image\//.test(f.getMimeType())) waiting.push(f); });
    waiting.sort((a, b) => a.getDateCreated() - b.getDateCreated());
    // used/limit: พื้นที่ Google Drive ทั้งบัญชี (แอปเตือนเมื่อใกล้เต็ม) · limit 0 = ไม่จำกัด
    if (q.action === 'count') return { ok: true, waiting: waiting.length, used: DriveApp.getStorageUsed(), limit: DriveApp.getStorageLimit() };
    const take = waiting.slice(0, BATCH), files = take.map(f => {
      const blob = f.getBlob();
      f.setDescription('claim:' + now); f.moveTo(busy);
      return { id: f.getId(), name: f.getName(), type: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()) };
    });
    return { ok: true, files, more: waiting.length - take.length };
  } finally { lock.releaseLock(); }
}

function folderIn(parent, name) { const it = parent.getFoldersByName(name); return it.hasNext() ? it.next() : parent.createFolder(name); }
function eachFile(folder, fn) { const it = folder.getFiles(); while (it.hasNext()) fn(it.next()); }
function inFolder(file, folder) { const it = file.getParents(); while (it.hasNext()) if (it.next().getId() === folder.getId()) return true; return false; }
