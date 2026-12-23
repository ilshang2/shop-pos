// 後端單元測試：直接呼叫 doPost
const assert = require('assert');
const { makeEnv } = require('./mock-gas');
const env = makeEnv({});
env.ctx.setup();
const KEY = env.P.KEY;
assert.ok(KEY && KEY.length === 32, '金鑰產生');
assert.deepStrictEqual(env.sheets.map(s => s.name).sort(), ['統計', '菜單', '訂單', '線上點單'].sort(), '空白預設工作表會刪掉');
const stats = env.ss.getSheetByName('統計');
assert.strictEqual(Object.keys(stats.formulas).length, 3, '統計表有 3 個公式');
assert.ok(Object.values(stats.formulas).every(f => f.startsWith('=QUERY(訂單!A:H,"select ') && f.endsWith('",1)')));
console.log('統計公式：', stats.formulas['2,1']);
const call = (q, key = KEY) => JSON.parse(env.ctx.doPost({ postData: { contents: JSON.stringify(Object.assign({ key }, q)) } }).getContent());

assert.strictEqual(call({ action: 'ping' }, 'wrong').ok, false, '錯金鑰要拒絕');
assert.strictEqual(call({ action: 'ping' }).shop, '範例小吃店');
const menu = call({ action: 'getMenu' }).menu;
assert.strictEqual(menu.length, 3); assert.deepStrictEqual(menu[0].labels, ['小', '大']); assert.deepStrictEqual(menu[2].items[2].prices, [], '時價=空陣列');
menu[0].items.push({ name: '1/2 麵', prices: [30] });
assert.ok(call({ action: 'saveMenu', menu }).ok);
assert.deepStrictEqual(call({ action: 'getMenu' }).menu, menu, '菜單存讀一致');

const t0 = new Date(2026, 11, 23, 11, 30).getTime();
const o1 = { id: 'S1', ts: t0, ch: 'store', dine: 'in', pay: 'cash', total: 280, items: [{ cat: '', name: '牛肉麵', variant: '大', price: 140, qty: 2 }] };
const o2 = { id: 'S2', ts: t0 + 3600e3, ch: 'store', dine: 'out', pay: 'mobile', total: 60, items: [{ cat: '', name: '四神湯', variant: '', price: 60, qty: 1 }], voided: true };
let r = call({ action: 'addOrders', orders: [o1, o2] });
assert.deepStrictEqual([r.added, r.dup], [2, 0]);
r = call({ action: 'addOrders', orders: [o1] });
assert.deepStrictEqual([r.added, r.dup], [0, 1], '重複上傳要略過');
const imp = [1, 2, 3].map(i => ({ id: 'uber:A' + i, ts: t0 + i * 1000, ch: 'uber', total: 100 * i, ext: '0012' + i, batch: 'B1' }));
r = call({ action: 'addOrders', orders: imp });
assert.strictEqual(r.added, 3);
let os = call({ action: 'getOrders', from: new Date(2026, 11, 23).getTime(), to: new Date(2026, 11, 24).getTime() }).orders;
assert.strictEqual(os.length, 5);
const g1 = os.find(o => o.id === 'S1');
assert.deepStrictEqual([g1.ch, g1.dine, g1.pay, g1.total, g1.voided, g1.ts], ['store', 'in', 'cash', 280, false, t0]);
assert.deepStrictEqual(g1.items, o1.items);
assert.strictEqual(os.find(o => o.id === 'S2').voided, true, '離線作廢要帶上去');
assert.strictEqual(os.find(o => o.id === 'uber:A1').ext, '00121', '外部編號前導 0 要保留');
assert.strictEqual(call({ action: 'getOrders', from: 0, to: t0 }).orders.length, 0, '區間外不回傳');
assert.ok(call({ action: 'voidOrder', id: 'S1', voided: true }).found);
assert.strictEqual(call({ action: 'getOrders', from: 0, to: 9e15 }).orders.find(o => o.id === 'S1').voided, true);
const b = call({ action: 'listBatches' }).batches;
assert.deepStrictEqual(b.map(x => [x.batch, x.ch, x.count, x.total]), [['B1', 'uber', 3, 600]]);
assert.strictEqual(call({ action: 'deleteBatch', batch: 'B1' }).removed, 3);
os = call({ action: 'getOrders', from: 0, to: 9e15 }).orders;
assert.deepStrictEqual(os.map(o => o.id), ['S1', 'S2'], '刪批次後其他資料保留');
assert.strictEqual(call({ action: 'nope' }).ok, false);
const row = env.ss.getSheetByName('訂單').data[1];
console.log('訂單第一列：', row.slice(0, 10).map(v => v instanceof Date ? v.toISOString() : v).join(' | '));
// 版本、公式注入、格式驗證
assert.strictEqual(call({ action: 'ping' }).version, env.ctx.VERSION);
r = call({ action: 'addOrders', orders: [
  { id: 'X1', ts: t0, ch: 'uber', total: 50, ext: '=HYPERLINK("http://evil")', batch: '=1+1', items: [{ name: '=IMPORTXML("http://x","//a")', price: 50, qty: 1 }] },
  { id: 'bad id with space', ts: t0, total: 1 }, { id: 'X2', ts: 0, total: 1 }, { id: 'X3', ts: t0, total: 'abc' }] });
assert.deepStrictEqual([r.added, r.bad], [1, 3], '格式不對的要擋');
assert.strictEqual(env.ctx.txt_('=1+1'), "'=1+1"); assert.strictEqual(env.ctx.txt_('-5'), "'-5"); assert.strictEqual(env.ctx.txt_('牛肉麵'), '牛肉麵');
assert.ok(env.ctx.itemsText_([{ name: '=IMPORTXML()', qty: 1 }]).startsWith("'="), '品項文字以公式開頭要加 \'');
const xr = env.ss.getSheetByName('訂單').data.find(x => x[0] === 'X1');
assert.ok(String(xr[8]).startsWith('#'), '外部編號前面有 #，不會變公式');
const m2 = call({ action: 'getMenu' }).menu; m2[0].items[0].name = '=1+1'; call({ action: 'saveMenu', menu: m2 });
assert.strictEqual(env.ss.getSheetByName('菜單').data[1][4], '=1+1', '菜單公式字樣存成純文字（讀回來原樣）');
assert.strictEqual(call({ action: 'addOrders', orders: Array(501).fill(o1) }).ok, false, '一次超過 500 筆要拒絕');
console.log('全部通過');

// 部署網址：doGet 記下 /exec 網址後，link_ 會產生設定連結
env.ctx.ScriptApp.getService = () => ({ getUrl: () => 'https://script.google.com/macros/s/ABC/exec' });
env.ctx.doGet();
assert.strictEqual(env.P.URL, 'https://script.google.com/macros/s/ABC/exec');
assert.strictEqual(env.ctx.link_(), 'https://ilshang2.github.io/shop-pos/#api=https%3A%2F%2Fscript.google.com%2Fmacros%2Fs%2FABC%2Fexec&key=' + env.P.KEY);
env.ctx.ScriptApp.getService = () => ({ getUrl: () => 'https://script.google.com/macros/s/XYZ/dev' });
assert.ok(env.ctx.link_().includes('ABC'), '/dev 網址不能蓋掉已記住的 /exec');
console.log('部署網址測試通過');

// 老闆密碼
const call2 = q => call(q);
assert.strictEqual(call2({ action: 'ping' }).pinSet, false);
assert.ok(call2({ action: 'getOrders', from: 0, to: 9e15 }).ok, '還沒設密碼時報表可讀（App 會要求先設）');
assert.strictEqual(call2({ action: 'setPin', newPin: '12' }).ok, false, '密碼太短');
assert.ok(call2({ action: 'setPin', newPin: '246810' }).ok);
assert.strictEqual(call2({ action: 'ping' }).pinSet, true);
assert.strictEqual(call2({ action: 'getOrders', from: 0, to: 9e15 }).error, '需要老闆密碼');
assert.ok(call2({ action: 'getOrders', from: 0, to: 9e15, pin: '246810' }).ok);
assert.strictEqual(call2({ action: 'setPin', newPin: '1111' }).ok, false, '改密碼要舊密碼');
assert.strictEqual(call2({ action: 'saveMenu', menu: [] }).ok, false, '員工不能改菜單');
assert.ok(call2({ action: 'getMenu' }).ok && call2({ action: 'addOrders', orders: [] }).ok, '員工可讀菜單、結帳');
// 員工作廢：15 分鐘內可以，舊單不行
const now = Date.now();
call2({ action: 'addOrders', orders: [{ id: 'N1', ts: now - 60000, ch: 'store', total: 50 }, { id: 'N2', ts: now - 3600e3, ch: 'store', total: 50 }] });
assert.ok(call2({ action: 'voidOrder', id: 'N1', voided: true }).ok, '員工可作廢剛結的單');
assert.strictEqual(call2({ action: 'voidOrder', id: 'N1', voided: false }).ok, false, '員工不能恢復');
assert.strictEqual(call2({ action: 'voidOrder', id: 'N2', voided: true }).ok, false, '員工不能作廢舊單');
assert.ok(call2({ action: 'voidOrder', id: 'N2', voided: true, pin: '246810' }).ok, '老闆可以');
// 連錯 5 次鎖住
for (let i = 0; i < 5; i++) call2({ action: 'getOrders', from: 0, to: 1, pin: '0000' });
assert.ok(/錯太多次/.test(call2({ action: 'getOrders', from: 0, to: 1, pin: '246810' }).error), '鎖住時正確密碼也不行');
env.P.FAIL_UNTIL = String(Date.now() - 1);
assert.ok(call2({ action: 'getOrders', from: 0, to: 1, pin: '246810' }).ok, '時間到解鎖');
assert.ok(!JSON.stringify(env.P).includes('246810'), '密碼不能明文存');
console.log('老闆密碼測試通過');

// 公開唯讀菜單
const pm = JSON.parse(env.ctx.doGet({ parameter: { menu: '1' } }).getContent());
assert.ok(pm.ok && Array.isArray(pm.menu) && pm.menu.length > 0, '唯讀菜單可讀');
assert.ok(!JSON.stringify(pm).includes('訂單') && !('orders' in pm), '不含訂單');
assert.ok(/運作中/.test(env.ctx.doGet({ parameter: {} }).getContent()), '一般 doGet 不變');
console.log('唯讀菜單測試通過');

// 掃碼點餐
const pub = q => JSON.parse(env.ctx.doPost({ postData: { contents: JSON.stringify(q) } }).getContent());
const mm = call({ action: 'getMenu', pin: '246810' }).menu;
const c2 = mm.find(c => c.labels.length >= 2 && c.items.some(i => i.prices.length >= 2));
const it2 = c2.items.find(i => i.prices.length >= 2);
const c1 = mm.find(c => c.items.some(i => i.prices.length === 1)); const it1 = c1.items.find(i => i.prices.length === 1);
let po = pub({ action: 'placeOrder', who: '5', dine: 'in', note: '不要辣', items: [
  { cat: c2.name, name: it2.name, variant: c2.labels[1], qty: 2, price: 1 },
  { cat: c1.name, name: it1.name, qty: 1 }] });
assert.ok(po.ok, JSON.stringify(po));
assert.strictEqual(po.total, it2.prices[1] * 2 + it1.prices[0], '金額照菜單重算，不採用顧客價格');
assert.strictEqual(pub({ action: 'placeOrder', who: '', items: [{ cat: c1.name, name: it1.name, qty: 1 }] }).ok, false, '要桌號');
assert.strictEqual(pub({ action: 'placeOrder', who: '1', items: [{ cat: c2.name, name: it2.name, qty: 1 }] }).ok, false, '多規格要選口味');
assert.strictEqual(pub({ action: 'placeOrder', who: '1', items: [{ cat: c1.name, name: '不存在', qty: 1 }] }).ok, false);
assert.strictEqual(pub({ action: 'placeOrder', who: '1', items: [{ cat: c1.name, name: it1.name, qty: 99 }] }).ok, false, '數量上限');
assert.strictEqual(pub({ action: 'getOrders', from: 0, to: 9e15 }).ok, false, '沒金鑰不能讀訂單');
assert.strictEqual(pub({ action: 'webStatus', id: po.id, token: po.token }).status, 'new');
assert.strictEqual(pub({ action: 'webStatus', id: po.id, token: 'x' }).ok, false, '查詢碼不對不能查');
let lw = call({ action: 'listWeb' }).orders;
assert.ok(lw.length === 1 && lw[0].who === '5' && lw[0].items.length === 2 && lw[0].note === '不要辣');
assert.strictEqual(po.no, '1', '當天第一張單號 1'); assert.strictEqual(lw[0].no, '1');
call({ action: 'setWebStatus', id: po.id, status: 'cooking' });
assert.strictEqual(pub({ action: 'webStatus', id: po.id, token: po.token }).status, 'cooking');
call({ action: 'setWebStatus', id: po.id, status: 'done', posId: 'S123' });
assert.strictEqual(call({ action: 'listWeb' }).orders.length, 0, '完成的不再列出');
assert.strictEqual(call({ action: 'setWebStatus', id: po.id, status: 'zzz' }).ok, false);
assert.ok(!(env.ss.getSheetByName('訂單').data.some(r => String(r[0]).startsWith('W'))), '線上點單不進營業額');
// 每分鐘上限
env.P.WEB_CNT = '15';
assert.ok(/太多/.test(pub({ action: 'placeOrder', who: '1', items: [{ cat: c1.name, name: it1.name, qty: 1 }] }).error));
console.log('掃碼點餐測試通過');
