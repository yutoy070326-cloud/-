// 動詞の活用表。単語の「活用表」ボタンを押したとき、押した形の時制の表だけをAIに頼み、スマホに保存する。
// 2回目からは、保存した表をすぐ出す（AIは呼ばない）。
import { TABLE_KEY, MAX_TABLES } from './config.js';
import { requestTable } from './analyze.js';

// 表を頼める言語（表の行の名前などを、サーバーが言語ごとに決めている）
export const TABLE_LANGS = ['es', 'ru', 'fr', 'de'];

// AIの結果から取り出した動詞の項目が、活用表を頼める単語か
export const canRequestTable = (lang, entry) => TABLE_LANGS.includes(lang) && /動詞/.test(entry?.pos ?? '') && !!entry?.ai;

const read = () => {
  try {
    const v = JSON.parse(localStorage.getItem(TABLE_KEY));
    return v && typeof v === 'object' ? v : { items: {}, order: [] };
  } catch {
    return { items: {}, order: [] };
  }
};
const write = (s) => {
  for (let n = 0; n < 6; n++) {
    try { localStorage.setItem(TABLE_KEY, JSON.stringify(s)); return true; } catch { const old = s.order.shift(); if (!old) return false; delete s.items[old]; }
  }
  return false;
};

// 「何形か」のラベルから、人称・性（行ごとに変わる部分）を除いた、時制までの名前。同じ時制の表を、使い回すための印
const ROW_PART = /^([123]人称(単数|複数)|男性|女性|中性|複数)$/;
export const tenseKey = (form) => String(form || '').split(/[・、,／]/).map((x) => x.trim()).filter((x) => x && !ROW_PART.test(x)).join('・');
export const cacheKey = (lang, lemma, surface, form) => {
  const tk = tenseKey(form);
  return `${lang}|${String(lemma).toLowerCase()}|${tk || 'w:' + String(surface).toLowerCase()}`;
};

const norm = (x) => String(x).toLowerCase().replace(/ё/g, 'е');
// 本文に出てきた形の行（色をつける行）
const hitRows = (rows, surface) => {
  const w = norm(surface);
  const out = [];
  rows.forEach(([, f], i) => { if (norm(f).split(/[\s/,]+/).includes(w) || norm(f) === w) out.push(i); });
  return out;
};

// サーバーの返事 { t, r:[[行の名前, 形]], n } を、表の画面（ConjTable）の形にする
export function toConjTable(r, surface) {
  const six = r.r.length === 6; // 6人称の表は、人称ごとに色をつける（ほかの表の色と合わせる）
  return {
    title: '活用表',
    tenses: [{ id: 'ai', label: r.t, rows: r.r.map(([label, form], i) => ({ label, form, tone: six ? `p${i}` : undefined })), hit: hitRows(r.r, surface) }],
    note: `${r.n ? r.n + ' ／ ' : ''}AIが作った表です。間違いがあるかもしれません`,
  };
}

// 活用表を用意する。保存済みなら、すぐ返す。返り値: { ok:true, table } | { ok:false, reason }
const inflight = new Map();
export function getTable({ lang, lemma, surface, form }) {
  const key = cacheKey(lang, lemma, surface, form);
  const saved = read().items[key];
  if (saved) return Promise.resolve({ ok: true, table: toConjTable(saved, surface) });
  if (inflight.has(key)) return inflight.get(key).then((r) => (r.ok ? { ok: true, table: toConjTable(r.raw, surface) } : r));
  const p = (async () => {
    const r = await requestTable({ lang, lemma, surface, form });
    if (r.fail) return { ok: false, reason: r.fail, detail: r.detail };
    const s = read();
    s.items[key] = { t: r.result.t, r: r.result.r, n: r.result.n, at: Date.now() };
    s.order = [...s.order.filter((x) => x !== key), key];
    while (s.order.length > MAX_TABLES) delete s.items[s.order.shift()];
    write(s);
    return { ok: true, raw: r.result };
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p.then((r) => (r.ok ? { ok: true, table: toConjTable(r.raw, surface) } : r));
}
