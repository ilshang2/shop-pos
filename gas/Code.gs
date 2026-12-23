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
  Logger.log('完成。');
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('🧾 收銀')
    .addItem('手機連線（QR Code）', 'showQr')
    .addItem('換新金鑰（舊手機要重新掃描）', 'resetKeyUi')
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
      '<textarea readonly style="width:100%;height:60px;font-size:11px">' + esc + '</textarea></div>' +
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

function resetKeyUi() {
  var ui = SpreadsheetApp.getUi();
  if (ui.alert('換新金鑰', '所有已連線的手機都要重新掃描 QR Code 才能用。確定要換？', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  resetKey();
  showQr();
}

// ───────── API ─────────

function doGet() {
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
    var key = PropertiesService.getScriptProperties().getProperty('KEY');
    if (!key || q.key !== key) throw new Error('金鑰不正確');
    r = handle_(q);
    r.ok = true;
  } catch (err) {
    r = { ok: false, error: String(err && err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(r)).setMimeType(ContentService.MimeType.JSON);
}

function handle_(q) {
  var ss = SpreadsheetApp.getActive();
  switch (q.action) {
    case 'ping':
      return { shop: shop_() };
    case 'getMenu':
      return { shop: shop_(), menu: readMenu_(sheet_(ss, '菜單')) };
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
      return withLock_(function () { return voidOrder_(sheet_(ss, '訂單'), q.id, !!q.voided); });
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

function itemsText_(items) {
  return (items || []).map(function (it) {
    var s = (it.cat ? it.cat + ' ' : '') + it.name + (it.variant ? '（' + it.variant + '）' : '');
    return s + '×' + it.qty;
  }).join('、');
}

function addOrders_(sh, orders) {
  var seen = {};
  rows_(sh).forEach(function (r) { seen[String(r[0])] = 1; });
  var out = [], dup = 0;
  orders.forEach(function (o) {
    var id = String(o.id || '');
    if (!id || seen[id]) { dup++; return; }
    seen[id] = 1;
    var items = (o.items || []).map(function (it) {
      return { cat: String(it.cat || ''), name: String(it.name || ''), variant: String(it.variant || ''), price: Math.round(+it.price || 0), qty: Math.round(+it.qty || 0) };
    });
    out.push([id, new Date(+o.ts), CH[o.ch] || CH.other, DINE[o.dine] || '', PAY[o.pay] || '',
      Math.round(+o.total || 0), itemsText_(items), !!o.voided, o.ext ? '#' + o.ext : '', String(o.batch || ''),
      items.length ? JSON.stringify(items) : '']);
  });
  if (out.length) sh.getRange(sh.getLastRow() + 1, 1, out.length, ORDER_HEAD.length).setValues(out);
  return { added: out.length, dup: dup };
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

function voidOrder_(sh, id, voided) {
  var rows = rows_(sh);
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][0]) === String(id)) { sh.getRange(i + 2, 8).setValue(voided); return { found: true }; }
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
      out.push([c.name, c.short || '', l[0] || '', l[1] || '', it.name, p.length > 0 ? p[0] : '', p.length > 1 ? p[1] : '']);
    });
  });
  sh.clearContents();
  sh.getRange(1, 1, out.length, MENU_HEAD.length).setValues(out);
}
