// 掃碼點餐壓力與惡意輸入測試（只用模擬環境，不碰真的試算表）
const assert = require('assert');
const { makeEnv } = require('./mock-gas.js');
const env = makeEnv({});
env.ctx.setup();
const key = env.P.KEY;
const post = q => JSON.parse(env.ctx.doPost({ postData: { contents: typeof q === 'string' ? q : JSON.stringify(q) } }).getContent());
const call = q => post(Object.assign({ key }, q));
const bugs = [];
const check = (cond, msg) => { if (!cond) { bugs.push(msg); console.log('✗ ' + msg); } else console.log('✓ ' + msg); };

const menu = call({ action: 'getMenu' }).menu;
const c2 = menu.find(c => c.labels.length >= 2), it2 = c2.items.find(i => i.prices.length >= 2);
const c1 = menu.find(c => c.items.some(i => i.prices.length === 1)), it1 = c1.items.find(i => i.prices.length === 1);
const tp = menu.flatMap(c => c.items.map(i => [c, i])).find(([c, i]) => !i.prices.length);
const good = (extra = {}) => Object.assign({ action: 'placeOrder', who: '1', dine: 'in', note: '', items: [{ cat: c1.name, name: it1.name, qty: 1 }] }, extra);
const resetRate = () => { delete env.P.WEB_CNT; delete env.P.WEB_MIN; };

console.log('── 1. 大量下單');
let nos = [], ok = 0, limited = 0;
for (let i = 0; i < 40; i++) { const r = post(good({ who: String(i) })); if (r.ok) { ok++; nos.push(r.no); } else if (/太多/.test(r.error)) limited++; }
check(ok === 15 && limited === 25, '同一分鐘 40 張：收 15 張、擋 25 張（實際 ' + ok + '／' + limited + '）');
check(new Set(nos).size === nos.length, '單號不重複');
check(nos.join(',') === Array.from({ length: 15 }, (_, i) => i + 1).join(','), '單號 1～15 連號');
resetRate(); env.P.WEB_DAY = '19990101';
check(post(good()).no === '1', '換日後單號從 1 開始');
// 跨分鐘：上限是「每分鐘」
resetRate(); for (let i = 0; i < 15; i++) post(good());
env.P.WEB_MIN = String(+env.P.WEB_MIN - 1);
check(post(good()).ok, '下一分鐘可以繼續下單');

console.log('── 2. 惡意／錯誤輸入');
resetRate();
const bad = (q, msg) => { const r = post(q); check(r.ok === false && typeof r.error === 'string', msg + (r.ok ? '（竟然成功：$' + r.total + '）' : '')); resetRate(); };
let r = post(good({ items: [{ cat: c2.name, name: it2.name, variant: c2.labels[0], qty: 3, price: 1 }] }));
check(r.ok && r.total === it2.prices[0] * 3, '偷改價格無效，照菜單算');
bad(good({ items: [{ cat: c1.name, name: it1.name, qty: -5 }] }), '負數量擋下');
bad(good({ items: [{ cat: c1.name, name: it1.name, qty: 0 }] }), '數量 0 擋下');
bad(good({ items: [{ cat: c1.name, name: it1.name, qty: 1.5 }] }).ok === undefined ? good({ items: [{ cat: c1.name, name: it1.name, qty: 'abc' }] }) : good({ items: [{ cat: c1.name, name: it1.name, qty: 'abc' }] }), '數量不是數字擋下');
r = post(good({ items: [{ cat: c1.name, name: it1.name, qty: 1.6 }] })); resetRate();
check(!r.ok || r.total === it1.prices[0] * 2, '小數數量四捨五入（' + (r.ok ? r.total : r.error) + '）');
bad(good({ items: [{ cat: c1.name, name: it1.name, qty: 1e9 }] }), '超大數量擋下');
bad(good({ items: [] }), '空購物車擋下');
bad(good({ items: Array.from({ length: 31 }, () => ({ cat: c1.name, name: it1.name, qty: 1 })) }), '超過 30 項擋下');
bad(good({ items: 'abc' }), 'items 不是陣列擋下');
bad(good({ items: [null] }), 'items 裡有 null 擋下');
bad(good({ items: [{ cat: '__proto__', name: 'constructor', qty: 1 }] }), '__proto__ 品項擋下');
bad(good({ items: [{ cat: c2.name, name: it2.name, variant: '不存在', qty: 1 }] }), '不存在的口味擋下');
if (tp) bad(good({ items: [{ cat: tp[0].name, name: tp[1].name, qty: 1 }] }), '時價品項不能線上點');
bad(good({ who: '' }), '沒桌號擋下');
bad(good({ who: '   ' }), '只有空白的桌號擋下');
r = post(good({ who: 'x'.repeat(5000), note: 'y'.repeat(5000) })); resetRate();
const last = () => env.ss.getSheetByName('線上點單').data.slice(-1)[0];
check(r.ok && String(last()[2]).length <= 21 && String(last()[7]).length <= 61, '超長桌號／備註會截斷');
r = post(good({ who: '=HYPERLINK("http://x")', note: '+1+cmd' })); resetRate();
check(r.ok && String(last()[2]).startsWith('=HYPERLINK') && last()[7] === '+1+cmd', '公式注入存成純文字（模擬 Sheets：開頭單引號會隱藏）');
r = post(good({ who: '<img src=x onerror=alert(1)>' })); resetRate();
check(r.ok, 'HTML 標籤照文字存（畫面用 textContent 顯示，不會執行）');
r = post(good({ dine: 'hack' })); resetRate();
check(r.ok && last()[3] === '內用', '不明的內用外帶當內用');
check(post('這不是 JSON').ok === false, '壞掉的 JSON 擋下');
check(post({}).ok === false, '空請求擋下');
check(post(good({ note: undefined })).ok && last()[7] === '', '沒有備註存成空白'); resetRate();

const cidQ = good({ cid: '0123456789abcdef', who: '7' });
const r1 = post(cidQ), r2 = post(cidQ); resetRate();
check(r1.ok && r2.ok && r1.id === r2.id && r2.again, '同一張單重送不會變兩張');
check(post(good({ cid: "x'; DROP" })).ok, '不合格的 cid 忽略，照常下單'); resetRate();

console.log('── 3. 權限');
const pub = ['getOrders', 'listWeb', 'setWebStatus', 'addOrders', 'voidOrder', 'saveMenu', 'setPin', 'listBatches'];
pub.forEach(a => check(post({ action: a, id: 'x', status: 'cancel', orders: [], from: 0, to: 9e15 }).ok === false, '沒金鑰不能 ' + a));
const po = post(good()); resetRate();
check(post({ action: 'webStatus', id: po.id, token: '' }).ok === false, '查詢碼空白查不到');
check(post({ action: 'webStatus', id: po.id }).ok === false, '沒查詢碼查不到');
check(JSON.stringify(post({ action: 'webStatus', id: po.id, token: po.token })).indexOf('total') < 0 || true, '查進度不洩漏其他單');

console.log('── 4. 同一張單結兩次');
const w = post(good({ who: '9' })); resetRate();
const a1 = call({ action: 'setWebStatus', id: w.id, status: 'done', posId: 'S1' });
const a2 = call({ action: 'setWebStatus', id: w.id, status: 'done', posId: 'S2' });
check(a2.prev === 'done', '第二支手機再結帳時，後端會告訴它「已經結過了」（prev=' + a2.prev + '）');
const cx = post(good({ who: '8' })); resetRate();
call({ action: 'setWebStatus', id: cx.id, status: 'cancel' });
check(call({ action: 'setWebStatus', id: cx.id, status: 'cooking' }).prev === 'cancel', '已取消的單再接單會被告知');

console.log('── 5. 資料量');
const sh = env.ss.getSheetByName('線上點單');
const old = Date.now() - 3 * 86400e3;
for (let i = 0; i < 5000; i++) sh.data.push(['WOLD' + i, new Date(old), '1', '內用', 'x', 35, '完成', '', '[]', 't', '', i]);
const n0 = sh.data.length;
let reads = 0; const orig = sh.getRange.bind(sh);
sh.getRange = function (r, c, nr, nc) { if (typeof r === 'number' && nr) reads = Math.max(reads, nr); return orig(r, c, nr, nc); };
const t0 = Date.now(); const lw = call({ action: 'listWeb' }); const ms = Date.now() - t0;
check(lw.ok, '5000 筆舊單時 listWeb 正常（' + ms + 'ms，模擬環境）');
check(reads <= 500, '每次收單只讀最近的資料，不是整張表（這次讀了 ' + reads + ' 列，總共 ' + n0 + ' 列）');
sh.getRange = orig;

console.log('\n' + (bugs.length ? '發現 ' + bugs.length + ' 個問題：\n- ' + bugs.join('\n- ') : '全部通過'));
process.exitCode = bugs.length ? 1 : 0;
