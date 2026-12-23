'use strict';
/* 掃碼點餐（顧客用）：讀試算表的公開菜單，送出後老闆的收銀 App 會收到。價格由試算表重算，付款在櫃台。
   網址：order.html#api=<Apps Script 部署網址>  （不含金鑰，顧客只能下單和查自己的單） */

const $ = s => document.querySelector(s);
const LS = {
  get(k, d) { try { const v = localStorage.getItem('order.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('order.' + k, JSON.stringify(v)); } catch (e) {} }
};
const money = n => '$' + Math.round(n).toLocaleString('en-US');
const ST = { 'new': '已送出，等店家接單', cooking: '製作中', done: '完成囉！請到櫃台取餐／付款', cancel: '這張單已取消，請洽櫃台' };

function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return e;
}

function readApi() {
  const h = new URLSearchParams(location.hash.slice(1)), a = h.get('api') || LS.get('api', '');
  if (!/^(https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec|http:\/\/(127\.0\.0\.1|localhost|192\.168\.\d+\.\d+)(:\d+)?\/exec)$/.test(a)) return '';
  LS.set('api', a);
  return a;
}
const API = readApi();
const O = { menu: LS.get('menu', null), shop: LS.get('shop', ''), cart: [], cat: 0, dine: 'in', who: LS.get('who', ''), sending: false };

let tt;
function toast(m, ms = 2600) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => t.classList.remove('on'), ms); }

async function post(action, data) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 30000);
  try {
    const r = await fetch(API, { method: 'POST', body: JSON.stringify(Object.assign({ action }, data)), signal: ctl.signal });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || '店家系統錯誤');
    return j;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('連線逾時，請再試一次');
    if (e instanceof TypeError) throw new Error('網路不穩，請再試一次');
    throw e;
  } finally { clearTimeout(t); }
}

// ───────── 菜單 ─────────
async function loadMenu() {
  if (!API) { $('#list').replaceChildren(el('p', { class: 'muted center', style: 'padding:40px 0' }, '這個點餐連結不完整，請重新掃描店內的 QR Code，或直接跟店員點餐。')); return; }
  if (O.menu) render();
  try {
    const r = await fetch(API + '?menu=1'), j = await r.json();
    if (!j.ok || !Array.isArray(j.menu)) throw new Error();
    O.menu = j.menu; O.shop = j.shop || ''; LS.set('menu', O.menu); LS.set('shop', O.shop);
    // 菜單改了：購物車裡已不存在的品項拿掉
    O.cart = O.cart.filter(x => findItem(x.cat, x.name));
    render();
  } catch (e) {
    if (!O.menu) $('#list').replaceChildren(el('p', { class: 'muted center', style: 'padding:40px 0' }, '讀不到菜單，請確認網路後重新整理，或直接跟店員點餐。'));
  }
}
function findItem(cat, name) {
  const c = (O.menu || []).find(x => x.name === cat);
  return c && c.items.find(x => x.name === name);
}

function render() {
  $('#shop').textContent = O.shop ? O.shop + '・掃碼點餐' : '掃碼點餐';
  document.title = $('#shop').textContent;
  const cats = (O.menu || []).filter(c => c.items.length);
  $('#chips').replaceChildren(...cats.map((c, i) => el('button', { class: 'chip', onclick: () => {
    document.getElementById('c' + i).scrollIntoView({ behavior: 'smooth' });
  } }, c.name)));
  $('#list').replaceChildren(...cats.flatMap((c, i) => [
    el('h2', { id: 'c' + i }, c.name),
    c.items.map(it => {
      let right;
      if (!it.prices.length) right = el('span', { class: 'off' }, '時價・請現場點');
      else if (it.prices.length > 1 && (c.labels || []).length >= it.prices.length)
        right = el('div', { style: 'display:flex;gap:6px' }, it.prices.map((p, vi) => addBtn(c, it, c.labels[vi], p)));
      else right = addBtn(c, it, '', it.prices[0]);
      return el('div', { class: 'item' }, el('div', { class: 'nm' }, it.name), right);
    })
  ].flat()));
  renderBar();
}
function addBtn(c, it, variant, price) {
  const n = O.cart.filter(x => x.cat === c.name && x.name === it.name && x.variant === variant).reduce((a, x) => a + x.qty, 0);
  return el('button', { class: 'add' + (n ? ' has' : ''), onclick: () => add(c, it, variant, price) },
    n ? '×' + n : '+ ' + money(price), variant ? el('b', null, variant) : null);
}
function add(c, it, variant, price) {
  O.cid = '';   // 購物車變了就是新的一張
  const f = O.cart.find(x => x.cat === c.name && x.name === it.name && x.variant === variant);
  if (f) { if (f.qty >= 20) return toast('同一樣最多 20 份'); f.qty++; }
  else { if (O.cart.length >= 30) return toast('品項太多了，請分兩張單'); O.cart.push({ cat: c.name, name: it.name, variant, price, qty: 1 }); }
  render();
}
const total = () => O.cart.reduce((a, x) => a + x.price * x.qty, 0);
const count = () => O.cart.reduce((a, x) => a + x.qty, 0);
function renderBar() {
  const n = count();
  $('#sum').replaceChildren(n ? money(total()) : '還沒選餐點', el('small', null, n ? '共 ' + n + ' 份' : '點品項旁的按鈕加入'));
  $('#next').disabled = !n;
}

// ───────── 送出 ─────────
function openSheet(content) { $('#panel').replaceChildren(content); $('#sheet').hidden = false; }
function closeSheet() { $('#sheet').hidden = true; }
$('#sheet').addEventListener('click', e => { if (e.target.id === 'sheet' && !O.sending) closeSheet(); });

function review() {
  if (!count()) return;
  const lines = O.cart.map(x => el('div', { class: 'line' },
    el('div', { class: 'nm' }, x.name + (x.variant ? '（' + x.variant + '）' : ''), el('div', { class: 'muted' }, money(x.price))),
    el('div', { class: 'qty' },
      el('button', { onclick: () => { x.qty--; if (x.qty <= 0) O.cart.splice(O.cart.indexOf(x), 1); render(); count() ? review() : closeSheet(); } }, '−'),
      el('b', null, x.qty),
      el('button', { onclick: () => { if (x.qty < 20) x.qty++; render(); review(); } }, '+'))));
  const who = el('input', { class: 'fld', value: O.who, maxlength: 20, inputmode: O.dine === 'in' ? 'numeric' : 'text',
    placeholder: O.dine === 'in' ? '例如 3' : '例如 王小姐、手機末三碼' });
  const note = el('input', { class: 'fld', maxlength: 60, placeholder: '例如：不要辣、不要蔥（可不填）' });
  const seg = el('div', { class: 'seg' },
    ['in', 'out'].map(d => el('button', { class: O.dine === d ? 'on' : '', onclick: () => { O.dine = d; O.who = who.value; review(); } }, d === 'in' ? '內用' : '外帶')));
  const err = el('div', { class: 'err' });
  const btn = el('button', { class: 'go full', onclick: () => send(who.value.trim(), note.value.trim(), btn, err) }, '送出點餐 ' + money(total()));
  openSheet(el('div', null,
    el('h3', null, '確認訂單', el('button', { onclick: closeSheet }, '繼續點')),
    lines, seg,
    el('label', { class: 't' }, O.dine === 'in' ? '桌號' : '稱呼（取餐時叫您）'), who,
    el('label', { class: 't' }, '備註'), note,
    btn, err,
    el('p', { class: 'muted center' }, '送出後請到櫃台付款；實際金額以店家為準')));
}
$('#next').addEventListener('click', review);

async function send(who, note, btn, err) {
  if (O.sending) return;
  if (!who) { err.textContent = O.dine === 'in' ? '請填桌號' : '請填稱呼'; return; }
  O.sending = true; btn.disabled = true; btn.textContent = '送出中…'; err.textContent = '';
  // 同一次點餐重送用同一個 cid，店家不會收到兩張
  if (!O.cid) O.cid = [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, '0')).join('');
  try {
    const j = await post('placeOrder', { cid: O.cid, who, dine: O.dine, note, items: O.cart.map(x => ({ cat: x.cat, name: x.name, variant: x.variant, qty: x.qty })) });
    O.who = who; LS.set('who', who);
    const last = { id: j.id, token: j.token, no: j.no, total: j.total, ts: Date.now(), items: O.cart.map(x => x.name + (x.variant ? '（' + x.variant + '）' : '') + '×' + x.qty) };
    LS.set('last', last);
    O.cart = []; O.cid = ''; render(); closeSheet();
    showStatus(last, 'new');
  } catch (e) {
    err.textContent = e.message;
    btn.disabled = false; btn.textContent = '再送一次';
    if (/菜單已更新/.test(e.message)) loadMenu();
  } finally { O.sending = false; }
}

// ───────── 進度 ─────────
let pollT;
function showStatus(last, st) {
  clearTimeout(pollT);
  const box = el('div', { class: 'done' },
    el('div', { class: 'muted' }, '您的單號（取餐叫號）'),
    el('div', { class: 'no' }, last.no),
    el('div', { class: 'st ' + st }, ST[st] || st),
    el('div', null, money(last.total)),
    el('p', { class: 'muted' }, last.items.join('、')),
    el('p', { class: 'muted' }, st === 'done' || st === 'cancel' ? '' : '這個畫面會自動更新，可以先放著'),
    el('button', { class: 'go full', onclick: () => { clearTimeout(pollT); if (st === 'done' || st === 'cancel') LS.set('last', null); closeSheet(); } }, '回菜單（再點一些）'));
  openSheet(box);
  if (st !== 'done' && st !== 'cancel') pollT = setTimeout(() => poll(last), 15000);
}
async function poll(last) {
  if ($('#sheet').hidden) return;
  try { const j = await post('webStatus', { id: last.id, token: last.token }); showStatus(last, j.status); }
  catch (e) { pollT = setTimeout(() => poll(last), 30000); }
}

loadMenu();
const last = LS.get('last', null);
if (last && Date.now() - last.ts < 4 * 3600e3 && API) { showStatus(last, 'new'); poll(last); }
