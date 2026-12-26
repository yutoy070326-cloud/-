// AIに「全文の翻訳」と「単語・イディオムの意味」を、まとめて頼む（文章を登録したとき、1回だけ）。
// 結果はスマホに保存して、あとは保存した結果から表示する（タップのたびにAIは呼ばない）。
import { tokenize } from '../tokenize.js';
import { splitPlain } from '../translate.js';
import { loadSettings, saveSettings } from '../settings.js';
import { AI_ENDPOINT, CHUNK_WORDS, POLL_MS, POLL_MAX_MS, LAST_KEY } from './config.js';
import { loadAnalysis, saveAnalysis, markLimitReached, limitReachedToday, markBusy, busyNow, clearLimitMark } from './store.js';

const inflight = new Map(); // 同じ文章を二重に頼まない
const failed = new Map(); // 失敗した直後は、同じ文章でやりなおさない（ヒント画面→リーダーで、二重に回数を使わないため）
const FAIL_MEMO_MS = 20000;
// ---- 進みぐあい（ヒント画面の「○%」バー用）----
// 文章ごとに { value: 0〜1, estimated: 目安か（サーバーから進みが届かないとき） } を持つ
const progress = new Map();
const progressListeners = new Map();
const setProgress = (materialId, p) => {
  if (p) progress.set(materialId, p); else progress.delete(materialId);
  for (const fn of progressListeners.get(materialId) ?? []) fn(p ?? null);
};
export function subscribeProgress(materialId, fn) {
  const set = progressListeners.get(materialId) ?? new Set();
  set.add(fn);
  progressListeners.set(materialId, set);
  fn(progress.get(materialId) ?? null);
  return () => { set.delete(fn); };
}
// サーバーから進みが届かないときの、時間からの目安（だんだん100%に近づく）
const estimateByTime = (sec, words) => 0.92 * (1 - Math.exp(-sec / (8 + words * 0.12)));

export function aiAvailable(lang) {
  const s = loadSettings();
  // あいことばが未設定のあいだは、使わない（呼んでも断られるだけで、むだなため）
  return !!s.aiEnabled && !!s.aiPasscode && (s.aiLangs ?? []).includes(lang);
}

function deviceId() {
  const s = loadSettings();
  if (s.aiDeviceId) return s.aiDeviceId;
  const id = (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');
  saveSettings({ aiDeviceId: id });
  return id;
}

// 文章を「単語（番号つき）」と「文」に分ける。単語の番号は、アプリのトークン番号と同じ（あとで同じ場所に戻せる）
export function prepare(text, lang) {
  const normalized = text.replace(/\r\n?/g, '\n').trim();
  const tokens = tokenize(text, lang);
  const at = [];
  let pos = 0;
  for (const t of tokens) { at.push(pos); pos += t.text.length; }
  // 段落（空行で区切る）→ 文（句読点で区切る）。表示側と同じ分け方（splitPlain）を使う
  const sentences = [];
  const re = /\n\s*\n/g;
  let last = 0;
  const paras = [];
  for (let m = re.exec(normalized); m; m = re.exec(normalized)) { paras.push([last, m.index]); last = m.index + m[0].length; }
  paras.push([last, normalized.length]);
  for (const [a, b] of paras) {
    const ptext = normalized.slice(a, b);
    for (const u of splitPlain(ptext)) sentences.push({ s: ptext.slice(u.start, u.end), a: a + u.start, b: a + u.end });
  }
  const words = tokens.filter((t) => t.type === 'word').map((t) => ({ i: t.i, t: t.text, at: at[t.i] }));
  return { tokens, sentences, words };
}

// 長い文章は、文の切れ目で、いくつかに分ける（1回に頼む量を抑える）。分けた部分は、すべて同時に頼む
export function chunk({ sentences, words }) {
  const chunks = [];
  let cur = { sentences: [], words: [], idx: [] };
  const flush = () => { if (cur.sentences.length) chunks.push(cur); cur = { sentences: [], words: [], idx: [] }; };
  const used = new Set();
  sentences.forEach((sn, k) => {
    const ws = words.filter((w) => w.at >= sn.a && w.at < sn.b);
    ws.forEach((w) => used.add(w.i));
    cur.sentences.push(sn.s);
    cur.idx.push(k);
    cur.words.push(...ws);
    if (cur.words.length >= CHUNK_WORDS) flush();
  });
  flush();
  const stray = words.filter((w) => !used.has(w.i)); // どの文にも入らなかった単語（まれ）
  if (stray.length && chunks[0]) chunks[0].words.push(...stray);
  return chunks;
}

async function call(path, init) {
  const s = loadSettings();
  let res;
  try {
    res = await fetch(path, { ...init, headers: { ...(init?.headers ?? {}), 'content-type': 'application/json', 'x-app-passcode': s.aiPasscode || '' } });
  } catch {
    return { fail: 'offline' }; // ネットにつながらない
  }
  let errBody = null;
  if (!res.ok) { try { errBody = await res.clone().json(); } catch { /* 無視 */ } }
  const more = errBody ? [errBody.error, errBody.bg, errBody.snippet, errBody.why].filter((x) => x !== undefined && x !== '').join(' ') : '';
  if (res.status === 404 || res.status === 503) return { fail: res.status === 404 ? 'offline' : (errBody?.error === 'store_unavailable' ? 'error' : 'not_configured'), detail: `http_${res.status} ${more}`.trim() };
  if (res.status === 401) return { fail: 'passcode' };
  if (res.status === 429) return { fail: 'limit' };
  if (!res.ok) return { fail: 'error', detail: `http_${res.status} ${more}`.trim() };
  try { return { data: await res.json() }; } catch { return { fail: 'error', detail: 'bad_json' }; }
}

// お願いを1つ出して、できるまで待つ（解析・文法の解説・活用表で共通）
async function runBody(body, onProgress) {
  const started = await call(AI_ENDPOINT.start, { method: 'POST', body: JSON.stringify({ ...body, deviceId: deviceId() }) });
  if (started.fail) return started;
  const jobId = started.data.jobId;
  const t0 = Date.now();
  while (Date.now() - t0 < POLL_MAX_MS) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    const st = await call(`${AI_ENDPOINT.status}?job=${jobId}`);
    if (st.fail) return st;
    if (st.data.status === 'done') return { result: st.data.result, meta: st.data.meta ?? null };
    if (st.data.status === 'pending' && typeof st.data.progress === 'number') onProgress?.(st.data.progress);
    if (st.data.status === 'error') return { fail: st.data.error === 'provider_limit' ? 'busy' : st.data.error === 'not_configured' ? 'not_configured' : 'error', detail: String(st.data.error ?? '').slice(0, 120) }; // AI会社側の回数制限（1分あたりなど）は、1日ぶんの上限とは別に扱う（少し待てば、また使える）
  }
  return { fail: 'error', detail: 'poll_timeout' };
}

function runChunk(lang, c, mode = 'analyze', onProgress, cont = false) {
  return runBody({ lang, mode, cont, words: mode === 'grammar' ? [] : c.words.map((w) => ({ i: w.i, t: w.t })), sentences: c.sentences }, onProgress);
}

// 動詞の活用表を1つ頼む（押した形の時制だけ）。返り値: { result:{t,r,n} } | { fail, detail }
export async function requestTable({ lang, lemma, surface, form }) {
  if (!aiAvailable(lang)) return { fail: 'off' };
  if (limitReachedToday()) return { fail: 'limit' };
  if (busyNow()) return { fail: 'busy' };
  const r = await runBody({ lang, mode: 'table', lemma, surface, form });
  if (r.fail === 'limit') markLimitReached();
  if (r.fail === 'busy') markBusy();
  return r;
}

// 1つのかたまりの返事（番号のリスト）を、保存する形に足す
function addChunk(acc, { tokens, sentences }, c, r) {
  c.idx.forEach((k, j) => { if (!acc.sentences.some((x) => x.s === sentences[k].s && x.ja)) acc.sentences.push({ s: sentences[k].s, ja: r.tr[j] || '' }); });
  for (const [idx, lemma, pos, meaning, form, kind, tpl] of r.e) {
    const a = idx[0];
    const b = idx[idx.length - 1];
    acc.entries.push({ a, b, x: tokens.slice(a, b + 1).map((t) => t.text).join(''), l: lemma, p: pos, m: meaning, f: form, k: kind, t: tpl });
  }
  for (const [i, parts] of Object.entries(r.p ?? {})) acc.parts[i] = parts.map(([s, p, m]) => ({ s, p, m }));
}

// 「もう一度解析する」：前の失敗の記憶（回数・混雑の印、直後の失敗メモ）を消して、あらためて頼めるようにする。
// それでも上限・混雑なら、サーバーが断り、そのたびに理由が出る。
export function retryAnalysis(materialId) {
  failed.delete(materialId);
  clearLimitMark();
}

// 開いたとき、AIの解析がまだ必要か（必要なら、ヒント画面で待つ）
export function needsAnalysis({ materialId, text, lang }) {
  if (!materialId || !aiAvailable(lang) || limitReachedToday() || busyNow()) return false;
  const saved = loadAnalysis(materialId, text);
  return !saved || !!saved.partial; // 以前の版で途中までだったものは、はじめから解析しなおす
}

// 解析を用意する。すでに保存してあればそれを返す。
// 長い文章は、いくつかに分けて、同時にAIへ頼み、全部できてから返す。そのあいだ、進みぐあいを subscribeProgress で見られる。
// 返り値: { ok:true, analysis } | { ok:false, reason, detail }
//  reason: off（使わない設定／対象外の言語）/ limit（回数制限）/ offline / not_configured / passcode / error
export function ensureAnalysis({ materialId, text, lang }) {
  if (!materialId || !aiAvailable(lang)) return Promise.resolve({ ok: false, reason: 'off' });
  const saved = loadAnalysis(materialId, text);
  if (saved && !saved.partial) return Promise.resolve({ ok: true, analysis: saved });
  if (limitReachedToday()) return Promise.resolve({ ok: false, reason: 'limit' });
  if (busyNow()) return Promise.resolve({ ok: false, reason: 'busy' });
  const memo = failed.get(materialId);
  if (memo && Date.now() - memo.at < FAIL_MEMO_MS) return Promise.resolve(memo.r);
  if (inflight.has(materialId)) return inflight.get(materialId);
  const p = (async () => {
    const prep = prepare(text, lang);
    if (prep.words.length === 0) return { ok: false, reason: 'off' };
    const chunks = chunk(prep);
    // 分けた部分ごとの進み（サーバーから届いた値。届かないときは、時間からの目安）
    const t0 = Date.now();
    const state = chunks.map((c) => ({ words: c.words.length, server: null, done: false }));
    const totalWords = state.reduce((n, x) => n + x.words, 0) || 1;
    const tick = () => {
      const sec = (Date.now() - t0) / 1000;
      let sum = 0;
      let est = false;
      for (const x of state) {
        let v;
        if (x.done) v = 1;
        else if (x.server !== null) v = x.server;
        else { v = estimateByTime(sec, x.words); est = true; }
        sum += v * x.words;
      }
      setProgress(materialId, { value: Math.min(1, sum / totalWords), estimated: est });
    };
    setProgress(materialId, { value: 0, estimated: true });
    const timer = setInterval(tick, 400);
    let outs;
    try {
      outs = await Promise.all(chunks.map(async (c, k) => {
        let r = await runChunk(lang, c, 'analyze', (v) => { state[k].server = Math.max(state[k].server ?? 0, v); }, k > 0);
        // AI会社側が混んでいる（回数制限）ときは、少し待って、2回までやりなおす
        for (let a = 0; a < 2 && r.fail === 'busy'; a++) {
          await new Promise((res) => setTimeout(res, 12000 * (a + 1)));
          r = await runChunk(lang, c, 'analyze', (v) => { state[k].server = Math.max(state[k].server ?? 0, v); }, true);
        }
        if (!r.fail) state[k].done = true;
        tick();
        return r;
      }));
    } finally {
      clearInterval(timer);
    }
    const bad = outs.find((r) => r.fail);
    if (bad) {
      setProgress(materialId, null);
      if (bad.fail === 'limit') markLimitReached();
      if (bad.fail === 'busy') markBusy();
      const out = { ok: false, reason: bad.fail, detail: bad.detail };
      failed.set(materialId, { at: Date.now(), r: out });
      return out;
    }
    const acc = { v: 1, lang, at: Date.now(), text, sentences: [], entries: [], parts: {} };
    chunks.forEach((c, k) => addChunk(acc, prep, c, outs[k].result));
    setProgress(materialId, { value: 1, estimated: false });
    // 直前の解析にかかった時間などを、設定画面で見られるように残す（どこが遅いか調べるため）
    try {
      const slow = Math.max(...outs.map((r) => r.meta?.ms ?? 0));
      localStorage.setItem(LAST_KEY, JSON.stringify({ at: Date.now(), words: prep.words.length, chunks: chunks.length, totalMs: Date.now() - t0, slowestMs: slow || null, model: outs.find((r) => r.meta?.model)?.meta.model ?? null, cover: outs.some((r) => r.meta?.cover) ? { n: outs.reduce((a, r) => a + (r.meta?.cover?.n ?? 0), 0), of: outs.reduce((a, r) => a + (r.meta?.cover?.of ?? 0), 0), fixed: outs.reduce((a, r) => a + (r.meta?.repaired ?? 0), 0), dropped: outs.reduce((a, r) => a + (r.meta?.dropped ?? 0), 0) } : null, sample: acc.entries.filter((x) => /^(to|of|in|by|for)$/i.test(x.x)).slice(0, 4).map((x) => `${x.x}=${x.m}`) }));
    } catch { /* 無視 */ }
    saveAnalysis(materialId, acc);
    setTimeout(() => setProgress(materialId, null), 1500);
    return { ok: true, analysis: loadAnalysis(materialId, text) ?? acc };
  })().finally(() => inflight.delete(materialId));
  inflight.set(materialId, p);
  return p;
}

// 文法の解説（「日本語訳を表示」を押したときに、必要な分だけ頼む）。結果は、文ごとに、解析の保存先へ足す
const grammarInflight = new Map();
export function ensureGrammar({ materialId, text, lang }) {
  const saved = loadAnalysis(materialId, text);
  if (!saved) return Promise.resolve({ ok: false, reason: 'off' });
  const todo = saved.sentences.filter((x) => x.ja && !x.g);
  if (todo.length === 0) return Promise.resolve({ ok: true, analysis: saved });
  if (grammarInflight.has(materialId)) return grammarInflight.get(materialId);
  const p = (async () => {
    // 文を、まとまりごとに分けて、同時に頼む
    const groups = [];
    let cur = [];
    let n = 0;
    for (const x of todo) { cur.push(x); n += x.s.split(/\s+/).length; if (n >= 80) { groups.push(cur); cur = []; n = 0; } }
    if (cur.length) groups.push(cur);
    const outs = await Promise.all(groups.map(async (g, gi) => ({ g, r: await runChunk(lang, { sentences: g.map((x) => x.s), words: [] }, 'grammar', undefined, gi > 0) })));
    const bad = outs.find((o) => o.r.fail);
    const fresh = loadAnalysis(materialId, text) ?? saved;
    for (const { g, r } of outs) {
      if (r.fail) continue;
      g.forEach((x, j) => { const t = r.result.g?.[j]; const hit = fresh.sentences.find((y) => y.s === x.s); if (hit && t) hit.g = t; });
    }
    saveAnalysis(materialId, { ...fresh, text });
    if (bad) {
      if (bad.r.fail === 'limit') markLimitReached();
      if (bad.r.fail === 'busy') markBusy();
      return { ok: false, reason: bad.r.fail, detail: bad.r.detail, analysis: loadAnalysis(materialId, text) };
    }
    return { ok: true, analysis: loadAnalysis(materialId, text) };
  })().finally(() => grammarInflight.delete(materialId));
  grammarInflight.set(materialId, p);
  return p;
}
