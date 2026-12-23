/**
 * 小店收銀 — Google 試算表後端（Apps Script）
 *
 * 安裝：
 *   1. 新增一份 Google 試算表 →「擴充功能」→「Apps Script」，把這個檔案的內容整個貼上、儲存
 *   2. 「部署」→「新增部署作業」→ 類型「網頁應用程式」
 *        執行身分：我　／　誰可以存取：所有人 → 部署（依指示授權）
 *   3. 點一次部署完成畫面上的網址（看到「小店收銀後端運作中」，網址就自動記住了）
 *   4. 重新整理試算表 → 上方選單「🧾 收銀 → 手機連線（QR Code）」→ 用手機掃描
 *
 * 資料都在這份試算表：「訂單」「菜單」兩個工作表。金鑰存在指令碼屬性；
 * 連結外流時用選單「🧾 收銀 → 換新金鑰」。
 */

var APP_URL = 'https://ilshang2.github.io/shop-pos/';   // 收銀網頁
var WEB_APP_URL = '';                                     // 第 3 步部署後的網址（/exec 結尾）
var SHOP_NAME = '範例小吃店';
var VERSION = '1.4.1';                                     // 網頁會檢查這個版本

var WEB_HEAD = ['編號', '時間', '桌號／稱呼', '內用外帶', '品項', '金額', '狀態', '備註', '明細JSON', '查詢碼', '收銀編號', '單號'];
var ORDER_HEAD = ['編號', '時間', '通路', '內用外帶', '付款', '金額', '品項', '作廢', '外部編號', '匯入批次', '明細JSON'];
var MENU_HEAD = ['分類', '簡稱', '規格1', '規格2', '品名', '價格1', '價格2'];
var CH = { store: '店內', uber: 'Uber Eats', panda: 'foodpanda', other: '其他外送' };
var DINE = { 'in': '內用', out: '外帶' };
var PAY = { cash: '現金', mobile: '行動支付' };

var DEFAULT_MENU = [
  { name: '麵類', short: '', labels: ['小', '大'], items: [
    { name: '陽春麵', prices: [40, 50] }, { name: '牛肉麵', prices: [120, 140] }, { name: '餛飩麵', prices: [60, 70] }] },
  { name: '飯類', short: '', labels: [], items: [
    { name: '滷肉飯', prices: [35] }, { name: '雞肉飯', prices: [40] }] },
  { name: '湯・小菜', short: '', labels: [], items: [
    { name: '貢丸湯', prices: [35] }, { name: '燙青菜', prices: [40] }, { name: '今日特餐', prices: [] }] }
];

// ───────── 安裝與管理 ─────────

function setup() {
  var ss = SpreadsheetApp.getActive();
  ss.setSpreadsheetTimeZone('Asia/Taipei');
  var o = ss.getSheetByName('訂單') || ss.insertSheet('訂單');
  if (o.getLastRow() === 0) {
    o.getRange(1, 1, 1, ORDER_HEAD.length).setValues([ORDER_HEAD]);
    o.setFrozenRows(1);
    o.getRange('B:B').setNumberFormat('yyyy/mm/dd hh:mm');
    o.getRange('F:F').setNumberFormat('#,##0');
  }
  var m = ss.getSheetByName('菜單');
  if (!m) { m = ss.insertSheet('菜單'); writeMenu_(m, DEFAULT_MENU); m.setFrozenRows(1); }
  var first = ss.getSheets()[0];
  if (first.getName() !== '訂單' && first.getName() !== '菜單' && first.getLastRow() === 0 && ss.getSheets().length > 2) ss.deleteSheet(first);
  var p = PropertiesService.getScriptProperties();
  if (!p.getProperty('KEY')) p.setProperty('KEY', Utilities.getUuid().replace(/-/g, ''));
  if (!p.getProperty('SHOP')) p.setProperty('SHOP', SHOP_NAME);
  ensureStats_(ss);
  ensureWeb_(ss);
  Logger.log('完成。');
}

// 「統計」工作表：用公式即時彙總「訂單」，給老闆在電腦上看（不要在這張表打字）
function ensureStats_(ss) {
  if (ss.getSheetByName('統計')) return;
  var s = ss.insertSheet('統計');
  var w = "where H = false and B is not null ";
  s.getRange('A1').setValue('每日營業額');
  s.getRange('A2').setFormula('=QUERY(訂單!A:H,"select toDate(B), sum(F), count(A) ' + w + 'group by toDate(B) order by toDate(B) desc label toDate(B) \'日期\', sum(F) \'營業額\', count(A) \'單數\'",1)');
  s.getRange('E1').setValue('每月營業額');
  s.getRange('E2').setFormula('=QUERY(訂單!A:H,"select year(B), month(B)+1, sum(F), count(A) ' + w + 'group by year(B), month(B)+1 order by year(B) desc, month(B)+1 desc label year(B) \'年\', month(B)+1 \'月\', sum(F) \'營業額\', count(A) \'單數\'",1)');
  s.getRange('J1').setValue('各通路（全部期間）');
  s.getRange('J2').setFormula('=QUERY(訂單!A:H,"select C, sum(F), count(A) ' + w + 'group by C order by sum(F) desc label C \'通路\', sum(F) \'營業額\', count(A) \'單數\'",1)');
  s.getRange('A1:L1').setFontWeight('bold');
  s.getRange('B:B').setNumberFormat('#,##0'); s.getRange('G:G').setNumberFormat('#,##0'); s.getRange('K:K').setNumberFormat('#,##0');
  s.getRange('A:A').setNumberFormat('yyyy/mm/dd');
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('🧾 收銀')
    .addItem('手機連線（QR Code）', 'showQr')
    .addItem('換新金鑰（舊手機要重新掃描）', 'resetKeyUi')
    .addItem('重設老闆密碼（忘記密碼時）', 'resetPinUi')
    .addToUi();
}

function link_() {
  var p = PropertiesService.getScriptProperties();
  var url = WEB_APP_URL || p.getProperty('URL') || '';
  if (!/\/exec$/.test(url)) { url = ScriptApp.getService().getUrl() || ''; }
  if (!/\/exec$/.test(url)) return '';
  p.setProperty('URL', url);
  return APP_URL + '#api=' + encodeURIComponent(url) + '&key=' + p.getProperty('KEY');
}

function showLink() {
  var link = link_();
  Logger.log(link ? '用手機打開這個連結：\n' + link : '還沒部署成網頁應用程式（或還沒點過部署後的網址）。');
  return link;
}

function showQr() {
  var p = PropertiesService.getScriptProperties();
  if (!p.getProperty('KEY') || !SpreadsheetApp.getActive().getSheetByName('訂單')) setup();
  var link = link_(), html;
  if (link) {
    var esc = link.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    html = '<div style="font-family:sans-serif;text-align:center">' +
      '<div id="q" style="display:inline-block;margin:8px"></div>' +
      '<p style="font-size:15px">用手機相機掃描 → 用 Safari／Chrome 打開<br>→ 分享 →「加入主畫面」</p>' +
      '<p style="font-size:12px;color:#888">這個 QR Code 等於鑰匙，不要拍照傳到群組</p>' +
      '<textarea id="t" readonly style="width:100%;height:60px;font-size:11px">' + esc + '</textarea>' +
      '<button onclick="var t=document.getElementById(\'t\');t.select();document.execCommand(\'copy\');this.textContent=\'已複製\'" ' +
      'style="margin-top:6px;padding:8px 16px;font-size:14px">複製連結</button></div>' +
      '<script src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"></script>' +
      '<script>new QRCode(document.getElementById("q"),{text:' + JSON.stringify(link) + ',width:240,height:240,correctLevel:QRCode.CorrectLevel.M});</script>';
  } else {
    html = '<div style="font-family:sans-serif"><p>還沒完成部署：</p><ol>' +
      '<li>「擴充功能 → Apps Script」→「部署 → 新增部署作業」→ 網頁應用程式（執行身分：我／誰可以存取：所有人）</li>' +
      '<li>點一次部署完成畫面上的網址</li><li>回來再按一次這個選單</li></ol></div>';
  }
  SpreadsheetApp.getUi().showModalDialog(HtmlService.createHtmlOutput(html).setWidth(360).setHeight(470), '手機連線');
}

function resetKey() {
  PropertiesService.getScriptProperties().setProperty('KEY', Utilities.getUuid().replace(/-/g, ''));
  Logger.log('已換新金鑰，舊的連結全部失效。');
}

function resetPinUi() {
  var ui = SpreadsheetApp.getUi();
  if (ui.alert('重設老闆密碼', '清除後，下一次打開收銀的「報表」要重新設定老闆密碼。確定？', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  var p = PropertiesService.getScriptProperties();
  p.deleteProperty('PIN_HASH'); p.deleteProperty('FAIL_N'); p.deleteProperty('FAIL_UNTIL');
  ui.alert('已清除，請到手機收銀的「報表」設定新密碼。');
}

function resetKeyUi() {
  var ui = SpreadsheetApp.getUi();
  if (ui.alert('換新金鑰', '所有已連線的手機都要重新掃描 QR Code 才能用。確定要換？', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  resetKey();
  showQr();
}

// ───────── API ─────────

// 公開唯讀菜單：店內電視、看板用（網址加 ?menu=1）。只回傳店名與菜單，不含任何訂單或營業資料。
function doGet(e) {
  if (e && e.parameter && e.parameter.menu) {
    var out;
    try { out = { ok: true, shop: shop_(), menu: readMenu_(sheet_(SpreadsheetApp.getActive(), '菜單')) }; }
    catch (err) { out = { ok: false, error: String(err && err.message || err) }; }
    return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
  }
  try {   // 第一次打開部署網址時記下自己的網址，選單的 QR Code 就不用手動貼網址
    var url = ScriptApp.getService().getUrl() || '';
    var p = PropertiesService.getScriptProperties();
    if (/\/exec$/.test(url) && p.getProperty('URL') !== url) p.setProperty('URL', url);
  } catch (e) {}
  return ContentService.createTextOutput('小店收銀後端運作中，可以關掉這個分頁了。');
}

function doPost(e) {
  var r;
  try {
    var q = JSON.parse(e.postData.contents);
    if (q.action === 'placeOrder' || q.action === 'webStatus') {
      r = public_(q);   // 顧客點餐：不需要金鑰，只能下單和查自己的單
    } else {
      var key = PropertiesService.getScriptProperties().getProperty('KEY');
      if (!key || q.key !== key) throw new Error('金鑰不正確');
      r = handle_(q);
    }
    r.ok = true;
  } catch (err) {
    r = { ok: false, error: String(err && err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(r)).setMimeType(ContentService.MimeType.JSON);
}

// 老闆專區：這些動作要老闆密碼（員工只能結帳、作廢剛結的單）
var OWNER = { getOrders: 1, listBatches: 1, deleteBatch: 1, saveMenu: 1, setShop: 1, checkPin: 1 };

function pinHash_(pin) {
  var p = PropertiesService.getScriptProperties();
  var salt = p.getProperty('SALT');
  if (!salt) { salt = Utilities.getUuid(); p.setProperty('SALT', salt); }
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + ':' + pin, Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

// 密碼正確回傳 true；沒設密碼回傳 false；錯誤則丟錯（連錯 5 次鎖 5 分鐘）
function checkPin_(pin) {
  var p = PropertiesService.getScriptProperties();
  var h = p.getProperty('PIN_HASH');
  if (!h) return false;
  var until = +(p.getProperty('FAIL_UNTIL') || 0);
  if (Date.now() < until) throw new Error('密碼錯太多次，請 ' + Math.ceil((until - Date.now()) / 60000) + ' 分鐘後再試');
  if (pin && pinHash_(String(pin)) === h) { p.deleteProperty('FAIL_N'); return true; }
  var n = +(p.getProperty('FAIL_N') || 0) + 1;
  if (n >= 5) { p.setProperty('FAIL_UNTIL', String(Date.now() + 5 * 60000)); p.deleteProperty('FAIL_N'); }
  else p.setProperty('FAIL_N', String(n));
  throw new Error(pin ? '老闆密碼不對' : '需要老闆密碼');
}

function handle_(q) {
  var ss = SpreadsheetApp.getActive();
  var pinSet = !!PropertiesService.getScriptProperties().getProperty('PIN_HASH');
  var owner = false;
  if (OWNER[q.action] || (q.action === 'voidOrder' && q.pin)) owner = checkPin_(q.pin) || !pinSet;
  switch (q.action) {
    case 'ping':
      return { shop: shop_(), version: VERSION, pinSet: pinSet };
    case 'getMenu':
      return { shop: shop_(), version: VERSION, pinSet: pinSet, menu: readMenu_(sheet_(ss, '菜單')) };
    case 'checkPin':
      return { pinSet: pinSet };
    case 'setPin':
      if (!/^\d{4,8}$/.test(String(q.newPin || ''))) throw new Error('老闆密碼要 4～8 位數字');
      if (pinSet) checkPin_(q.pin);
      PropertiesService.getScriptProperties().setProperty('PIN_HASH', pinHash_(String(q.newPin)));
      return { pinSet: true };
    case 'saveMenu':
      return withLock_(function () { writeMenu_(sheet_(ss, '菜單'), q.menu); return {}; });
    case 'setShop':
      PropertiesService.getScriptProperties().setProperty('SHOP', String(q.shop || '').slice(0, 40));
      return { shop: shop_() };
    case 'addOrders':
      return withLock_(function () { return addOrders_(sheet_(ss, '訂單'), q.orders || []); });
    case 'getOrders':
      return { orders: getOrders_(sheet_(ss, '訂單'), +q.from, +q.to) };
    case 'voidOrder':
      return withLock_(function () { return voidOrder_(sheet_(ss, '訂單'), q.id, !!q.voided, owner || !pinSet); });
    case 'listWeb':
      return { orders: listWeb_(webSheet_(ss)) };
    case 'setWebStatus':
      return withLock_(function () { return setWebStatus_(webSheet_(ss), q.id, q.status, q.posId); });
    case 'listBatches':
      return { batches: listBatches_(sheet_(ss, '訂單')) };
    case 'deleteBatch':
      return withLock_(function () { return deleteBatch_(sheet_(ss, '訂單'), q.batch); });
  }
  throw new Error('不認識的動作：' + q.action);
}

// ───────── 實作 ─────────

function shop_() { return PropertiesService.getScriptProperties().getProperty('SHOP') || SHOP_NAME; }

function sheet_(ss, name) {
  var s = ss.getSheetByName(name);
  if (!s) throw new Error('找不到「' + name + '」工作表，請先執行 setup');
  return s;
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function rows_(sh) {
  var n = sh.getLastRow();
  if (n < 2) return [];
  return sh.getRange(2, 1, n - 1, ORDER_HEAD.length).getValues();
}

// 寫進儲存格的文字：= + - @ 開頭會被當成公式（匯入檔可能夾帶），前面加 ' 讓它變純文字
function txt_(v, max) {
  var s = String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').slice(0, max || 200);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function itemsText_(items) {
  return txt_((items || []).map(function (it) {
    var s = (it.cat ? it.cat + ' ' : '') + it.name + (it.variant ? '（' + it.variant + '）' : '');
    return s + '×' + it.qty;
  }).join('、'), 1000);
}

function addOrders_(sh, orders) {
  var seen = {};
  rows_(sh).forEach(function (r) { seen[String(r[0])] = 1; });
  if (!Array.isArray(orders) || orders.length > 500) throw new Error('一次最多 500 筆');
  var out = [], dup = 0, bad = 0;
  orders.forEach(function (o) {
    var id = String(o && o.id || ''), ts = +o.ts;
    if (!/^[\w:.|#\-]{1,100}$/.test(id) || !(ts > 946684800000 && ts < 4102444800000) || !isFinite(+o.total)) { bad++; return; }
    if (seen[id]) { dup++; return; }
    seen[id] = 1;
    var items = (Array.isArray(o.items) ? o.items.slice(0, 100) : []).map(function (it) {
      return { cat: String(it.cat || '').slice(0, 20), name: String(it.name || '').slice(0, 60), variant: String(it.variant || '').slice(0, 20), price: Math.round(+it.price || 0), qty: Math.round(+it.qty || 0) };
    });
    out.push([id, new Date(ts), CH[o.ch] || CH.other, DINE[o.dine] || '', PAY[o.pay] || '',
      Math.round(+o.total || 0), itemsText_(items), !!o.voided, o.ext ? '#' + String(o.ext).slice(0, 60) : '', txt_(o.batch, 40),
      items.length ? JSON.stringify(items) : '']);
  });
  if (out.length) sh.getRange(sh.getLastRow() + 1, 1, out.length, ORDER_HEAD.length).setValues(out);
  return { added: out.length, dup: dup, bad: bad };
}

function code_(map, v) {
  for (var k in map) if (map[k] === v) return k;
  return '';
}

function getOrders_(sh, from, to) {
  var res = [];
  rows_(sh).forEach(function (r) {
    var t = r[1] instanceof Date ? r[1].getTime() : +new Date(r[1]);
    if (!(t >= from && t < to)) return;
    var items = [];
    if (r[10]) { try { items = JSON.parse(r[10]); } catch (e) {} }
    res.push({ id: String(r[0]), ts: t, ch: code_(CH, r[2]) || 'other', dine: code_(DINE, r[3]), pay: code_(PAY, r[4]),
      total: +r[5] || 0, voided: r[7] === true || r[7] === 'TRUE', ext: String(r[8] || '').replace(/^#/, ''), batch: String(r[9] || ''), items: items });
  });
  return res;
}

function voidOrder_(sh, id, voided, owner) {
  var rows = rows_(sh);
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][0]) === String(id)) {
      var t = rows[i][1] instanceof Date ? rows[i][1].getTime() : +new Date(rows[i][1]);
      if (!owner && (!voided || Date.now() - t > 15 * 60000)) throw new Error('超過 15 分鐘的訂單要老闆密碼才能作廢');
      sh.getRange(i + 2, 8).setValue(voided); return { found: true };
    }
  }
  return { found: false };
}

function listBatches_(sh) {
  var b = {}, order = [];
  rows_(sh).forEach(function (r) {
    var k = String(r[9] || '');
    if (!k) return;
    var t = r[1] instanceof Date ? r[1].getTime() : +new Date(r[1]);
    if (!b[k]) { b[k] = { batch: k, ch: code_(CH, r[2]) || 'other', count: 0, total: 0, from: t, to: t }; order.push(k); }
    var x = b[k];
    x.count++; x.total += +r[5] || 0; x.from = Math.min(x.from, t); x.to = Math.max(x.to, t);
  });
  return order.reverse().map(function (k) { return b[k]; });
}

function deleteBatch_(sh, batch) {
  if (!batch) throw new Error('沒有指定批次');
  var rows = rows_(sh);
  var keep = rows.filter(function (r) { return String(r[9]) !== String(batch); });
  var removed = rows.length - keep.length;
  if (removed) {
    sh.getRange(2, 1, rows.length, ORDER_HEAD.length).clearContent();
    if (keep.length) sh.getRange(2, 1, keep.length, ORDER_HEAD.length).setValues(keep);
  }
  return { removed: removed };
}

function readMenu_(sh) {
  var n = sh.getLastRow();
  if (n < 2) return [];
  var vals = sh.getRange(2, 1, n - 1, MENU_HEAD.length).getValues();
  var cats = [], byName = {};
  vals.forEach(function (r) {
    var cn = String(r[0] || '').trim(), name = String(r[4] || '').trim();
    if (!cn || !name) return;
    var c = byName[cn];
    if (!c) {
      c = byName[cn] = { name: cn, short: String(r[1] || '').trim(), labels: [String(r[2] || '').trim(), String(r[3] || '').trim()].filter(String), items: [] };
      cats.push(c);
    }
    var prices = [r[5], r[6]].filter(function (v) { return v !== '' && v !== null && !isNaN(+v); }).map(Number);
    c.items.push({ name: name, prices: prices });
  });
  return cats;
}

function writeMenu_(sh, cats) {
  var out = [MENU_HEAD];
  (cats || []).forEach(function (c) {
    var l = c.labels || [];
    (c.items || []).forEach(function (it) {
      var p = it.prices || [];
      var n = function (v) { return v === '' || v == null || isNaN(+v) ? '' : Math.round(+v); };
      out.push([txt_(c.name, 30), txt_(c.short, 10), txt_(l[0], 10), txt_(l[1], 10), txt_(it.name, 60), p.length > 0 ? n(p[0]) : '', p.length > 1 ? n(p[1]) : '']);
    });
  });
  sh.clearContents();
  sh.getRange(1, 1, out.length, MENU_HEAD.length).setValues(out);
}


// ───────── 掃碼點餐 ─────────
var WEB_STATUS = { 'new': '新單', cooking: '製作中', done: '完成', cancel: '取消' };
var WEB_LIMIT_PER_MIN = 15;

function ensureWeb_(ss) {
  var s = ss.getSheetByName('線上點單');
  if (s) return s;
  s = ss.insertSheet('線上點單');
  s.getRange(1, 1, 1, WEB_HEAD.length).setValues([WEB_HEAD]).setFontWeight('bold');
  s.setFrozenRows(1);
  s.getRange('B:B').setNumberFormat('yyyy/mm/dd hh:mm');
  return s;
}

function webSheet_(ss) { return ensureWeb_(ss); }

function public_(q) {
  var ss = SpreadsheetApp.getActive();
  if (q.action === 'webStatus') {
    var rows = rows2_(webSheet_(ss));
    for (var i = rows.length - 1; i >= 0; i--) {
      if (String(rows[i][0]) === String(q.id) && String(rows[i][9]) === String(q.token)) {
        return { ok: true, status: code_(WEB_STATUS, rows[i][6]) || 'new', no: String(rows[i][11] || '') };
      }
    }
    throw new Error('找不到這張單');
  }
  return withLock_(function () { var r = placeOrder_(ss, q); r.ok = true; return r; });
}

// 只讀最近 WEB_SCAN 列（線上點單只看最近 12 小時，不用讀整張表）；回傳的 rows 附上 start（第一列的列號）
var WEB_SCAN = 400;
function rows2_(sh) {
  var n = sh.getLastRow();
  if (n < 2) { var e = []; e.start = 2; return e; }
  var start = Math.max(2, n - WEB_SCAN + 1);
  var rows = sh.getRange(start, 1, n - start + 1, WEB_HEAD.length).getValues();
  rows.start = start;
  return rows;
}

// 價格一律照試算表菜單重算，不採用顧客端送來的金額
function placeOrder_(ss, q) {
  var p = PropertiesService.getScriptProperties();
  // 同一個 cid 重送（顧客網路不穩按了再送一次）：回傳原本那張，不重複下單
  var cid = /^[0-9a-f]{16}$/.test(String(q.cid || '')) ? String(q.cid) : '';
  if (cid) {
    var old = rows2_(webSheet_(ss));
    for (var k = old.length - 1; k >= 0; k--) if (String(old[k][9]) === cid)
      return { id: String(old[k][0]), token: cid, no: String(old[k][11] || ''), total: +old[k][5] || 0, again: true };
  }
  var bucket = String(Math.floor(Date.now() / 60000)), cnt = 0;
  if (p.getProperty('WEB_MIN') === bucket) cnt = +(p.getProperty('WEB_CNT') || 0);
  if (cnt >= WEB_LIMIT_PER_MIN) throw new Error('目前點餐的人太多，請稍後再試，或直接跟店員點餐');
  var items = Array.isArray(q.items) ? q.items : [];
  if (!items.length || items.length > 30) throw new Error('品項數量不對');
  var menu = readMenu_(sheet_(ss, '菜單')), out = [], total = 0;
  items.forEach(function (it) {
    var cat = null, item = null;
    menu.forEach(function (c) { if (c.name === it.cat) c.items.forEach(function (x) { if (x.name === it.name) { cat = c; item = x; } }); });
    if (!item) throw new Error('菜單已更新，請重新整理頁面：' + String(it.name).slice(0, 20));
    if (!item.prices.length) throw new Error(item.name + ' 是時價，請直接跟店員點');
    var vi = 0;
    if (item.prices.length > 1) { vi = cat.labels.indexOf(String(it.variant || '')); if (vi < 0) throw new Error('請選擇 ' + item.name + ' 的口味'); }
    var qty = Math.round(+it.qty || 0);
    if (qty < 1 || qty > 20) throw new Error('數量要 1～20');
    var price = item.prices[vi];
    total += price * qty;
    out.push({ cat: cat.short || '', name: item.name, variant: item.prices.length > 1 ? cat.labels[vi] : '', price: price, qty: qty });
  });
  var dine = q.dine === 'out' ? 'out' : 'in';
  var who = String(q.who || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 20);
  if (!who) throw new Error(dine === 'in' ? '請填桌號' : '請填稱呼');
  var id = 'W' + Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 36).toString(36).toUpperCase();
  var token = cid || Utilities.getUuid().replace(/-/g, '').slice(0, 16);
  var now = new Date(), day = String(now.getFullYear() * 10000 + (now.getMonth() + 1) * 100 + now.getDate());
  var seq = p.getProperty('WEB_DAY') === day ? +(p.getProperty('WEB_SEQ') || 0) + 1 : 1;   // 單號每天從 1 開始
  p.setProperty('WEB_DAY', day); p.setProperty('WEB_SEQ', String(seq));
  var sh = webSheet_(ss);
  sh.getRange(sh.getLastRow() + 1, 1, 1, WEB_HEAD.length).setValues([[id, new Date(), txt_(who, 20), DINE[dine],
    itemsText_(out), total, WEB_STATUS['new'], txt_(q.note || '', 60), JSON.stringify(out), token, '', seq]]);
  p.setProperty('WEB_MIN', bucket); p.setProperty('WEB_CNT', String(cnt + 1));
  return { id: id, token: token, no: String(seq), total: total };
}

function listWeb_(sh) {
  var since = Date.now() - 12 * 3600e3;
  return rows2_(sh).filter(function (r) {
    var t = r[1] instanceof Date ? r[1].getTime() : +new Date(r[1]);
    var st = code_(WEB_STATUS, r[6]);
    return t > since && (st === 'new' || st === 'cooking');
  }).map(function (r) {
    var items = []; try { items = JSON.parse(r[8] || '[]'); } catch (e) {}
    return { id: String(r[0]), ts: r[1] instanceof Date ? r[1].getTime() : +new Date(r[1]), who: String(r[2]),
      dine: code_(DINE, r[3]) || 'in', no: String(r[11] || ''), total: +r[5] || 0, status: code_(WEB_STATUS, r[6]) || 'new', note: String(r[7] || ''), items: items };
  });
}

// 回傳 prev（改之前的狀態）。已完成或已取消的單不再改，避免兩支手機重複結帳
function setWebStatus_(sh, id, status, posId) {
  if (!WEB_STATUS[status]) throw new Error('狀態不對');
  var rows = rows2_(sh);
  for (var i = rows.length - 1; i >= 0; i--) {
    if (String(rows[i][0]) === String(id)) {
      var prev = code_(WEB_STATUS, rows[i][6]) || 'new', row = rows.start + i;
      if (prev === 'done' || prev === 'cancel') return { found: true, prev: prev, posId: String(rows[i][10] || '') };
      sh.getRange(row, 7).setValue(WEB_STATUS[status]);
      if (posId) sh.getRange(row, 11).setValue(String(posId).slice(0, 40));
      return { found: true, prev: prev };
    }
  }
  return { found: false };
}
