// 後端單元測試：直接呼叫 doPost
const assert = require('assert');
const { makeEnv } = require('./mock-gas');
const env = makeEnv({});
env.ctx.setup();
const KEY = env.P.KEY;
assert.ok(KEY && KEY.length === 32, '金鑰產生');
assert.deepStrictEqual(env.sheets.map(s => s.name).sort(), ['菜單', '訂單'].sort(), '空白預設工作表會刪掉');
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
console.log('全部通過');

// 部署網址：doGet 記下 /exec 網址後，link_ 會產生設定連結
env.ctx.ScriptApp.getService = () => ({ getUrl: () => 'https://script.google.com/macros/s/ABC/exec' });
env.ctx.doGet();
assert.strictEqual(env.P.URL, 'https://script.google.com/macros/s/ABC/exec');
assert.strictEqual(env.ctx.link_(), 'https://ilshang2.github.io/shop-pos/#api=https%3A%2F%2Fscript.google.com%2Fmacros%2Fs%2FABC%2Fexec&key=' + env.P.KEY);
env.ctx.ScriptApp.getService = () => ({ getUrl: () => 'https://script.google.com/macros/s/XYZ/dev' });
assert.ok(env.ctx.link_().includes('ABC'), '/dev 網址不能蓋掉已記住的 /exec');
console.log('部署網址測試通過');
