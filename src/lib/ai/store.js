// AIの解析結果を、スマホの中に保存する。1つの文章（ページ）につき1つ。
import { STORE_KEY, MAX_SAVED, LIMIT_KEY, BUSY_KEY } from './config.js';
import { textKey } from '../folders.js';

const read = () => {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY));
    return v && typeof v === 'object' ? v : { items: {}, order: [] };
  } catch {
    return { items: {}, order: [] };
  }
};
const write = (s) => {
  // 容量がいっぱいのときは、古いものを消して、もう一度試す
  for (let n = 0; n < 6; n++) {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(s));
      return true;
    } catch {
      const old = s.order.shift();
      if (!old) return false;
      delete s.items[old];
    }
  }
  return false;
};

// 文章が変わっていたら（編集された）、古い解析は使わない
export function loadAnalysis(materialId, text) {
  if (!materialId) return null;
  const a = read().items[materialId];
  return a && a.key === textKey(text) ? a : null;
}

export function saveAnalysis(materialId, analysis) {
  const s = read();
  s.items[materialId] = { ...analysis, key: textKey(analysis.text) };
  delete s.items[materialId].text; // 本文は重複して持たない
  s.order = [...s.order.filter((x) => x !== materialId), materialId];
  while (s.order.length > MAX_SAVED) delete s.items[s.order.shift()];
  return write(s);
}

export function removeAnalysis(materialId) {
  const s = read();
  if (!s.items[materialId]) return;
  delete s.items[materialId];
  s.order = s.order.filter((x) => x !== materialId);
  write(s);
}

// ---- 「今日は回数制限に達した」の印（日付が変わったら、また試す）----
const today = () => new Date().toISOString().slice(0, 10);
export const markLimitReached = () => { try { localStorage.setItem(LIMIT_KEY, today()); } catch { /* ignore */ } };
export const limitReachedToday = () => { try { return localStorage.getItem(LIMIT_KEY) === today(); } catch { return false; } };
// AI会社側の「短い時間あたりの回数制限」は、1日ぶんの上限とは別。3分だけ、AIを呼ばずに待つ
const BUSY_MS = 3 * 60 * 1000;
export const markBusy = () => { try { localStorage.setItem(BUSY_KEY, String(Date.now())); } catch { /* ignore */ } };
export const busyNow = () => { try { return Date.now() - Number(localStorage.getItem(BUSY_KEY) || 0) < BUSY_MS; } catch { return false; } };
export const clearLimitMark = () => { try { localStorage.removeItem(LIMIT_KEY); localStorage.removeItem(BUSY_KEY); } catch { /* ignore */ } };
