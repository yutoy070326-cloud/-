// AIに「全文の翻訳」と「単語・イディオムの意味」を、まとめて頼む（文章を登録したとき、1回だけ）。
// 結果はスマホに保存して、あとは保存した結果から表示する（タップのたびにAIは呼ばない）。
import { tokenize } from '../tokenize.js';
import { splitPlain } from '../translate.js';
import { loadSettings, saveSettings } from '../settings.js';
import { AI_ENDPOINT, CHUNK_WORDS, POLL_MS, POLL_MAX_MS } from './config.js';
import { loadAnalysis, saveAnalysis, markLimitReached, limitReachedToday } from './store.js';

const inflight = new Map(); // 同じ文章を二重に頼まない
const failed = new Map(); // 失敗した直後は、同じ文章でやりなおさない（ヒント画面→リーダーで、二重に回数を使わないため）
const FAIL_MEMO_MS = 20000;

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

// 長い文章は、文の切れ目で、いくつかに分ける（1回に頼む量を抑える）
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

async function runChunk(lang, c) {
  const started = await call(AI_ENDPOINT.start, { method: 'POST', body: JSON.stringify({ lang, deviceId: deviceId(), words: c.words.map((w) => ({ i: w.i, t: w.t })), sentences: c.sentences }) });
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

// AIの返事（番号のリスト）を、保存する形に直す
function build({ lang, text, tokens, sentences, chunks, results }) {
  const analysis = { v: 1, lang, at: Date.now(), text, sentences: [], entries: [], parts: {} };
  chunks.forEach((c, ci) => {
    const r = results[ci];
    c.idx.forEach((k, j) => analysis.sentences.push({ s: sentences[k].s, ja: r.tr[j] || '' }));
    for (const [idx, lemma, pos, meaning, form, kind, tpl] of r.e) {
      const a = idx[0];
      const b = idx[idx.length - 1];
      analysis.entries.push({ a, b, x: tokens.slice(a, b + 1).map((t) => t.text).join(''), l: lemma, p: pos, m: meaning, f: form, k: kind, t: tpl });
    }
    for (const [i, parts] of Object.entries(r.p ?? {})) analysis.parts[i] = parts.map(([s, p, m]) => ({ s, p, m }));
  });
  return analysis;
}

// 解析を用意する。すでに保存してあればそれを返す。返り値: { ok:true, analysis } | { ok:false, reason }
//  reason: off（使わない設定／対象外の言語）/ limit（回数制限）/ offline / not_configured / passcode / error
export function ensureAnalysis({ materialId, text, lang }) {
  if (!materialId || !aiAvailable(lang)) return Promise.resolve({ ok: false, reason: 'off' });
  const saved = loadAnalysis(materialId, text);
  if (saved) return Promise.resolve({ ok: true, analysis: saved });
  if (limitReachedToday()) return Promise.resolve({ ok: false, reason: 'limit' });
  const memo = failed.get(materialId);
  if (memo && Date.now() - memo.at < FAIL_MEMO_MS) return Promise.resolve(memo.r);
  if (inflight.has(materialId)) return inflight.get(materialId);
  const p = (async () => {
    const prep = prepare(text, lang);
    if (prep.words.length === 0) return { ok: false, reason: 'off' };
    const chunks = chunk(prep);
    // 長い文章は、いくつかに分けた部分を、同時にAIへ頼む（待ち時間を短くする）
    const outs = await Promise.all(chunks.map((c) => runChunk(lang, c)));
    const bad = outs.find((r) => r.fail);
    if (bad) {
      if (bad.fail === 'limit') markLimitReached();
      const out = { ok: false, reason: bad.fail, detail: bad.detail };
      failed.set(materialId, { at: Date.now(), r: out });
      return out;
    }
    const results = outs.map((r) => r.result);
    const analysis = build({ lang, text, tokens: prep.tokens, sentences: prep.sentences, chunks, results });
    saveAnalysis(materialId, analysis);
    return { ok: true, analysis: loadAnalysis(materialId, text) ?? analysis };
  })().finally(() => inflight.delete(materialId));
  inflight.set(materialId, p);
  return p;
}
