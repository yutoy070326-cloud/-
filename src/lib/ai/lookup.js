// 保存したAIの結果から、タップされた単語（イディオム）の情報を取り出す。
// 返す形は、これまでの辞書（lookupWord）と同じ。単語帳・復習の画面は、これまでどおり使える。
import { peekEntry } from '../dictionary.js';
import { inflectInfo } from '../inflect.js';
import { readingInfo } from '../reading.js';
import { canRequestTable } from './tables.js';

// 「過去形」「直説法現在・1人称単数」などの文字を、色つきラベルにする
const PERSON_TONES = [['1人称単数', 'p0'], ['2人称単数', 'p1'], ['3人称単数', 'p2'], ['1人称複数', 'p3'], ['2人称複数', 'p4'], ['3人称複数', 'p5']];
export function formTags(form) {
  if (!form) return [];
  return String(form).split(/[・、,／]/).map((x) => x.trim()).filter(Boolean).map((label) => {
    const person = PERSON_TONES.find(([k]) => label.includes(k));
    let tone = 'tense';
    if (person) tone = person[1];
    else if (/^不完了体/.test(label)) tone = 'imperf'; // ロシア語の動詞：体（「不完了体」は「完了体」を含むので、先に見る）
    else if (/^完了体/.test(label)) tone = 'perf';
    else if (/格$/.test(label)) tone = 'case'; // 主格・生格・与格・対格・造格・前置格
    else if (/活動体/.test(label)) tone = 'anim';
    else if (/^(単数|複数)$/.test(label)) tone = /複数/.test(label) ? 'plural' : 'base'; // 数
    else if (/^男性/.test(label)) tone = 'gm'; // 男性名詞・男性形・男性（過去形の性）
    else if (/^女性/.test(label)) tone = 'gf';
    else if (/^中性/.test(label)) tone = 'gn';
    else if (/原形|不定詞|辞書形/.test(label)) tone = 'base';
    else if (/進行|現在分詞/.test(label)) tone = 'prog';
    else if (/過去分詞/.test(label)) tone = 'pp';
    else if (/過去/.test(label)) tone = 'past';
    else if (/三人称|3人称/.test(label)) tone = 'third';
    else if (/複数/.test(label)) tone = 'plural';
    return { label, tone };
  });
}

export function makeAI(analysis, tokens, lang) {
  // 本文と合っている結果だけを使う（本文のトークンと、保存した表記が同じか確かめる）
  const entries = [];
  for (const e of analysis?.entries ?? []) {
    if (e.m && String(e.m).trim() && tokens[e.a] && tokens[e.b] && tokens.slice(e.a, e.b + 1).map((t) => t.text).join('') === e.x) entries.push(e);
  }
  // 1つの単語を含む結果が複数あるときは、いちばん長い（イディオム）を優先
  const best = new Map();
  for (const e of entries) {
    for (let i = e.a; i <= e.b; i++) {
      const cur = best.get(i);
      if (!cur || e.b - e.a > cur.b - cur.a) best.set(i, e);
    }
  }
  const partsAt = (i) => analysis?.parts?.[i] ?? null;

  const toDict = (e) => {
    const mock = peekEntry(lang, e.x);
    const entry = {
      text: e.x,
      lemma: e.l || e.x, // 動詞は原形
      pos: e.p,
      meaning: e.m,
      conj: e.t || '', // イディオムは「take 人 to」のような形
      found: true,
      more: [],
      form: e.f || null,
      formTags: formTags(e.f),
      table: null,
      pron: readingInfo(lang, e.x, ''),
      ai: true,
      parts: e.a === e.b ? partsAt(e.a) : null, // 韓国語：語幹と助詞を分けた情報
    };
    // 動詞は、「活用表」ボタンを押したときに、押した形の時制の表をAIから取る（取れないときは、下の手作りの表を出す）
    if (canRequestTable(lang, entry)) entry.tableReq = { lang, lemma: entry.lemma, surface: e.x, form: e.f || '' };
    // 辞書（モック）に同じ原形があれば、手で作った活用表・詳しい意味を足す（間違った表は出さない）
    if (mock && mock.lemma === entry.lemma) {
      entry.table = inflectInfo(lang, mock, e.x).table;
      entry.more = mock.more ?? [];
    }
    return entry;
  };

  return {
    has: (i) => best.has(i),
    findRange: (i) => { const e = best.get(i); return e ? { start: e.a, end: e.b } : null; },
    entryFor: (start, end) => { const e = entries.find((x) => x.a === start && x.b === end); return e ? toDict(e) : null; },
    partsAt,
  };
}
