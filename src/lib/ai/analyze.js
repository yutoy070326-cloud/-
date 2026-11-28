// AIに「全文の翻訳」と「単語・イディオムの意味」を、まとめて頼む（文章を登録したとき、1回だけ）。
// 結果はスマホに保存して、あとは保存した結果から表示する（タップのたびにAIは呼ばない）。
import { tokenize } from '../tokenize.js';
import { splitPlain } from '../translate.js';
import { loadSettings, saveSettings } from '../settings.js';
import { AI_ENDPOINT, CHUNK_WORDS, FIRST_CHUNK_WORDS, POLL_MS, POLL_MAX_MS } from './config.js';
import { loadAnalysis, saveAnalysis, markLimitReached, limitReachedToday } from './store.js';

const inflight = new Map(); // 同じ文章を二重に頼まない
const failed = new Map(); // 失敗した直後は、同じ文章でやりなおさない（ヒント画面→リーダーで、二重に回数を使わないため）
const FAIL_MEMO_MS = 20000;
const background = new Set(); // 先に表示を始めたあと、残りをこっそり解析している最中の文章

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

// 長い文章は、文の切れ目で、いくつかに分ける。最初のかたまりだけ小さくして、早く読みはじめられるようにする
export function chunk({ sentences, words }, firstWords = FIRST_CHUNK_WORDS) {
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
    if (cur.words.length >= (chunks.length === 0 ? firstWords : CHUNK_WORDS)) flush();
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

async function runChunk(lang, c, mode = 'analyze') {
  const started = await call(AI_ENDPOINT.start, { method: 'POST', body: JSON.stringify({ lang, mode, deviceId: deviceId(), words: mode === 'grammar' ? [] : c.words.map((w) => ({ i: w.i, t: w.t })), sentences: c.sentences }) });
  if (started.fail) return started;
  const jobId = started.data.jobId;
  const t0 = Date.now();
  while (Date.now() - t0 < POLL_MAX_MS) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    const st = await call(`${AI_ENDPOINT.status}?job=${jobId}`);
    if (st.fail) return st;
    if (st.data.status === 'done') return { result: st.data.result };
    if (st.data.status === 'error') return { fail: st.data.error === 'provider_limit' ? 'limit' : st.data.error === 'not_configured' ? 'not_configured' : 'error', detail: String(st.data.error ?? '').slice(0, 120) }; // AI会社側の無料枠の上限も「上限」として扱う
  }
  return { fail: 'error', detail: 'poll_timeout' };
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

const notify = (materialId, extra = {}) => {
  try { window.dispatchEvent(new CustomEvent('lingo-analysis-updated', { detail: { materialId, ...extra } })); } catch { /* 無視 */ }
};

// 開いたとき、AIの解析がまだ必要か（必要なら、ヒント画面で待つ）
export function needsAnalysis({ materialId, text, lang }) {
  if (!materialId || !aiAvailable(lang) || limitReachedToday()) return false;
  const saved = loadAnalysis(materialId, text);
  return !saved || (saved.partial && !background.has(materialId));
}

// 解析を用意する。すでに保存してあればそれを返す。
// 長い文章は、最初の小さなかたまりができた時点で返す（残りは、うらで続けて、できるたびに保存して知らせる）。
// 返り値: { ok:true, analysis, partial } | { ok:false, reason, detail }
//  reason: off（使わない設定／対象外の言語）/ limit（回数制限）/ offline / not_configured / passcode / error
export function ensureAnalysis({ materialId, text, lang }) {
  if (!materialId || !aiAvailable(lang)) return Promise.resolve({ ok: false, reason: 'off' });
  const saved = loadAnalysis(materialId, text);
  if (saved && (!saved.partial || background.has(materialId))) return Promise.resolve({ ok: true, analysis: saved, partial: !!saved.partial });
  if (limitReachedToday()) return Promise.resolve({ ok: false, reason: 'limit' });
  const memo = failed.get(materialId);
  if (memo && Date.now() - memo.at < FAIL_MEMO_MS) return Promise.resolve(memo.r);
  if (inflight.has(materialId)) return inflight.get(materialId);
  const p = (async () => {
    const prep = prepare(text, lang);
    if (prep.words.length === 0) return { ok: false, reason: 'off' };
    const chunks = chunk(prep);
    const acc = saved ? { ...saved, text, sentences: [...saved.sentences], entries: [...saved.entries], parts: { ...saved.parts } } : { v: 1, lang, at: Date.now(), text, sentences: [], entries: [], parts: {} };
    // 前に途中まで解析してあるときは、できているかたまりは、やりなおさない
    const have = new Set(acc.sentences.filter((x) => x.ja).map((x) => x.s));
    const todo = chunks.filter((c) => !c.sentences.every((sn) => have.has(sn)));
    if (todo.length === 0) { acc.partial = false; saveAnalysis(materialId, acc); return { ok: true, analysis: loadAnalysis(materialId, text) ?? acc, partial: false }; }
    background.add(materialId);
    let restFail = null;
    const runOne = async (c) => {
      const r = await runChunk(lang, c);
      if (r.fail) return r;
      addChunk(acc, prep, c, r.result);
      return r;
    };
    const firstP = runOne(todo[0]);
    const restP = todo.slice(1).map((c) => runOne(c).then((r) => {
      if (r.fail) restFail = restFail ?? r;
      else { acc.partial = true; saveAnalysis(materialId, acc); notify(materialId); }
      return r;
    }));
    const first = await firstP;
    if (first.fail) {
      background.delete(materialId);
      if (first.fail === 'limit') markLimitReached();
      const out = { ok: false, reason: first.fail, detail: first.detail };
      failed.set(materialId, { at: Date.now(), r: out });
      return out;
    }
    const finish = async () => {
      await Promise.all(restP);
      acc.partial = !!restFail;
      saveAnalysis(materialId, acc);
      background.delete(materialId);
      if (restFail?.fail === 'limit') markLimitReached();
      notify(materialId, restFail ? { error: restFail.fail, detail: restFail.detail } : {});
    };
    acc.partial = todo.length > 1;
    saveAnalysis(materialId, acc);
    if (todo.length > 1) { finish(); } else background.delete(materialId);
    return { ok: true, analysis: loadAnalysis(materialId, text) ?? acc, partial: todo.length > 1 };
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
    const outs = await Promise.all(groups.map(async (g) => ({ g, r: await runChunk(lang, { sentences: g.map((x) => x.s), words: [] }, 'grammar') })));
    const bad = outs.find((o) => o.r.fail);
    const fresh = loadAnalysis(materialId, text) ?? saved;
    for (const { g, r } of outs) {
      if (r.fail) continue;
      g.forEach((x, j) => { const t = r.result.g?.[j]; const hit = fresh.sentences.find((y) => y.s === x.s); if (hit && t) hit.g = t; });
    }
    saveAnalysis(materialId, { ...fresh, text });
    if (bad) {
      if (bad.r.fail === 'limit') markLimitReached();
      return { ok: false, reason: bad.r.fail, detail: bad.r.detail, analysis: loadAnalysis(materialId, text) };
    }
    return { ok: true, analysis: loadAnalysis(materialId, text) };
  })().finally(() => grammarInflight.delete(materialId));
  grammarInflight.set(materialId, p);
  return p;
}
