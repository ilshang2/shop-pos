'use strict';
/* 小店收銀：前端。資料存在店家自己的 Google 試算表（Apps Script 後端，見 gas/Code.gs）。 */

const VERSION = '1.3.2';
const NEED_BACKEND = 1.2;   // 試算表 Code.gs 最低版本
const $ = s => document.querySelector(s);
const LS = {
  get(k, d) { try { const v = localStorage.getItem('pos.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('pos.' + k, JSON.stringify(v)); } catch (e) {} }
};
const CH = { store: '店內', uber: 'Uber Eats', panda: 'foodpanda', other: '其他外送' };
const WK = '日一二三四五六';
const money = n => (n < 0 ? '-$' : '$') + Math.abs(Math.round(n)).toLocaleString('en-US');
const sum = os => os.reduce((a, o) => a + (+o.total || 0), 0);
const label = it => (it.cat ? it.cat + ' ' : '') + it.name + (it.variant ? '（' + it.variant + '）' : '');
const cartTotal = () => S.cart.reduce((a, x) => a + x.price * x.qty, 0);
const cartCount = () => S.cart.reduce((a, x) => a + (x.price < 0 ? 0 : x.qty), 0);
const int = v => parseInt(String(v ?? '').replace(/[^\d]/g, ''), 10) || 0;

function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return e;
}

// ───────── 狀態 ─────────
const S = {
  api: LS.get('api', ''), key: LS.get('key', ''),
  shop: LS.get('shop', '小店收銀'), menu: LS.get('menu', null),
  queue: LS.get('queue', []), today: LS.get('today', { day: 0, orders: [] }),
  cart: [], dine: 'in', cat: 0, view: 'pos', online: null,
  freq: LS.get('freq', {}), backend: null,
  recent: LS.get('recent', []),
  pin: LS.get('pin', ''), pinSet: LS.get('pinSet', null), unlockAt: 0, hiddenAt: 0
};
S.unlocked = !!S.pin;
const remembered = () => !!LS.get('pin', '');
const canSee = () => S.unlocked || S.pinSet === false;   // 看得到營業額
document.documentElement.classList.toggle('big', !!LS.get('big', false));

function readLink(str) {
  const i = String(str || '').indexOf('#');
  if (i < 0) return false;
  const h = new URLSearchParams(String(str).slice(i + 1));
  const a = h.get('api'), k = h.get('key');
  if (!a || !k || !/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)[:/])/.test(a)) return false;
  S.api = a; S.key = k; LS.set('api', a); LS.set('key', k);
  return true;
}

// ───────── 時間 ─────────
const dayStart = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const addDays = (t, n) => { const d = new Date(t); d.setDate(d.getDate() + n); return d.getTime(); };
const md = t => { const d = new Date(t); return (d.getMonth() + 1) + '/' + d.getDate() + '（' + WK[d.getDay()] + '）'; };
const hm = t => { const d = new Date(t); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
const ymd = t => { const d = new Date(t); return d.getFullYear() + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0'); };

// ───────── 後端 ─────────
async function api(action, data = {}, timeout = 30000) {
  if (!S.api || !S.key) throw new Error('還沒連線到試算表');
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(S.api, { method: 'POST', body: JSON.stringify(Object.assign({ action, key: S.key, pin: S.pin || undefined }, data)), signal: ctl.signal });
    let j;
    try { j = await r.json(); } catch (e) { throw new Error('試算表回應不正確（網址或部署設定有誤？）'); }
    if (!j.ok) {
      if (/老闆密碼不對|需要老闆密碼/.test(j.error || '')) lock(true);
      throw new Error(j.error || '試算表錯誤');
    }
    return j;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('連線逾時');
    if (e instanceof TypeError) throw new Error('連不上網路');
    throw e;
  } finally { clearTimeout(t); }
}

function todayOrders() {
  const d0 = dayStart(Date.now());
  const server = S.today.day === d0 ? S.today.orders : [];
  const ids = new Set(server.map(o => o.id));
  return server.concat(S.queue.filter(o => o.ts >= d0 && !ids.has(o.id)));
}

function renderTop() {
  $('#shop').textContent = S.shop;
  const os = todayOrders().filter(o => !o.voided);
  $('#today').textContent = canSee() ? '今日 ' + money(sum(os)) + '・' + os.length + ' 單' : '';
  const q = S.queue.length, sy = $('#sync');
  sy.textContent = !S.api ? '未連線' : q ? '⏳ ' + q + ' 筆待上傳' : S.online === false ? '離線' : '✓ 已同步';
  sy.className = (!S.api || q || S.online === false) ? 'warn' : '';
}

async function refreshToday() {
  if (!S.api || !canSee()) return renderTop();
  try {
    const d0 = dayStart(Date.now());
    const j = await api('getOrders', { from: d0, to: addDays(d0, 1) });
    S.today = { day: d0, orders: j.orders }; LS.set('today', S.today); S.online = true;
  } catch (e) { S.online = false; }
  renderTop();
}

let flushing = false;
async function flush() {
  if (flushing || !S.queue.length || !S.api) return renderTop();
  flushing = true;
  let again = false;
  try {
    const batch = S.queue.slice(0, 100);
    const sent = new Map(batch.map(o => [o.id, o.resync ? !o.voided : !!o.voided]));   // 上傳當下的作廢狀態
    await api('addOrders', { orders: batch });
    // 上傳途中按了作廢／恢復：補送一次，不然會被下面移出佇列而遺失
    for (const o of batch) {
      if (!!o.voided === sent.get(o.id)) continue;
      try { await api('voidOrder', { id: o.id, voided: !!o.voided }); delete o.resync; }
      catch (e) { o.resync = 1; sent.delete(o.id); LS.set('queue', S.queue); }
    }
    const done = new Set(batch.filter(o => sent.has(o.id)).map(o => o.id));
    const d0 = dayStart(Date.now());
    if (S.today.day !== d0) S.today = { day: d0, orders: [] };
    const have = new Set(S.today.orders.map(o => o.id));
    batch.forEach(o => { if (o.ts >= d0 && !have.has(o.id)) S.today.orders.push(o); });
    LS.set('today', S.today);
    S.queue = S.queue.filter(o => !done.has(o.id)); LS.set('queue', S.queue);
    S.online = true; again = S.queue.length > 0;
  } catch (e) { S.online = false; }
  finally { flushing = false; renderTop(); }
  if (again) flush();
}
setInterval(() => { if (S.queue.length) flush(); }, 20000);
addEventListener('online', flush);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { S.hiddenAt = Date.now(); return; }
  if (S.unlocked && !remembered() && S.hiddenAt && Date.now() - S.hiddenAt > 5 * 60000) lock();
  flush(); refreshToday();
});

// ───────── 共用介面 ─────────
let toastTimer, tapLock = 0;
function toast(msg, ms = 2600, action) {
  const t = $('#toast');
  t.replaceChildren(el('span', null, msg));
  if (action) t.append(el('button', { onclick: () => { t.classList.remove('on', 'act'); action.fn(); } }, action.label));
  t.classList.add('on'); t.classList.toggle('act', !!action);
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on', 'act'), ms);
}
const tapOk = () => Date.now() >= tapLock;   // 關掉視窗後 0.35 秒內的點擊不算（避免連點穿透到後面的品項）
function modal(title, body) {
  const m = $('#modal');
  m.replaceChildren(el('div', { class: 'sheet' }, el('div', { class: 'mh' }, el('b', null, title), el('button', { class: 'x', onclick: closeModal, 'aria-label': '關閉' }, '✕')), body));
  m.hidden = false;
  m.onclick = e => { if (e.target === m) closeModal(); };
  const f = m.querySelector('input:not([readonly])');
  if (f) setTimeout(() => f.focus(), 80);
}
function closeModal() { const m = $('#modal'); if (!m.hidden) tapLock = Date.now() + 350; m.hidden = true; m.replaceChildren(); }
function confirmBox(text, ok, fn) {
  modal('確認', el('div', null, el('p', null, text), el('button', { class: 'pay full danger', onclick: () => { closeModal(); fn(); } }, ok)));
}
function numInput(ph) { return el('input', { class: 'num', type: 'text', inputmode: 'numeric', pattern: '[0-9]*', placeholder: ph, autocomplete: 'off' }); }
function askAmount(title, cb) {
  const inp = numInput('金額');
  const go = () => { const v = int(inp.value); if (!v) return toast('請輸入金額'); closeModal(); cb(v); };
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  modal(title, el('div', null, inp, el('button', { class: 'pay full', onclick: go }, '加入')));
}

function lock(silent) {
  const was = S.unlocked;
  S.pin = ''; S.unlocked = false; LS.set('pin', '');
  renderTop();
  if (S.view !== 'pos') show(S.view);
  if (was && !silent) toast('已鎖上老闆專區');
}
function show(v) {
  if (S.unlocked && !remembered() && Date.now() - S.unlockAt > 15 * 60000) { S.pin = ''; S.unlocked = false; }
  S.view = v;
  for (const s of ['pos', 'rep', 'more']) $('#v-' + s).hidden = s !== v;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  $('#cart').hidden = v !== 'pos';
  if ((v === 'rep' || v === 'more') && !canSee()) renderLock(v);
  else if (v === 'rep') renderRep();
  else if (v === 'more') renderMore();
  if (v === 'pos') renderCart();
  scrollTo(0, 0);
}

// ───────── 收銀 ─────────
function freqList() {
  const out = [];
  Object.values(S.freq).sort((a, b) => b.k - a.k).forEach(f => {
    if (out.length >= 12) return;
    const c = (S.menu || []).find(x => x.name === f.c), it = c && c.items.find(x => x.name === f.n);
    if (!it) return;
    const vi = f.v ? (c.labels || []).indexOf(f.v) : 0;
    if (f.v && (vi < 0 || it.prices.length < 2)) return;
    out.push({ c, it, v: f.v, price: it.prices.length ? it.prices[vi] : null });
  });
  return out;
}
function renderChips() {
  const box = $('#chips'); box.replaceChildren();
  const chip = (i, name) => el('button', { class: 'chip' + (i === S.cat ? ' on' : ''), onclick: () => { S.cat = i; renderChips(); renderGrid(); } }, name);
  if (freqList().length >= 4) box.append(chip(-1, '⭐ 常用'));
  else if (S.cat < 0) S.cat = 0;
  (S.menu || []).forEach((c, i) => box.append(chip(i, c.name)));
}
function priceText(c, it) {
  const p = it.prices || [], l = c.labels || [];
  if (!p.length) return '時價';
  if (p.length === 1) return money(p[0]);
  return (l[0] || '') + ' ' + p[0] + '／' + (l[1] || '') + ' ' + p[1];
}
function renderGrid() {
  const g = $('#grid'); g.replaceChildren();
  if (!S.api) { g.append(setupCard()); return; }
  if (S.cat < 0) {
    freqList().forEach(f => g.append(el('button', { class: 'tile', onclick: () => { if (!tapOk()) return; if (f.v || f.price != null && f.it.prices.length === 1) addLine(f.c.short, f.it.name, f.v || '', f.price, f.c.name); else pick(f.c, f.it); } },
      el('b', null, (f.c.short ? f.c.short + ' ' : '') + f.it.name), el('small', null, f.v ? f.v + ' ' + money(f.price) : priceText(f.c, f.it)))));
    g.append(el('button', { class: 'tile add', onclick: customItem }, el('b', null, '＋ 自訂／折扣'), el('small', null, '輸入名稱與金額')));
    return;
  }
  const c = (S.menu || [])[S.cat];
  if (!c) { g.append(el('p', { class: 'empty' }, S.menu ? '菜單是空的，到「更多 → 編輯菜單」新增品項' : '讀取菜單中…')); return; }
  c.items.forEach(it => g.append(el('button', { class: 'tile', onclick: () => pick(c, it) }, el('b', null, it.name), el('small', null, priceText(c, it)))));
  g.append(el('button', { class: 'tile add', onclick: customItem }, el('b', null, '＋ 自訂／折扣'), el('small', null, '輸入名稱與金額')));
}
function pick(c, it) {
  if (!tapOk()) return;
  const p = it.prices || [], l = c.labels || [];
  if (!p.length) return askAmount(it.name + '　金額', v => addLine(c.short, it.name, '', v, c.name));
  if (p.length === 1) return addLine(c.short, it.name, '', p[0], c.name);
  modal(it.name, el('div', { class: 'choices' }, p.map((v, i) => {
    const name = l[i] || ('規格' + (i + 1));
    return el('button', { class: 'big', onclick: () => { closeModal(); addLine(c.short, it.name, name, v, c.name); } }, name, el('span', null, money(v)));
  })));
}
function customItem() {
  if (!tapOk()) return;
  let disc = false;
  const nm = el('input', { class: 'inp', placeholder: '品名，例如：加麵、飲料', autocomplete: 'off' });
  const amt = numInput('金額');
  const seg = el('div', { class: 'seg wide' });
  const setD = d => { disc = d; [...seg.children].forEach((b, i) => b.classList.toggle('on', i === (d ? 1 : 0))); nm.placeholder = d ? '折扣原因（可不填）' : '品名，例如：加麵、飲料'; };
  seg.append(el('button', { onclick: () => setD(false) }, '加一項'), el('button', { onclick: () => setD(true) }, '折扣（扣錢）'));
  modal('自訂品項／折扣', el('div', null, seg, nm, el('div', { style: 'height:8px' }), amt, el('button', { class: 'pay full', onclick: () => {
    const v = int(amt.value); if (!v) return toast('請輸入金額');
    closeModal(); addLine('', nm.value.trim() || (disc ? '折扣' : '自訂'), '', disc ? -v : v);
  } }, '加入')));
  setD(false);
}
function addLine(cat, name, variant, price, cn) {
  const f = S.cart.find(x => x.cat === cat && x.name === name && x.variant === variant && x.price === price);
  if (f) f.qty++; else S.cart.push({ cat, name, variant, price, qty: 1, cn: cn || '' });
  renderCart(true);
  if (navigator.vibrate) navigator.vibrate(12);
}
function renderCart(scrollEnd) {
  const box = $('#cart');
  box.hidden = S.view !== 'pos' || !S.api;
  const list = el('div', { class: 'lines' }, S.cart.map((x, i) => el('div', { class: 'line' },
    el('span', { class: 'nm' }, label(x)),
    el('button', { class: 'q', onclick: () => { x.qty--; if (x.qty <= 0) S.cart.splice(i, 1); renderCart(); }, 'aria-label': '減少' }, '－'),
    el('span', { class: 'qty' }, x.qty),
    el('button', { class: 'q', onclick: () => { x.qty++; renderCart(); }, 'aria-label': '增加' }, '＋'),
    el('span', { class: 'amt' }, money(x.price * x.qty)))));
  const dine = d => el('button', { class: S.dine === d ? 'on' : '', onclick: () => { S.dine = d; renderCart(); } }, d === 'in' ? '內用' : '外帶');
  box.replaceChildren(
    S.cart.length ? list : el('div', { class: 'hint' }, '點上方品項加入訂單',
      recentList().length ? el('button', { class: 'linkbtn', onclick: showRecent }, '↩ 剛結的單打錯了？') : null),
    el('div', { class: 'bar' },
      el('div', { class: 'seg' }, dine('in'), dine('out')),
      el('div', { class: 'tot' }, S.cart.length ? el('small', null, cartCount() + ' 份') : null, money(cartTotal())),
      S.cart.length ? el('button', { class: 'clear', onclick: () => confirmBox('清空目前這張訂單？', '清空', () => { S.cart = []; renderCart(); }) }, '清空') : null,
      el('button', { class: 'pay', disabled: !S.cart.length, onclick: checkout }, '結帳')));
  if (scrollEnd) list.scrollTop = list.scrollHeight;
  document.body.style.setProperty('--cart-h', (box.hidden ? 0 : box.offsetHeight) + 'px');
}
function checkout() {
  if (!tapOk()) return;
  const total = cartTotal();
  if (total <= 0) return toast('合計要大於 0（折扣太多了？）');
  let pay = 'cash', given = 0;
  const out = el('div', { class: 'change' });
  const inp = numInput('收多少現金（可不填）');
  const upd = () => {
    given = int(inp.value);
    out.textContent = given ? (given >= total ? '找零 ' + money(given - total) : '還差 ' + money(total - given)) : '';
    out.className = 'change' + (given && given < total ? ' bad' : '');
  };
  inp.addEventListener('input', upd);
  const quick = [['剛好', total], ['100', 100], ['500', 500], ['1000', 1000]].filter(([t, v]) => t === '剛好' || v > total);
  const cashBox = el('div', null, inp, el('div', { class: 'quick' }, quick.map(([t, v]) => el('button', { onclick: () => { inp.value = v; upd(); } }, t))), out);
  const seg = el('div', { class: 'seg wide' });
  const setPay = p => { pay = p; [...seg.children].forEach(b => b.classList.toggle('on', b.dataset.p === p)); cashBox.hidden = p !== 'cash'; };
  seg.append(el('button', { 'data-p': 'cash', onclick: () => setPay('cash') }, '現金'), el('button', { 'data-p': 'mobile', onclick: () => setPay('mobile') }, '行動支付'));
  modal('結帳', el('div', null,
    el('div', { class: 'bigtotal' }, money(total)),
    el('div', { class: 'muted center' }, (S.dine === 'in' ? '內用' : '外帶') + '・' + cartCount() + ' 份'),
    seg, cashBox,
    el('button', { class: 'pay full', onclick: () => {
      if (pay === 'cash' && given && given < total) return toast('收的錢不夠');
      finish(pay, pay === 'cash' ? given : 0);
    } }, '確認結帳')));
  setPay('cash');
}
function finish(pay, given) {
  if (!S.cart.length) return;
  const total = cartTotal();
  S.cart.forEach(x => {
    if (!x.cn || x.price < 0) return;
    const k = x.cn + '|' + x.name + '|' + x.variant, f = S.freq[k] || (S.freq[k] = { c: x.cn, n: x.name, v: x.variant, k: 0 });
    f.k += x.qty;
  });
  LS.set('freq', S.freq);
  const o = { id: 'S' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ts: Date.now(), ch: 'store',
    dine: S.dine, pay, total, items: S.cart.map(x => ({ cat: x.cat, name: x.name, variant: x.variant, price: x.price, qty: x.qty })) };
  S.queue.push(o); LS.set('queue', S.queue);
  if (S.webPending) {   // 線上點單結帳：標成完成，記下收銀編號
    const wid = S.webPending; S.webPending = null;
    api('setWebStatus', { id: wid, status: 'done', posId: o.id }).then(j => {
      if (j.prev === 'done' || j.prev === 'cancel')
        toast('注意：這張線上單' + (j.prev === 'done' ? '已經被另一支手機結過' : '已被取消') + '，剛剛這筆可能重複了', 15000, { label: '作廢這筆', fn: () => setVoid(o, true) });
      pollWeb();
    }).catch(() => toast('線上點單狀態沒更新到，請到「線上點單」再按一次結帳', 5000));
  }
  S.recent = S.recent.filter(x => x.ts > Date.now() - RECENT_MS).concat({ id: o.id, ts: o.ts, total: o.total, items: o.items });
  LS.set('recent', S.recent);
  closeModal(); S.cart = []; S.dine = 'in'; renderCart();
  const n = todayOrders().filter(x => x.ch === 'store' && !x.voided).length;
  toast((canSee() ? '第 ' + n + ' 單 ' : '已記錄 ') + money(total) + (given > total ? '，找零 ' + money(given - total) : '') + ' ✓', 10000, { label: '打錯了，作廢', fn: () => setVoid(o, true) });
  renderTop(); flush();
}

function setupCard() {
  const ta = el('textarea', { class: 'ta', style: 'min-height:90px', placeholder: '把設定連結貼在這裡' });
  return el('div', { class: 'card', style: 'grid-column:1/-1' },
    el('h3', null, '還沒連線到試算表'),
    el('p', null, '請用手機掃描試算表「🧾 收銀 → 手機連線」的 QR Code；如果已經複製了連結，按「貼上連結」。'),
    el('button', { class: 'btn main', onclick: async () => {
      try { ta.value = await navigator.clipboard.readText(); } catch (e) { return toast('讀不到剪貼簿，請長按下面的框框貼上'); }
      go();
    } }, '貼上連結'),
    ta,
    el('button', { class: 'btn', onclick: () => go() }, '連線'));
  function go() {
    if (!readLink(ta.value.trim())) return toast('連結格式不對');
    closeModal(); toast('已連線，讀取菜單中…'); start();
  }
}

// ───────── 老闆專區 ─────────
function bigToggle() {
  const on = !!LS.get('big', false);
  return el('button', { class: 'btn', onclick: () => { LS.set('big', !on); document.documentElement.classList.toggle('big', !on); show(S.view); } }, '大字模式：' + (on ? '開' : '關'));
}
function renderLock(target) {
  const v = $('#v-' + target);
  const pin = el('input', { class: 'num', type: 'password', inputmode: 'numeric', pattern: '[0-9]*', placeholder: '老闆密碼', autocomplete: 'off', maxlength: 8 });
  const pin2 = el('input', { class: 'num', type: 'password', inputmode: 'numeric', pattern: '[0-9]*', placeholder: '再輸入一次', autocomplete: 'off', maxlength: 8 });
  const rem = el('input', { type: 'checkbox', id: 'rem' });
  const setting = S.pinSet === false;
  const go = async btn => {
    const a = pin.value.trim();
    if (!/^\d{4,8}$/.test(a)) return toast('密碼要 4～8 位數字');
    if (setting && a !== pin2.value.trim()) return toast('兩次輸入不一樣');
    btn.disabled = true;
    try {
      if (setting) { await api('setPin', { newPin: a }); S.pinSet = true; LS.set('pinSet', true); repCache.clear(); }
      S.pin = a;
      await api('checkPin');
      S.unlocked = true; S.unlockAt = Date.now();
      if (rem.checked) LS.set('pin', a);
      toast(setting ? '老闆密碼設定好了' : '已解鎖');
      renderTop(); refreshToday(); show(target);
    } catch (e) { S.pin = ''; btn.disabled = false; toast(e.message); }
  };
  const btn = el('button', { class: 'pay full', onclick: () => go(btn) }, setting ? '設定密碼' : '解鎖');
  pin.addEventListener('keydown', e => { if (e.key === 'Enter' && !setting) go(btn); });
  v.replaceChildren(el('div', { class: 'mbody' },
    el('div', { class: 'card' },
      el('h3', null, '🔒 老闆專區'),
      el('p', null, setting ? '第一次使用，請老闆設定一組 4～8 位數字的密碼。報表、營業額、菜單、匯入都要這組密碼；員工只能結帳。' : '報表、營業額、菜單和匯入需要老闆密碼。'),
      pin, setting ? el('div', { style: 'height:8px' }) : null, setting ? pin2 : null,
      el('label', { class: 'f', for: 'rem', style: 'display:flex;gap:8px;align-items:center;font-size:15px;color:var(--ink)' }, rem, '這是老闆自己的手機，記住密碼'),
      btn,
      setting ? null : el('p', { class: 'muted' }, '忘記密碼：用電腦打開試算表 →「🧾 收銀 → 重設老闆密碼」。')),
    el('div', { class: 'center' }, bigToggle()),
    S.pinSet === null && !S.api ? null : el('p', { class: 'muted center' }, '小店收銀 ' + VERSION)));
  scrollTo(0, 0);
}

// ───────── 報表 ─────────
const R = { mode: 'day', anchor: dayStart(Date.now()) };
function range(mode, anchor) {
  const d = new Date(anchor);
  if (mode === 'day') { const s = dayStart(anchor); return [s, addDays(s, 1), addDays(s, -1)]; }
  if (mode === 'week') { const s = addDays(dayStart(anchor), -((d.getDay() + 6) % 7)); return [s, addDays(s, 7), addDays(s, -7)]; }
  return [new Date(d.getFullYear(), d.getMonth(), 1).getTime(), new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime(), new Date(d.getFullYear(), d.getMonth() - 1, 1).getTime()];
}
function rangeLabel(mode, s, e) {
  if (mode === 'day') return md(s);
  if (mode === 'week') return md(s) + ' – ' + md(addDays(e, -1));
  const d = new Date(s); return d.getFullYear() + ' 年 ' + (d.getMonth() + 1) + ' 月';
}
function shift(n) {
  if (R.mode === 'day') R.anchor = addDays(R.anchor, n);
  else if (R.mode === 'week') R.anchor = addDays(R.anchor, 7 * n);
  else { const d = new Date(R.anchor); R.anchor = new Date(d.getFullYear(), d.getMonth() + n, 1).getTime(); }
  renderRep();
}
function stats(orders) {
  const r = { total: 0, n: 0, ch: {}, dine: { in: [0, 0], out: [0, 0] }, pay: { cash: [0, 0], mobile: [0, 0] }, items: new Map(), hours: Array.from({ length: 24 }, () => [0, 0]), days: new Map(), disc: 0 };
  orders.filter(o => !o.voided).forEach(o => {
    r.total += o.total; r.n++;
    const c = r.ch[o.ch] || (r.ch[o.ch] = [0, 0]); c[0]++; c[1] += o.total;
    const d = dayStart(o.ts); r.days.set(d, (r.days.get(d) || 0) + o.total);
    if (o.ch !== 'store') return;
    if (r.dine[o.dine]) { r.dine[o.dine][0]++; r.dine[o.dine][1] += o.total; }
    if (r.pay[o.pay]) { r.pay[o.pay][0]++; r.pay[o.pay][1] += o.total; }
    const h = new Date(o.ts).getHours(); r.hours[h][0]++; r.hours[h][1] += o.total;
    (o.items || []).forEach(it => {
      if (it.price < 0) { r.disc += -it.price * it.qty; return; }
      const k = label(it); const x = r.items.get(k) || [0, 0]; x[0] += it.qty; x[1] += it.qty * it.price; r.items.set(k, x);
    });
  });
  return r;
}
let repSeq = 0;
const repCache = new Map();
async function renderRep() {
  const v = $('#v-rep'), seq = ++repSeq;
  const [s, e, p] = range(R.mode, R.anchor);
  const modeBtn = (m, t) => el('button', { class: R.mode === m ? 'on' : '', onclick: () => { R.mode = m; renderRep(); } }, t);
  const body = el('div', { class: 'rbody' }, el('p', { class: 'muted center' }, '讀取中…'));
  v.replaceChildren(el('div', { class: 'rhead' },
    el('div', { class: 'seg' }, modeBtn('day', '日報'), modeBtn('week', '週報'), modeBtn('month', '月報')),
    el('div', { class: 'nav' },
      el('button', { onclick: () => shift(-1), 'aria-label': '上一期' }, '◀'),
      el('button', { class: 'lbl', onclick: () => { R.anchor = dayStart(Date.now()); renderRep(); } }, rangeLabel(R.mode, s, e)),
      el('button', { onclick: () => shift(1), 'aria-label': '下一期' }, '▶'))), body);
  if (!S.api) { body.replaceChildren(el('p', { class: 'muted center' }, '還沒連線到試算表')); return; }
  const key = p + '-' + e;
  const draw = (orders, note) => {
    orders = orders.slice();
    const ids = new Set(orders.map(o => o.id));
    S.queue.forEach(o => { if (!ids.has(o.id) && o.ts >= p && o.ts < e) orders.push(Object.assign({ pending: true }, o)); });
    const cur = orders.filter(o => o.ts >= s && o.ts < e), prev = orders.filter(o => o.ts >= p && o.ts < s);
    body.replaceChildren(note ? el('p', { class: 'muted center' }, note) : '', ...reportCards(cur, prev, s, e));
  };
  if (S.pinSet === false) v.insertBefore(el('p', { class: 'err center' }, '還沒設老闆密碼，員工也看得到報表 →「更多」設定'), body);
  if (repCache.has(key)) draw(repCache.get(key), '更新中…');
  let orders;
  try { orders = (await api('getOrders', { from: p, to: e })).orders; }
  catch (err) {
    if (seq !== repSeq) return;
    if (repCache.has(key)) return draw(repCache.get(key), '目前連不上，顯示的是上次讀到的資料（' + err.message + '）');
    body.replaceChildren(el('p', { class: 'muted center' }, '讀不到資料：' + err.message), el('div', { class: 'center' }, el('button', { class: 'btn', onclick: renderRep }, '重試')));
    return;
  }
  if (repCache.size > 20) repCache.clear();
  repCache.set(key, orders);
  if (seq !== repSeq) return;
  draw(orders);
}
function bar(lbl, val, max, right, onclick) {
  return el('div', { class: 'brow' + (onclick ? ' tap' : ''), onclick },
    el('span', null, lbl), el('div', { class: 'b' }, el('i', { style: 'width:' + (max ? Math.max(val / max * 100, val ? 2 : 0) : 0) + '%' })), el('span', null, right));
}
function reportCards(cur, prev, s, e) {
  const r = stats(cur), pr = stats(prev), out = [];
  const word = { day: '昨天', week: '上週', month: '上月' }[R.mode];
  let delta = null;
  if (pr.total > 0) {
    const pct = Math.round((r.total - pr.total) / pr.total * 100);
    delta = el('span', { class: 'delta ' + (pct >= 0 ? 'up' : 'down') }, '比' + word + ' ' + (pct >= 0 ? '+' : '') + pct + '%');
  }
  const st = r.ch.store || [0, 0];
  out.push(el('div', { class: 'card' },
    el('h3', null, '營業額'),
    el('div', null, el('span', { class: 'kpi' }, money(r.total)), delta),
    el('div', { class: 'kv' }, el('span', null, '店內（' + st[0] + ' 單，客單 ' + money(st[0] ? st[1] / st[0] : 0) + '）'), el('span', null, money(st[1]))),
    ['uber', 'panda', 'other'].filter(k => r.ch[k]).map(k => el('div', { class: 'kv' }, el('span', null, CH[k] + '（' + r.ch[k][0] + ' 單）'), el('span', null, money(r.ch[k][1])))),
    el('div', { class: 'kv' }, el('span', null, '總單數'), el('span', null, r.n + ' 單')),
    R.mode !== 'day' ? (() => {
      const end = Math.min(e, addDays(dayStart(Date.now()), 1));
      const nd = Math.max(1, Math.round((end - s) / 864e5));
      const best = [...r.days.entries()].sort((a, b) => b[1] - a[1])[0];
      return [el('div', { class: 'kv' }, el('span', null, '平均每天（' + nd + ' 天）'), el('span', null, money(r.total / nd))),
        best ? el('div', { class: 'kv' }, el('span', null, '最好的一天 ' + md(best[0])), el('span', null, money(best[1]))) : null];
    })() : null));
  if (st[0]) out.push(el('div', { class: 'card' },
    el('h3', null, '店內'),
    el('div', { class: 'kv' }, el('span', null, '內用 ' + r.dine.in[0] + ' 單'), el('span', null, money(r.dine.in[1]))),
    el('div', { class: 'kv' }, el('span', null, '外帶 ' + r.dine.out[0] + ' 單'), el('span', null, money(r.dine.out[1]))),
    el('div', { class: 'kv' }, el('span', null, '現金'), el('span', null, money(r.pay.cash[1]))),
    el('div', { class: 'kv' }, el('span', null, '行動支付'), el('span', null, money(r.pay.mobile[1]))),
    r.disc ? el('div', { class: 'kv' }, el('span', null, '折扣合計'), el('span', null, '-' + money(r.disc))) : null));
  if (R.mode !== 'day') {
    const days = [];
    for (let d = s; d < e; d = addDays(d, 1)) days.push([d, r.days.get(d) || 0]);
    const max = Math.max(...days.map(x => x[1]));
    out.push(el('div', { class: 'card' }, el('h3', null, '每日營業額（點日期看明細）'),
      days.map(([d, v]) => bar(md(d), v, max, money(v), () => { R.mode = 'day'; R.anchor = d; renderRep(); }))));
  }
  const items = [...r.items.entries()].sort((a, b) => b[1][0] - a[1][0] || b[1][1] - a[1][1]);
  if (items.length) out.push(el('div', { class: 'card' }, el('h3', null, '品項排行（店內）'),
    items.slice(0, 40).map(([k, [q, a]], i) => el('div', { class: 'rank' }, el('b', null, i + 1), el('span', null, k), el('span', null, '×' + q), el('span', null, money(a))))));
  const hrs = r.hours.map((x, h) => [h, x]).filter(([, x]) => x[0]);
  if (hrs.length) {
    const max = Math.max(...hrs.map(([, x]) => x[0]));
    out.push(el('div', { class: 'card' }, el('h3', null, '尖峰時段（店內單數）'),
      hrs.map(([h, x]) => bar(h + ':00', x[0], max, x[0] + ' 單'))));
  }
  if (R.mode === 'day') {
    const list = cur.slice().sort((a, b) => b.ts - a.ts);
    out.push(el('div', { class: 'card' }, el('h3', null, '訂單明細（點一下可作廢）'),
      list.length ? list.map(o => el('button', { class: 'ord' + (o.voided ? ' void' : ''), onclick: () => orderDetail(o) },
        el('span', { class: 't' }, o.ch === 'store' ? hm(o.ts) : (hm(o.ts) === '00:00' ? '' : hm(o.ts))),
        el('span', null,
          o.ch !== 'store' ? el('span', { class: 'tag' }, CH[o.ch]) : el('span', { class: 'tag' }, (o.dine === 'out' ? '外帶' : '內用') + '・' + (o.pay === 'mobile' ? '行動' : '現金')),
          o.pending ? el('span', { class: 'tag' }, '待上傳') : null,
          el('small', null, (o.items || []).map(it => label(it) + '×' + it.qty).join('、') || (o.ext ? '#' + o.ext : ''))),
        el('span', { class: 'a' }, money(o.total)))) : el('p', { class: 'muted' }, '這天沒有訂單')));
  }
  out.push(el('div', { class: 'center' }, el('button', { class: 'btn main', onclick: () => shareReport(r, s, e) }, '分享這份報表（LINE）')));
  if (!r.n && R.mode !== 'day') out.splice(1, 0, el('p', { class: 'muted center' }, '這段期間沒有訂單'));
  return out;
}
function shareReport(r, s, e) {
  const title = { day: '營業日報', week: '營業週報', month: '營業月報' }[R.mode];
  const lines = [S.shop + '　' + rangeLabel(R.mode, s, e) + ' ' + title, '營業額 ' + money(r.total) + '（' + r.n + ' 單）'];
  for (const k of ['store', 'uber', 'panda', 'other']) if (r.ch[k]) lines.push('・' + CH[k] + ' ' + money(r.ch[k][1]) + '（' + r.ch[k][0] + ' 單）');
  if (r.ch.store) lines.push('內用 ' + r.dine.in[0] + ' 單／外帶 ' + r.dine.out[0] + ' 單', '現金 ' + money(r.pay.cash[1]) + '／行動支付 ' + money(r.pay.mobile[1]));
  const top = [...r.items.entries()].sort((a, b) => b[1][0] - a[1][0]).slice(0, 5);
  if (top.length) lines.push('熱銷：' + top.map(([k, [q]]) => k + '×' + q).join('、'));
  shareText(lines.join('\n'));
}
async function shareText(text) {
  if (navigator.share) { try { await navigator.share({ text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(text); toast('已複製，可以貼到 LINE'); }
  catch (e) { modal('報表文字（長按全選複製）', el('textarea', { class: 'ta', readonly: true }, text)); }
}
function orderDetail(o) {
  const body = el('div', null,
    el('p', { class: 'muted' }, ymd(o.ts) + ' ' + hm(o.ts) + '・' + CH[o.ch] + (o.ch === 'store' ? '・' + (o.dine === 'out' ? '外帶' : '內用') + '・' + (o.pay === 'mobile' ? '行動支付' : '現金') : '') + (o.ext ? '・#' + o.ext : '')),
    (o.items || []).map(it => el('div', { class: 'kv' }, el('span', null, label(it) + ' ×' + it.qty), el('span', null, money(it.price * it.qty)))),
    el('div', { class: 'kv' }, el('b', null, '合計'), el('b', null, money(o.total))),
    el('button', { class: 'pay full' + (o.voided ? '' : ' danger'), onclick: () => setVoid(o, !o.voided) }, o.voided ? '恢復這筆訂單' : '作廢這筆訂單'));
  modal(o.voided ? '訂單（已作廢）' : '訂單', body);
}
// 這支手機 15 分鐘內結的單（員工看不到報表，作廢要靠這裡）
const RECENT_MS = 15 * 60000;
function recentList() { const t = Date.now() - RECENT_MS; return S.recent.filter(o => o.ts > t && !o.voided); }
function showRecent() {
  const list = recentList().slice().reverse();
  if (!list.length) return toast('15 分鐘內沒有結帳紀錄');
  modal('最近結帳（15 分鐘內）', el('div', null,
    el('p', { class: 'muted' }, '打錯的單：按「作廢」，再重新點一次。超過 15 分鐘要請老闆用報表作廢。'),
    list.map(o => el('div', { class: 'rord' },
      el('div', null, el('b', null, hm(o.ts) + '　' + money(o.total)), el('div', { class: 'muted' }, (o.items || []).map(label).join('、'))),
      el('button', { class: 'btn danger', onclick: () => confirmBox(hm(o.ts) + ' 這張 ' + money(o.total) + ' 確定作廢？', '作廢', () => setVoid(o, true)) }, '作廢')))));
}
async function setVoid(o, v) {
  closeModal();
  const q = S.queue.find(x => x.id === o.id);
  if (q) { q.voided = v; LS.set('queue', S.queue); }
  else {
    try { await api('voidOrder', { id: o.id, voided: v }); }
    catch (e) { return toast('沒有成功：' + e.message); }
  }
  toast(v ? '已作廢' : '已恢復');
  repCache.clear();
  const rc = S.recent.find(x => x.id === o.id); if (rc) { rc.voided = v; LS.set('recent', S.recent); }
  renderCart();
  const t = S.today.orders.find(x => x.id === o.id); if (t) { t.voided = v; LS.set('today', S.today); }
  renderTop(); if (S.view === 'rep') renderRep();
}

// ───────── 更多 ─────────
function renderMore() {
  const v = $('#v-more');
  const shopIn = el('input', { class: 'inp', value: S.shop, maxlength: 40 });
  const month = el('input', { class: 'inp', type: 'month', value: new Date().toISOString().slice(0, 7) });
  const file = el('input', { type: 'file', accept: '.csv,.xlsx,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', hidden: true, onchange: () => { if (file.files[0]) onImportFile(file.files[0]); file.value = ''; } });
  v.replaceChildren(el('div', { class: 'mbody' },
    el('div', { class: 'card' }, el('h3', null, '匯入外送訂單（Uber Eats／foodpanda）'),
      el('p', { class: 'muted' }, '從商家後台下載訂單報表（CSV 或 Excel .xlsx），按下面按鈕選檔案。同一份檔案重複匯入不會重複計算。'),
      el('button', { class: 'btn main', onclick: () => file.click() }, '選擇檔案'), file,
      el('div', { id: 'imp' }),
      el('button', { class: 'btn', onclick: loadBatches }, '查看匯入紀錄'),
      el('div', { id: 'batches' })),
    el('div', { class: 'card' }, el('h3', null, '菜單'),
      el('p', { class: 'muted' }, '改價格、新增或刪除品項。也可以直接改試算表的「菜單」工作表。'),
      el('button', { class: 'btn main', onclick: renderMenuEditor }, '編輯菜單'),
      el('button', { class: 'btn', onclick: reloadMenu }, '重新讀取菜單')),
    el('div', { class: 'card' }, el('h3', null, '匯出（Excel 可開的 CSV）'),
      el('div', { class: 'row2' }, month, el('button', { class: 'btn main', onclick: () => exportCsv(month.value) }, '匯出'))),
    el('div', { class: 'card' }, el('h3', null, '店名'),
      el('div', { class: 'row2' }, shopIn, el('button', { class: 'btn', onclick: async () => {
        try { const j = await api('setShop', { shop: shopIn.value.trim() }); S.shop = j.shop; LS.set('shop', S.shop); renderTop(); toast('已更新店名'); }
        catch (e) { toast('沒有成功：' + e.message); }
      } }, '儲存'))),
    el('div', { class: 'card' }, el('h3', null, '連線'),
      el('div', { class: 'kv' }, el('span', null, '狀態'), el('span', { id: 'conn' }, S.api ? '檢查中…' : '未連線')),
      el('div', { class: 'kv' }, el('span', null, '待上傳'), el('span', null, S.queue.length + ' 筆')),
      el('p', { class: 'muted' }, '資料存在店家自己的 Google 試算表。換手機時，用同一個設定連結打開即可。'),
      S.queue.length ? el('button', { class: 'btn', onclick: () => { flush(); toast('上傳中…'); } }, '立即上傳') : null,
      el('button', { class: 'btn', onclick: () => { modal('更換設定連結', setupCard()); } }, '更換設定連結')),
    S.pinSet === false ? el('div', { class: 'card' }, el('h3', null, '老闆專區'),
      el('p', { class: 'err' }, '還沒設定老闆密碼，員工也看得到營業額和報表。'),
      el('button', { class: 'btn main', onclick: () => renderLock('more') }, '設定老闆密碼'),
      el('button', { class: 'btn', onclick: showSetupQr }, '📱 新增一支手機（顯示連線 QR Code）'),
      el('button', { class: 'btn', onclick: showOrderQr }, '🍜 顧客掃碼點餐 QR Code'),
      bigToggle()) :
    el('div', { class: 'card' }, el('h3', null, '老闆專區'),
      el('p', { class: 'muted' }, remembered() ? '這支手機已記住老闆密碼。' : '離開 15 分鐘或手機關螢幕 5 分鐘後會自動鎖上。'),
      el('button', { class: 'btn main', onclick: () => lock() }, '🔒 鎖上'),
      el('button', { class: 'btn', onclick: showSetupQr }, '📱 新增一支手機（顯示連線 QR Code）'),
      el('button', { class: 'btn', onclick: showOrderQr }, '🍜 顧客掃碼點餐 QR Code'),
      el('button', { class: 'btn', onclick: changePin }, '變更老闆密碼'),
      bigToggle()),
    S.backend && parseFloat(S.backend) < NEED_BACKEND ? el('p', { class: 'err center' }, '試算表程式是舊版（' + S.backend + '），請更新 Code.gs 並重新部署') : null,
    el('p', { class: 'muted center' }, '小店收銀 ' + VERSION + (S.backend ? '・試算表 ' + S.backend : ''))));
  if (S.api) api('ping').then(j => { S.backend = j.version || '1.0'; const c = $('#conn'); if (c) { c.textContent = '✓ 已連線（' + j.shop + '）'; c.className = 'ok'; } })
    .catch(e => { const c = $('#conn'); if (c) { c.textContent = e.message; c.className = 'err'; } });
}
async function showSetupQr() {
  const link = location.origin + location.pathname + '#api=' + encodeURIComponent(S.api) + '&key=' + encodeURIComponent(S.key);
  const box = el('div', { class: 'qrbox' }, '產生中…');
  const ta = el('textarea', { class: 'ta', readonly: true, style: 'min-height:70px;font-size:12px' }, link);
  modal('新增一支手機', el('div', null,
    el('p', { class: 'muted' }, '用另一支手機的相機掃這個 QR Code，用 Safari／Chrome 打開，再「加入主畫面」。這等於店裡的鑰匙，不要傳到群組。'),
    box, ta,
    el('button', { class: 'btn main', onclick: async e => {
      try { await navigator.clipboard.writeText(link); e.target.textContent = '已複製'; }
      catch (err) { ta.select(); toast('請長按框框複製'); }
    } }, '複製連結')));
  try {
    if (!window.QRCode) await loadScript('https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js');
    box.replaceChildren();
    new QRCode(box, { text: link, width: 240, height: 240, correctLevel: QRCode.CorrectLevel.M });
  } catch (e) { box.textContent = '需要網路才能產生 QR Code，可以先用下面的連結。'; }
}
const orderLink = () => location.origin + location.pathname.replace(/[^/]*$/, '') + 'order.html#api=' + encodeURIComponent(S.api);
async function showOrderQr() {
  const link = orderLink();
  const box = el('div', { class: 'qrbox' }, '產生中…');
  modal('顧客掃碼點餐', el('div', null,
    el('p', { class: 'muted' }, '把這個 QR Code 印出來貼在桌上或櫃台。顧客掃了就能點餐，送出後這裡會叮咚響。這個連結只能點餐，看不到營業額，可以公開。'),
    box, el('textarea', { class: 'ta', readonly: true, style: 'min-height:60px;font-size:12px' }, link),
    el('button', { class: 'btn main', onclick: async e => {
      try { await navigator.clipboard.writeText(link); e.target.textContent = '已複製'; } catch (err) { toast('請長按框框複製'); }
    } }, '複製連結'),
    el('a', { class: 'btn', href: link, target: '_blank', rel: 'noopener' }, '打開看看')));
  try {
    if (!window.QRCode) await loadScript('https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js');
    box.replaceChildren();
    new QRCode(box, { text: link, width: 240, height: 240, correctLevel: QRCode.CorrectLevel.M });
  } catch (e) { box.textContent = '需要網路才能產生 QR Code，可以先用下面的連結。'; }
}

// ───────── 掃碼點餐：收單 ─────────
S.web = []; S.webPending = null;
let webT, webOpen = false, actx;
const webSeen = new Set(LS.get('webSeen', []));
const webWho = o => o.dine === 'in' ? (/^\d+$/.test(o.who) ? o.who + ' 號桌' : '內用 ' + o.who) : '外帶・' + o.who;
const WEB_ST = { 'new': '新單', cooking: '製作中' };
addEventListener('pointerdown', () => {   // iPhone 要先碰過畫面才能出聲
  try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state !== 'running') actx.resume(); } catch (e) {}
});
function ding() {
  try {
    if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
    if (!actx) return;
    const t = actx.currentTime;
    [988, 1319, 988, 1319].forEach((f, i) => {
      const o = actx.createOscillator(), g = actx.createGain(), s = t + i * 0.28;
      o.frequency.value = f; o.connect(g); g.connect(actx.destination);
      g.gain.setValueAtTime(0.0001, s); g.gain.exponentialRampToValueAtTime(0.5, s + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, s + 0.5);
      o.start(s); o.stop(s + 0.55);
    });
  } catch (e) {}
}
async function pollWeb() {
  clearTimeout(webT);
  if (S.api && !document.hidden && parseFloat(S.backend || 0) >= 1.4) {
    try {
      const j = await api('listWeb');
      S.web = j.orders.sort((a, b) => a.ts - b.ts);
      S.web.forEach(o => { if (o.note === 'null' || o.note === 'undefined') o.note = ''; });
      const fresh = S.web.filter(o => o.status === 'new' && !webSeen.has(o.id));
      if (fresh.length) {
        fresh.forEach(o => webSeen.add(o.id)); LS.set('webSeen', [...webSeen].slice(-300));
        ding();
      }
      // 還沒接、也沒按「等一下」的新單都要跳大提醒（重開 App 也一樣）
      S.web.forEach(o => { if (o.status === 'new' && !webAck.has(o.id) && !alertQ.includes(o.id)) alertQ.push(o.id); });
      alertQ = alertQ.filter(id => S.web.some(o => o.id === id && o.status === 'new'));
      showAlert();
      renderWebBtn();
      if (webOpen && !$('#modal').hidden) showWeb(); else webOpen = false;
    } catch (e) {}
  }
  webT = setTimeout(pollWeb, 10000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) pollWeb(); });
// 新單大提醒：半個螢幕，按掉之前每 15 秒再響一次
let alertQ = [], alertT;
const webAck = new Set(LS.get('webAck', []));
function showAlert() {
  const box = $('#alert');
  clearInterval(alertT);
  const o = S.web.find(x => x.id === alertQ[0]);
  if (!o) { box.hidden = true; return; }
  alertT = setInterval(ding, 15000);
  const next = () => { webAck.add(o.id); LS.set('webAck', [...webAck].slice(-300)); alertQ.shift(); showAlert(); };
  box.replaceChildren(...[
    el('div', { class: 'ah' }, '📥 新的線上點單' + (alertQ.length > 1 ? '（還有 ' + (alertQ.length - 1) + ' 張）' : '')),
    el('div', { class: 'awho' }, webWho(o), o.no ? el('small', null, o.no + ' 號') : null),
    el('div', { class: 'aitems' }, o.items.map(x => label(x) + ' ×' + x.qty).join('、')),
    o.note ? el('div', { class: 'anote' }, '備註：' + o.note) : null,
    el('div', { class: 'atotal' }, money(o.total)),
    el('div', { class: 'abtns' },
      el('button', { class: 'aok', onclick: async () => { next(); await setWeb(o, 'cooking'); closeModal(); } }, '接單・開始做'),
      el('button', { class: 'alater', onclick: next }, '等一下'))].filter(Boolean));
  box.hidden = false;
}

function renderWebBtn() {
  const b = $('#webbtn'); if (!b) return;
  const n = S.web.length, nw = S.web.filter(o => o.status === 'new').length;
  b.hidden = !n; b.textContent = '📥 ' + n; b.classList.toggle('hot', nw > 0);
}
function showWeb() {
  webOpen = true;
  const list = S.web.length ? S.web.map(o => {
    const cancel = el('button', { class: 'btn danger', onclick: e => {
      if (e.target.dataset.sure) return setWeb(o, 'cancel');
      e.target.dataset.sure = 1; e.target.textContent = '確定取消？';
    } }, '取消');
    return el('div', { class: 'card web ' + o.status },
      el('div', { class: 'wh' }, el('b', null, webWho(o)), el('span', { class: 'wst' }, WEB_ST[o.status] || o.status), el('span', { class: 'muted' }, hm(o.ts) + (o.no ? '・' + o.no + ' 號' : ''))),
      el('div', { class: 'witems' }, o.items.map(x => el('div', null, label(x) + ' ×' + x.qty))),
      o.note ? el('div', { class: 'wnote' }, '備註：' + o.note) : null,
      el('div', { class: 'wtotal' }, money(o.total)),
      o.status === 'new' ? el('button', { class: 'btn main', onclick: () => setWeb(o, 'cooking') }, '接單・開始做') : null,
      el('button', { class: 'btn' + (o.status === 'cooking' ? ' main' : ''), onclick: () => webCheckout(o) }, '結帳'),
      cancel);
  }) : el('p', { class: 'muted center' }, '目前沒有待處理的線上點單');
  modal('線上點單', el('div', null, list,
    el('p', { class: 'muted center' }, '顧客送出後約 10 秒內會出現；結帳後會自動從這裡移除')));
}
async function setWeb(o, status) {
  try {
    const j = await api('setWebStatus', { id: o.id, status });
    if (j.prev === 'done' || j.prev === 'cancel') return webGone(o, j.prev);
    o.status = status;
    if (status === 'cancel') S.web = S.web.filter(x => x !== o);
    renderWebBtn(); showWeb();
    toast(status === 'cooking' ? '已接單，顧客手機會顯示「製作中」' : '已取消');
  } catch (e) { toast('沒成功：' + e.message); }
}
const webGone = (o, prev) => {
  S.web = S.web.filter(x => x.id !== o.id); renderWebBtn();
  toast(prev === 'done' ? '這張單另一支手機已經結過帳了' : '這張單已經取消了', 5000);
  if (webOpen && !$('#modal').hidden) showWeb();
};
async function webCheckout(o) {
  if (S.cart.length) return toast('收銀台上還有沒結帳的品項，請先結完或清空', 4000);
  try {   // 先跟試算表確認沒有被別支手機結掉／取消
    const j = await api('setWebStatus', { id: o.id, status: 'cooking' });
    if (j.prev === 'done' || j.prev === 'cancel') return webGone(o, j.prev);
  } catch (e) { return toast('連不上試算表，等一下再結：' + e.message, 4000); }
  S.cart = o.items.map(x => {
    const c = (S.menu || []).find(c => (c.short || '') === (x.cat || '') && c.items.some(i => i.name === x.name));
    return { cat: x.cat, name: x.name, variant: x.variant, price: x.price, qty: x.qty, cn: c ? c.name : '' };
  });
  S.dine = o.dine; S.webPending = o.id; webOpen = false;
  closeModal(); show('pos'); renderCart(); tapLock = 0; checkout();
}

function changePin() {
  const f = ph => el('input', { class: 'num', type: 'password', inputmode: 'numeric', pattern: '[0-9]*', placeholder: ph, autocomplete: 'off', maxlength: 8 });
  const a = f('目前的密碼'), b = f('新密碼（4～8 位數字）'), c = f('新密碼再輸入一次');
  modal('變更老闆密碼', el('div', null, a, el('div', { style: 'height:8px' }), b, el('div', { style: 'height:8px' }), c,
    el('button', { class: 'pay full', onclick: async () => {
      if (!/^\d{4,8}$/.test(b.value)) return toast('新密碼要 4～8 位數字');
      if (b.value !== c.value) return toast('兩次輸入不一樣');
      try { await api('setPin', { pin: a.value, newPin: b.value }); S.pin = b.value; if (remembered()) LS.set('pin', b.value); closeModal(); toast('密碼已變更'); }
      catch (e) { toast(e.message); }
    } }, '變更')));
}
async function reloadMenu() {
  try { const j = await api('getMenu'); S.menu = j.menu; S.shop = j.shop; LS.set('menu', S.menu); LS.set('shop', S.shop); S.cat = 0; renderChips(); renderGrid(); renderTop(); toast('菜單已更新'); }
  catch (e) { toast('沒有成功：' + e.message); }
}

function renderMenuEditor() {
  const draft = JSON.parse(JSON.stringify(S.menu || []));
  draft.forEach(c => { c.labels = c.labels || []; c.items.forEach(it => { it._1 = it.prices[0] ?? ''; it._2 = it.prices[1] ?? ''; }); });
  const v = $('#v-more'), box = el('div');
  const bind = (obj, k) => ({ value: obj[k] ?? '', oninput: e => { obj[k] = e.target.value; } });
  const draw = () => box.replaceChildren(...draft.map((c, ci) => el('div', { class: 'card' },
    el('div', { class: 'mc' }, el('input', Object.assign({ placeholder: '分類名稱' }, bind(c, 'name'))), el('input', Object.assign({ placeholder: '簡稱' }, bind(c, 'short')))),
    el('div', { class: 'mc2' },
      el('input', { placeholder: '規格1（例：小、原味）', value: c.labels[0] || '', oninput: e => { c.labels[0] = e.target.value; } }),
      el('input', { placeholder: '規格2（例：大、泡菜）', value: c.labels[1] || '', oninput: e => { c.labels[1] = e.target.value; } })),
    el('div', { class: 'mh2' }, el('span', null, '品名'), el('span', null, c.labels[0] || '價格'), el('span', null, c.labels[1] || '價格2'), el('span')),
    c.items.map((it, ii) => el('div', { class: 'mi' },
      el('input', Object.assign({ placeholder: '品名' }, bind(it, 'name'))),
      el('input', Object.assign({ inputmode: 'numeric', placeholder: '時價' }, bind(it, '_1'))),
      el('input', Object.assign({ inputmode: 'numeric', placeholder: '—' }, bind(it, '_2'))),
      el('button', { onclick: () => { c.items.splice(ii, 1); draw(); }, 'aria-label': '刪除' }, '×'))),
    el('div', { style: 'margin-top:8px' },
      el('button', { class: 'btn', onclick: () => { c.items.push({ name: '', prices: [], _1: '', _2: '' }); draw(); } }, '＋ 品項'),
      el('button', { class: 'btn danger', onclick: () => confirmBox('刪除「' + (c.name || '這個分類') + '」和裡面所有品項？', '刪除分類', () => { draft.splice(ci, 1); draw(); }) }, '刪除分類'),
      ci > 0 ? el('button', { class: 'btn', onclick: () => { draft.splice(ci - 1, 0, draft.splice(ci, 1)[0]); draw(); } }, '往前') : null))),
    el('button', { class: 'btn', onclick: () => { draft.push({ name: '', short: '', labels: [], items: [{ name: '', prices: [], _1: '', _2: '' }] }); draw(); } }, '＋ 新增分類'));
  draw();
  const save = async () => {
    const menu = draft.map(c => ({
      name: String(c.name || '').trim(), short: String(c.short || '').trim(), labels: (c.labels || []).map(s => String(s || '').trim()).filter(Boolean),
      items: c.items.map(it => ({ name: String(it.name || '').trim(), prices: [it._1, it._2].map(x => String(x ?? '').trim()).filter(x => x !== '').map(int) })).filter(it => it.name)
    })).filter(c => c.name && c.items.length);
    try { await api('saveMenu', { menu }); S.menu = menu; LS.set('menu', menu); S.cat = 0; renderChips(); renderGrid(); toast('菜單已儲存'); renderMore(); }
    catch (e) { toast('沒有成功：' + e.message); }
  };
  v.replaceChildren(el('div', { class: 'mbody' },
    el('p', { class: 'muted' }, '價格留空＝時價（結帳時輸入）；只填第一個價格＝單一價格。簡稱會加在品名前面，用來分辨同名品項（例：鍋燒、炒）。'),
    box,
    el('div', { class: 'savebar' }, el('button', { class: 'btn', onclick: renderMore }, '取消'), el('button', { class: 'btn main', onclick: save }, '儲存菜單'))));
  scrollTo(0, 0);
}

async function exportCsv(month) {
  if (!/^\d{4}-\d{2}$/.test(month || '')) return toast('請選月份');
  const [y, m] = month.split('-').map(Number);
  toast('匯出中…');
  let orders;
  try { orders = (await api('getOrders', { from: new Date(y, m - 1, 1).getTime(), to: new Date(y, m, 1).getTime() })).orders; }
  catch (e) { return toast('沒有成功：' + e.message); }
  const cell = v => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const rows = [['日期', '時間', '通路', '內用外帶', '付款', '金額', '品項', '狀態', '外部編號']];
  orders.sort((a, b) => a.ts - b.ts).forEach(o => rows.push([ymd(o.ts), hm(o.ts), CH[o.ch], o.dine === 'in' ? '內用' : o.dine === 'out' ? '外帶' : '',
    o.pay === 'cash' ? '現金' : o.pay === 'mobile' ? '行動支付' : '', o.total, (o.items || []).map(it => label(it) + '×' + it.qty).join('、'), o.voided ? '作廢' : '', o.ext]));
  const csv = '\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n');
  const name = '收銀紀錄-' + month + '.csv';
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  try {
    const f = new File([blob], name, { type: 'text/csv' });
    if (navigator.canShare && navigator.canShare({ files: [f] })) { await navigator.share({ files: [f] }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  toast('已匯出 ' + (rows.length - 1) + ' 筆');
}

// ───────── 匯入外送 ─────────
const CANCEL = /^(cancel+ed|已取消|取消|refunded|已退款|退款|failed|失敗|unfulfilled|未完成)$/i;
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

function parseDate(v) {
  let s = String(v ?? '').trim();
  if (!s) return NaN;
  if (/^\d{5}(\.\d+)?$/.test(s)) {           // Excel 日期序號
    const d = +s;
    if (d < 30000 || d > 80000) return NaN;
    const u = new Date(Math.round((d - 25569) * 86400000));
    return new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate(), u.getUTCHours(), u.getUTCMinutes(), u.getUTCSeconds()).getTime();
  }
  let off = null, m;
  if ((m = s.match(/(Z|\s?(UTC|GMT))$/i))) { off = 0; s = s.slice(0, m.index); }
  else if ((m = s.match(/(\d)([+-])(\d{2}):?(\d{2})$/)) && /[T\s]\d{1,2}:\d{2}/.test(s)) {
    off = (m[2] === '-' ? -1 : 1) * (+m[3] * 60 + +m[4]); s = s.slice(0, m.index + 1);
  }
  const pm = /下午|晚上|\bPM\b/i.test(s), am = /上午|早上|凌晨|\bAM\b/i.test(s);
  const mm = s.toLowerCase().match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?/);
  const n = s.match(/\d+/g) || [];
  let y, mo, d, rest;
  if (mm) {
    const yi = n.findIndex(x => x.length === 4); if (yi < 0) return NaN;
    const o = n.filter((_, i) => i !== yi); y = +n[yi]; mo = MON[mm[1]]; d = +o[0]; rest = o.slice(1);
  } else {
    if (n.length < 3) return NaN;
    if (n[0].length === 4) { y = +n[0]; mo = +n[1]; d = +n[2]; rest = n.slice(3); }
    else if (n[2].length === 4) { const a = +n[0], b = +n[1]; if (a > 12) { d = a; mo = b; } else { mo = a; d = b; } y = +n[2]; rest = n.slice(3); }
    else if (+n[0] >= 90 && +n[0] < 200) { y = +n[0] + 1911; mo = +n[1]; d = +n[2]; rest = n.slice(3); }
    else return NaN;
  }
  let h = +(rest[0] || 0); const mi = +(rest[1] || 0), se = +(rest[2] || 0);
  if (pm && h < 12) h += 12;
  if (am && h === 12) h = 0;
  if (!(y > 2000 && y < 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && h < 24 && mi < 60 && se < 61)) return NaN;
  return off !== null ? Date.UTC(y, mo - 1, d, h, mi, se) - off * 60000 : new Date(y, mo - 1, d, h, mi, se).getTime();
}
function parseAmount(v) {
  let s = String(v ?? '').trim();
  if (!s) return NaN;
  const neg = /^\(.*\)$/.test(s) || /^[^\d]*[-−]/.test(s);
  s = s.replace(/[^\d.]/g, '');
  if (!s) return NaN;
  const x = parseFloat(s);
  return isNaN(x) ? NaN : neg ? -x : x;
}

function decodeText(b) {
  if (b[0] === 0xFF && b[1] === 0xFE) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (b[0] === 0xFE && b[1] === 0xFF) return new TextDecoder('utf-16be').decode(b.subarray(2));
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b).replace(/^\ufeff/, ''); }
  catch (e) { return new TextDecoder('big5').decode(b); }
}
function parseCsv(s) {
  const first = s.split(/\r?\n/, 1)[0];
  const d = [',', '\t', ';'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"' && f === '') q = true;
    else if (c === d) { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows;
}
function loadScript(src) {
  return new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('讀 Excel 檔需要網路')); document.head.append(s); });
}
const colIdx = ref => { let n = 0; for (const ch of ref.match(/^[A-Z]+/)[0]) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
async function readXlsx(buf) {
  if (!window.JSZip) await loadScript('https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js');
  const zip = await JSZip.loadAsync(buf);
  const xml = async p => { const f = zip.file(p); return f ? new DOMParser().parseFromString(await f.async('string'), 'application/xml') : null; };
  const strs = [], sst = await xml('xl/sharedStrings.xml');
  if (sst) for (const si of sst.getElementsByTagName('si')) {
    let t = ''; for (const x of si.getElementsByTagName('t')) if (x.parentNode.nodeName !== 'rPh') t += x.textContent; strs.push(t);
  }
  let path = 'xl/worksheets/sheet1.xml';
  const wb = await xml('xl/workbook.xml'), rels = await xml('xl/_rels/workbook.xml.rels');
  if (wb && rels) {
    const sh = wb.getElementsByTagName('sheet')[0];
    const rid = sh && (sh.getAttribute('r:id') || sh.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id'));
    for (const r of rels.getElementsByTagName('Relationship')) if (r.getAttribute('Id') === rid) {
      const t = r.getAttribute('Target'); path = t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, '');
    }
  }
  const doc = await xml(path);
  if (!doc) throw new Error('讀不到 Excel 的工作表');
  const rows = [];
  for (const r of doc.getElementsByTagName('row')) {
    const row = []; let ci = 0;
    for (const c of r.getElementsByTagName('c')) {
      const ref = c.getAttribute('r'); if (ref) ci = colIdx(ref);
      const t = c.getAttribute('t'), v = c.getElementsByTagName('v')[0];
      row[ci] = t === 's' ? (strs[+(v && v.textContent)] ?? '') : t === 'inlineStr' ? [...c.getElementsByTagName('t')].map(x => x.textContent).join('') : (v ? v.textContent : '');
      ci++;
    }
    for (let i = 0; i < row.length; i++) if (row[i] === undefined) row[i] = '';
    const rn = +r.getAttribute('r'); if (rn) rows[rn - 1] = row; else rows.push(row);
  }
  for (let i = 0; i < rows.length; i++) if (!rows[i]) rows[i] = [];
  return rows;
}
async function readTable(file) {
  const buf = await file.arrayBuffer(), b = new Uint8Array(buf);
  if (b[0] === 0x50 && b[1] === 0x4B) return readXlsx(buf);
  if (b[0] === 0xD0 && b[1] === 0xCF) throw new Error('這是舊版 Excel（.xls），請在 Excel 另存成 .xlsx 或 CSV 再匯入');
  return parseCsv(decodeText(b));
}
function findHeader(rows) {
  let best = 0, score = -1;
  rows.slice(0, 15).forEach((r, i) => {
    const sc = r.filter(c => /[A-Za-z\u4e00-\u9fff]/.test(String(c)) && !/^\d/.test(String(c).trim())).length;
    if (sc > score) { score = sc; best = i; }
  });
  return best;
}
function rate(data, ci, fn) {
  const sample = data.slice(0, 60).map(r => r[ci]).filter(v => String(v ?? '').trim() !== '');
  return sample.length ? sample.filter(v => !isNaN(fn(v))).length / sample.length : 0;
}
function guess(head, data, ch) {
  const H = head.map(h => h.toLowerCase());
  const score = (h, kw) => kw.reduce((a, [k, w]) => a + (h.includes(k) ? w : 0), 0);
  const pickBest = (kw, ok) => {
    let bi = -1, bs = 0;
    H.forEach((h, i) => { const s = score(h, kw); if (s > bs && ok(i)) { bs = s; bi = i; } });
    return bi;
  };
  const mem = LS.get('map.' + ch, null), find = n => n ? head.indexOf(n) : -1;
  const dateKw = [['date', 5], ['日期', 5], ['time', 3], ['時間', 3], ['placed', 2], ['created', 2], ['建立', 2], ['下單', 2], ['received', 2], ['accepted', 1], ['訂單', 1]];
  const amtKw = [['sales', 4], ['銷售', 4], ['營業額', 4], ['total', 3], ['subtotal', 3], ['小計', 3], ['金額', 3], ['總計', 3], ['總額', 3], ['amount', 2], ['food', 2], ['餐點', 2], ['price', 1], ['價格', 1],
    ['fee', -4], ['費', -4], ['commission', -4], ['佣金', -4], ['tax', -3], ['稅', -3], ['id', -5], ['編號', -5], ['數量', -4], ['qty', -4], ['quantity', -4], ['discount', -3], ['折扣', -3], ['tip', -3], ['小費', -3]];
  const idKw = [['order id', 6], ['order no', 6], ['order number', 6], ['order #', 6], ['order_id', 6], ['訂單編號', 6], ['訂單號', 6], ['訂單id', 6], ['uuid', 3], ['編號', 3], ['id', 2]];
  let date = find(mem && mem.date), amount = find(mem && mem.amount), id = mem ? find(mem.id) : -2;
  if (date < 0) date = pickBest(dateKw, i => rate(data, i, parseDate) >= .6);
  if (date < 0) date = head.findIndex((_, i) => rate(data, i, parseDate) >= .8);
  if (amount < 0) amount = pickBest(amtKw, i => rate(data, i, parseAmount) >= .6);
  if (amount < 0) amount = head.findIndex((_, i) => i !== date && rate(data, i, parseAmount) >= .9);
  if (id === -2) id = pickBest(idKw, () => true);
  return { date, amount, id };
}
function buildImport(data, cols, ch) {
  const map = new Map(), occ = new Map();
  let bad = 0, cancel = 0, zero = 0;
  data.forEach(r => {
    if (r.some(c => CANCEL.test(String(c ?? '').trim()))) { cancel++; return; }
    const t = parseDate(r[cols.date]), a = parseAmount(r[cols.amount]);
    if (isNaN(t) || isNaN(a)) { bad++; return; }
    if (Math.round(a) === 0) { zero++; return; }
    const ext = cols.id >= 0 ? String(r[cols.id] ?? '').trim() : '';
    let k = ext;
    if (!k) { const base = t + '|' + Math.round(a); const c = (occ.get(base) || 0) + 1; occ.set(base, c); k = base + '|' + c; }
    const o = map.get(k);
    if (o) { o.total += a; o.ts = Math.min(o.ts, t); }
    else map.set(k, { id: ch + ':' + k, ts: t, ch, total: a, ext });
  });
  const orders = [...map.values()];
  orders.forEach(o => { o.total = Math.round(o.total); });
  return { orders, bad, cancel, zero };
}
async function onImportFile(file) {
  const box = $('#imp');
  box.replaceChildren(el('p', { class: 'muted' }, '讀取「' + file.name + '」中…'));
  let rows;
  try { rows = await readTable(file); } catch (e) { box.replaceChildren(el('p', { class: 'err' }, e.message)); return; }
  rows = rows.filter(r => r && r.some(c => String(c ?? '').trim() !== ''));
  if (rows.length < 2) { box.replaceChildren(el('p', { class: 'err' }, '檔案裡沒有資料')); return; }
  const hi = findHeader(rows);
  const head = rows[hi].map((h, i) => String(h ?? '').trim() || ('第 ' + (i + 1) + ' 欄'));
  const data = rows.slice(hi + 1);
  const all = (file.name + ' ' + head.join(' ')).toLowerCase();
  let ch = /uber/.test(all) ? 'uber' : /panda|熊貓/.test(all) ? 'panda' : LS.get('lastCh', 'uber');
  let cols = guess(head, data, ch);
  const opts = (sel, none) => [none ? el('option', { value: -1 }, '（不使用）') : el('option', { value: -1 }, '（請選擇）'), head.map((h, i) => el('option', { value: i, selected: i === sel }, h))];
  const chSel = el('select', { class: 'inp' }, ['uber', 'panda', 'other'].map(k => el('option', { value: k, selected: k === ch }, CH[k])));
  const dSel = el('select', { class: 'inp' }, opts(cols.date)), aSel = el('select', { class: 'inp' }, opts(cols.amount)), iSel = el('select', { class: 'inp' }, opts(cols.id, true));
  const prev = el('div', { class: 'card', style: 'background:var(--bg)' });
  const go = el('button', { class: 'pay full' }, '匯入');
  let built;
  const upd = () => {
    cols = { date: +dSel.value, amount: +aSel.value, id: +iSel.value }; ch = chSel.value;
    if (cols.date < 0 || cols.amount < 0) { prev.replaceChildren(el('p', { class: 'err' }, '請選日期欄和金額欄')); go.disabled = true; return; }
    built = buildImport(data, cols, ch);
    const os = built.orders, ts = os.map(o => o.ts);
    const skip = [built.bad && '無法辨識 ' + built.bad + ' 列', built.cancel && '已取消 ' + built.cancel + ' 列', built.zero && '金額為 0 的 ' + built.zero + ' 列'].filter(Boolean);
    prev.replaceChildren(
      el('div', { class: 'kv' }, el('span', null, '可匯入'), el('b', null, os.length + ' 筆')),
      os.length ? el('div', { class: 'kv' }, el('span', null, '日期'), el('span', null, md(Math.min(...ts)) + ' – ' + md(Math.max(...ts)))) : null,
      el('div', { class: 'kv' }, el('span', null, '合計'), el('b', null, money(sum(os)))),
      skip.length ? el('p', { class: 'muted' }, '略過：' + skip.join('、')) : null,
      os.length ? el('p', { class: 'muted' }, '第一筆：' + ymd(os[0].ts) + ' ' + hm(os[0].ts) + '　' + money(os[0].total) + (os[0].ext ? '　#' + os[0].ext : '')) : null);
    go.disabled = !os.length;
  };
  [chSel, dSel, aSel, iSel].forEach(s => s.addEventListener('change', upd));
  go.onclick = async () => {
    if (!built || !built.orders.length) return;
    const batch = 'B' + Date.now().toString(36);
    const orders = built.orders.map(o => Object.assign({ batch }, o));
    go.disabled = true; go.textContent = '匯入中…';
    let added = 0, dup = 0;
    try {
      for (let i = 0; i < orders.length; i += 200) {
        const j = await api('addOrders', { orders: orders.slice(i, i + 200) }, 60000);
        added += j.added; dup += j.dup;
      }
    } catch (e) { go.disabled = false; go.textContent = '匯入'; return toast('沒有成功：' + e.message); }
    LS.set('lastCh', ch);
    LS.set('map.' + ch, { date: head[cols.date], amount: head[cols.amount], id: cols.id >= 0 ? head[cols.id] : '' });
    box.replaceChildren(el('p', { class: 'ok' }, '完成：新增 ' + added + ' 筆' + (dup ? '，' + dup + ' 筆之前匯入過已略過' : '') + '。'));
    toast('匯入完成'); refreshToday(); loadBatches();
  };
  box.replaceChildren(
    el('p', null, el('b', null, file.name), el('span', { class: 'muted' }, '　共 ' + data.length + ' 列')),
    el('label', { class: 'f' }, '平台'), chSel,
    el('label', { class: 'f' }, '日期欄'), dSel,
    el('label', { class: 'f' }, '金額欄（要記營業額就選餐點金額／銷售額，要記實收就選撥款金額）'), aSel,
    el('label', { class: 'f' }, '訂單編號欄（有選的話，同一張訂單多列會合併，也能避免重複）'), iSel,
    prev, go);
  upd();
}
async function loadBatches() {
  const box = $('#batches'); if (!box) return;
  box.replaceChildren(el('p', { class: 'muted' }, '讀取中…'));
  try {
    const { batches } = await api('listBatches');
    box.replaceChildren(...(batches.length ? batches.map(b => el('div', { class: 'kv' },
      el('span', null, CH[b.ch] + '　' + md(b.from) + '–' + md(b.to) + '　' + b.count + ' 筆 ' + money(b.total)),
      el('button', { class: 'btn danger', onclick: () => confirmBox('刪除這次匯入的 ' + b.count + ' 筆' + CH[b.ch] + '訂單？', '刪除', async () => {
        try { const j = await api('deleteBatch', { batch: b.batch }); toast('已刪除 ' + j.removed + ' 筆'); loadBatches(); refreshToday(); }
        catch (e) { toast('沒有成功：' + e.message); }
      }) }, '刪除'))) : [el('p', { class: 'muted' }, '還沒有匯入紀錄')]));
  } catch (e) { box.replaceChildren(el('p', { class: 'err' }, e.message)); }
}

// ───────── 啟動 ─────────
async function start() {
  renderTop(); renderChips(); renderGrid(); renderCart();
  if (!S.api) return;
  try {
    const j = await api('getMenu');
    S.menu = j.menu; S.shop = j.shop; LS.set('menu', S.menu); LS.set('shop', S.shop); S.online = true;
    S.backend = j.version || '1.0'; S.pinSet = !!j.pinSet; LS.set('pinSet', S.pinSet);
    if (parseFloat(S.backend) < NEED_BACKEND) toast('試算表程式是舊版，部分功能不能用，請更新 Code.gs', 6000);
    if (S.cat >= S.menu.length) S.cat = 0;
  } catch (e) { S.online = false; if (!S.menu) toast('讀不到菜單：' + e.message, 5000); }
  renderTop(); renderChips(); renderGrid(); renderCart();
  flush(); refreshToday(); pollWeb();
}
document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => show(b.dataset.v)));
if (Object.keys(S.freq).length >= 4) S.cat = -1;
readLink(location.href);
start();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
