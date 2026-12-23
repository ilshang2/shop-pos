// 本機測試伺服器：靜態網頁 + POST /exec 交給模擬的 Apps Script
const http = require('http'), fs = require('fs'), path = require('path');
const { makeEnv } = require('./mock-gas');
const env = makeEnv({ KEY: 'testkey', SHOP: '測試小吃店' });
if (process.argv[2]) { const m = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')); env.ctx.DEFAULT_MENU = m.menu; env.P.SHOP = m.shop; }
env.ctx.setup();
if (process.env.DEMO) {   // 試玩用假資料：最近 30 天店內訂單＋外送
  const menu = JSON.parse(env.ctx.doPost({ postData: { contents: JSON.stringify({ key: 'testkey', action: 'getMenu' }) } }).getContent()).menu;
  const pick = a => a[Math.floor(Math.random() * a.length)], orders = [], d0 = new Date(); d0.setHours(0, 0, 0, 0);
  for (let d = -30; d <= 0; d++) for (let i = 0; i < 8 + Math.floor(Math.random() * 14); i++) {
    const ts = d0.getTime() + d * 864e5 + pick([11, 11, 12, 12, 12, 13, 17, 18, 18, 19, 19, 20]) * 36e5 + Math.floor(Math.random() * 36e5);
    if (ts > Date.now()) continue;
    const items = [];
    for (let j = 0; j < 1 + Math.floor(Math.random() * 3); j++) {
      const c = pick(menu), it = pick(c.items); if (!it.prices.length) continue;
      const vi = it.prices.length > 1 ? Math.floor(Math.random() * 2) : 0;
      items.push({ cat: c.short, name: it.name, variant: it.prices.length > 1 ? c.labels[vi] : '', price: it.prices[vi], qty: Math.random() < .2 ? 2 : 1 });
    }
    if (!items.length) continue;
    const ch = Math.random() < .08 ? pick(['uber', 'panda']) : 'store', tot = items.reduce((a, x) => a + x.price * x.qty, 0);
    orders.push(ch === 'store' ? { id: 'D' + orders.length, ts, ch, dine: Math.random() < .7 ? 'in' : 'out', pay: Math.random() < .8 ? 'cash' : 'mobile', total: tot, items }
      : { id: ch + ':demo' + orders.length, ts, ch, total: tot, ext: String(10000 + orders.length), batch: 'demo-' + ch });
  }
  env.ctx.doPost({ postData: { contents: JSON.stringify({ key: 'testkey', action: 'addOrders', orders }) } });
  console.log('已放入試玩資料 ' + orders.length + ' 筆');
}
const WEB = path.join(__dirname, '..', 'docs');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.json': 'application/json' };
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (req.method === 'POST' && u.pathname === '/exec') {
    let b = ''; req.on('data', c => b += c);
    req.on('end', () => {
      const out = env.ctx.doPost({ postData: { contents: b } });
      setTimeout(() => { res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }); res.end(out.getContent()); }, 300);
    });
    return;
  }
  if (req.method === 'GET' && u.pathname === '/exec') {
    const out = env.ctx.doGet({ parameter: Object.fromEntries(u.searchParams) });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' }); res.end(out.getContent()); return;
  }
  if (u.pathname === '/debug') { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(Object.fromEntries(env.sheets.map(s => [s.name, s.data])), null, 1)); return; }
  const f = path.join(WEB, u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname));
  if (!f.startsWith(WEB) || !fs.existsSync(f)) { res.writeHead(404); res.end('404'); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(8790, process.env.HOST || '127.0.0.1', () => {
  const h = process.env.PUBLIC_HOST || '127.0.0.1';
  console.log('http://' + h + ':8790/#api=' + encodeURIComponent('http://' + h + ':8790/exec') + '&key=testkey');
  console.log('點餐 http://' + h + ':8790/order.html#api=' + encodeURIComponent('http://' + h + ':8790/exec'));
});
