// 在 Node 裡模擬 Apps Script（SpreadsheetApp 等），載入真正的 gas/Code.gs 來測試
const fs = require('fs'), path = require('path'), vm = require('vm'), crypto = require('crypto');

function coerce(v) {
  if (typeof v === 'string' && v[0] === "'") return v.slice(1);   // Sheets：' 開頭存成純文字
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()) && v.trim().length < 16) return Number(v);
  return v;
}
class Range {
  constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); }
  getValues() {
    const out = [];
    for (let i = 0; i < this.nr; i++) {
      const row = this.sh.data[this.r - 1 + i] || [];
      const o = []; for (let j = 0; j < this.nc; j++) { const v = row[this.c - 1 + j]; o.push(v === undefined ? '' : v); }
      out.push(o);
    }
    return out;
  }
  setValues(v) {
    if (v.length !== this.nr || v.some(r => r.length !== this.nc)) throw new Error('setValues 大小不符 ' + v.length + 'x' + (v[0] || []).length + ' vs ' + this.nr + 'x' + this.nc);
    v.forEach((row, i) => { const R = this.sh.data[this.r - 1 + i] || (this.sh.data[this.r - 1 + i] = []); row.forEach((x, j) => { R[this.c - 1 + j] = coerce(x); }); });
    return this;
  }
  setValue(x) { return this.setValues([[x]]); }
  clearContent() { return this.setValues(Array.from({ length: this.nr }, () => Array(this.nc).fill(''))); }
  setNumberFormat() { return this; }
  setFormula(f) { this.sh.formulas[this.r + ',' + this.c] = f; return this; }
  setFontWeight() { return this; }
}
class Sheet {
  constructor(name) { this.name = name; this.data = []; this.formulas = {}; }
  getName() { return this.name; }
  getLastRow() { for (let i = this.data.length - 1; i >= 0; i--) if ((this.data[i] || []).some(v => v !== '' && v !== undefined && v !== null)) return i + 1; return 0; }
  getRange(r, c, nr = 1, nc = 1) {
    if (typeof r === 'string') { const m = r.match(/^([A-Z]+)(\d+)$/); if (!m) return new Range(this, 1, 1, 1, 1); let col = 0; for (const ch of m[1]) col = col * 26 + ch.charCodeAt(0) - 64; return new Range(this, +m[2], col, 1, 1); }
    return new Range(this, r, c, nr, nc);
  }
  setFrozenRows() {}
  clearContents() { this.data = []; }
}
function makeEnv(props) {
  const sheets = [new Sheet('工作表1')];
  const ss = {
    getSheetByName: n => sheets.find(s => s.name === n) || null,
    insertSheet: n => { const s = new Sheet(n); sheets.push(s); return s; },
    getSheets: () => sheets.slice(),
    deleteSheet: s => { sheets.splice(sheets.indexOf(s), 1); },
    setSpreadsheetTimeZone() {}
  };
  const P = Object.assign({}, props);
  const ctx = {
    SpreadsheetApp: { getActive: () => ss },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in P ? P[k] : null), setProperty: (k, v) => { P[k] = String(v); }, deleteProperty: k => { delete P[k]; } }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: { getUuid: () => crypto.randomUUID(), DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, s) => [...crypto.createHash(alg).update(s, 'utf8').digest()].map(b => b > 127 ? b - 256 : b) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: s => ({ s, setMimeType() { return this; }, getContent() { return this.s; } }) },
    Logger: { log: (...a) => console.log('[Logger]', ...a) },
    ScriptApp: { getService: () => ({ getUrl: () => '' }) },
    console, Date, JSON, Math, String, Number, Object, Array, isNaN
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'gas', 'Code.gs'), 'utf8'), ctx, { filename: 'Code.gs' });
  return { ctx, ss, P, sheets };
}
module.exports = { makeEnv };
