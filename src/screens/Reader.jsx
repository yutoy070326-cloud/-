import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { tokenize, sentenceAround } from '../lib/tokenize.js';
import { findRange, lookupWord } from '../lib/dictionary.js';
import WordDetail from '../components/WordDetail.jsx';
import FormTags from '../components/FormTags.jsx';
import ConjTable from '../components/ConjTable.jsx';
import SpeakButton from '../components/SpeakButton.jsx';
import { useBackHandler } from '../lib/backRegistry.js';
import { t } from '../lib/i18n.js';
import Reading from '../components/Reading.jsx';
import { loadAlwaysDetail, saveAlwaysDetail } from '../lib/detailPref.js';
import { loadSettings, highlightColor, posCategory } from '../lib/settings.js';
import { translateSentences, translateSelection, normSentence } from '../lib/translate.js';
import { ensureAnalysis, ensureGrammar, aiAvailable, retryAnalysis } from '../lib/ai/analyze.js';
import { problemText } from '../lib/ai/reasons.js';
import { loadAnalysis } from '../lib/ai/store.js';
import { makeAI } from '../lib/ai/lookup.js';
import { getTable } from '../lib/ai/tables.js';
import { addToWordbook, upsertMaterial, markStudied } from '../lib/storage.js';
import { studyMs, IDLE_MS } from '../lib/studyRule.js';
import TitleSheet from '../components/TitleSheet.jsx';
import { textKey } from '../lib/folders.js';
import { useScreenTutorial, HelpButton } from '../components/ScreenTutorial.jsx';

const HEADER_H = 56 + 52; // ヘッダー + 上部の操作バー（固定）
const SELECTION_DEBOUNCE_MS = 400; // ハンドルをドラッグし終わるのを待つ時間
const LONG_PRESS_MS = 500; // これ以上押していたら「タップ」ではなく長押し
const MOVE_TOLERANCE = 14; // これ以上動いたら「タップ」ではなくドラッグ
const CARD_ROOM = 220; // 選択カードを置くのに必要な余白(px)
const DOUBLE_TAP_MS = 350; // この間隔・近い位置での2回目のタップ = ダブルタップ（選択の前触れ）
const DOUBLE_TAP_DIST = 24;
const UNDO_WINDOW_MS = 700; // 直前のタップ操作を取り消せる時間（選択操作が始まったと分かった時）
const SELECTION_GUARD_MS = 700; // 選択操作を検知してからタップ判定を無効にする時間

// 選択範囲の端（node, offset）が属するトークン番号を返す
function tokenFromBoundary(node, offset, article, isEnd) {
  if (!node) return null;
  let el = node.nodeType === 3 ? node.parentElement : node;
  let tokEl = el?.closest?.('[data-t]');
  if (!tokEl || !article.contains(tokEl)) {
    // 境界が段落ラッパーや本文そのものにあるとき（トリプルタップ等）は、中のトークンで判定
    if (node.nodeType === 3 || !article.contains(node)) return null;
    const kids = Array.from(node.childNodes);
    const k = Math.max(0, Math.min(isEnd ? offset - 1 : offset, kids.length - 1));
    const kid = kids[k];
    if (!kid || kid.nodeType !== 1) return null;
    const all = kid.matches('[data-t]') ? [kid] : Array.from(kid.querySelectorAll('[data-t]'));
    tokEl = isEnd ? all[all.length - 1] : all[0];
    if (!tokEl) return null;
    return Number(tokEl.dataset.t);
  }
  let idx = Number(tokEl.dataset.t);
  // 終端がテキストノードの先頭(offset 0)なら、実際には1つ前のトークンまでが選択範囲
  if (isEnd && node.nodeType === 3 && offset === 0) idx -= 1;
  return idx;
}

export default function Reader({ session, onBack, onWordbookChanged, onMaterialsChanged, nav, onGoto, onAddPage }) {
  const { text, lang, meta, source, level, genre } = session;
  const tokens = useMemo(() => tokenize(text, lang), [text, lang]);

  // AIの結果（全文の翻訳・単語とイディオムの意味）。文章を登録したときに解析して、スマホに保存してある。
  // できていないときは、これまでの簡易辞書で表示する。aiStatus: 'idle' | 'loading' | 'ready' | 'off' | 'limit' | 'offline' | 'passcode' | 'error' | 'not_configured'
  const [analysis, setAnalysis] = useState(() => { const a = loadAnalysis(session.materialId, text); return a && !a.partial ? a : null; });
  const [aiStatus, setAiStatus] = useState(() => { const a = loadAnalysis(session.materialId, text); return a && !a.partial ? 'ready' : 'idle'; });
  const [aiNoteOpen, setAiNoteOpen] = useState(true);
  const [aiDetail, setAiDetail] = useState('');
  const aliveRef = useRef(true);
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; }; }, []);
  const runAnalysis = useCallback(() => {
    setAiStatus('loading');
    setAiDetail('');
    ensureAnalysis({ materialId: session.materialId, text, lang }).then((r) => {
      if (!aliveRef.current) return;
      if (r.ok) { setAnalysis(r.analysis); setAiStatus('ready'); } else { setAiStatus(r.reason); setAiDetail(r.detail ?? ''); }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.materialId, text, lang]);
  useEffect(() => {
    if (analysis || !session.materialId) return;
    runAnalysis();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.materialId]);
  // 「もう一度解析する」
  const retry = () => { setAiNoteOpen(true); retryAnalysis(session.materialId); runAnalysis(); };
  const ai = useMemo(() => (analysis ? makeAI(analysis, tokens, lang) : null), [analysis, tokens, lang]);
  // 解析できなかった理由（あれば）。あるときは、簡易辞書に切り替えず、単語の小窓にも理由を出す
  const aiWhy = !ai && session.materialId && aiStatus !== 'loading' && aiStatus !== 'idle' && aiStatus !== 'ready' ? problemText(aiStatus, lang) : null;

  // highlights: [{ id, start, end, text, entry|null }]（start/end はトークン番号・両端含む）
  const [highlights, setHighlights] = useState([]);
  // 「もう一度解析する」が成功したら、理由を出していた単語に、AIの意味を入れる
  useEffect(() => {
    if (!ai) return;
    setHighlights((hs) => {
      if (!hs.some((h) => h.blocked)) return hs;
      return hs.map((h) => {
        if (!h.blocked) return h;
        const e = ai.entryFor(h.start, h.end);
        if (e) return { ...h, blocked: false, entry: e };
        lookupWord(h.text, lang, sentenceAround(tokens, h.start, h.end)).then((entry) => setHighlights((xs) => xs.map((y) => (y.id === h.id ? { ...y, entry } : y))));
        return { ...h, blocked: false };
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ai]);
  // popup:
  //  word : { id, kind:'word', hid, anchorTop, anchorBottom, anchorX }（本文内に出る小窓）
  //  range: { id, kind:'range', text, result|null, card:'bottom'|'top' }（画面固定カード）
  const [popup, setPopup] = useState(null);
  const tut = useScreenTutorial('reader');

  // 文章の画面を、触りながら5分以上開いていたら「学習した」と判定する（ノートの「読んだ」・最後に学習した日）
  useEffect(() => {
    const id = session.materialId;
    if (!id) return undefined;
    const st = { ms: 0, last: Date.now(), done: false };
    const touch = () => { st.last = Date.now(); };
    const evs = ['pointerdown', 'keydown', 'scroll', 'wheel', 'touchstart'];
    evs.forEach((e) => window.addEventListener(e, touch, { passive: true, capture: true }));
    const iv = window.setInterval(() => {
      if (st.done || document.visibilityState !== 'visible' || Date.now() - st.last > IDLE_MS) return; // 触っていない間は数えない
      st.ms += 1000;
      if (st.ms >= studyMs()) { st.done = true; markStudied(id); }
    }, 1000);
    return () => { window.clearInterval(iv); evs.forEach((e) => window.removeEventListener(e, touch, { capture: true })); };
  }, [session.materialId]);
  const settings = useMemo(loadSettings, []); // ホームの「設定」で決めた内容（色分けなど）
  const [alwaysDetail, setAlwaysDetail] = useState(loadAlwaysDetail); // 「いつも詳しく」設定
  const [openDetailId, setOpenDetailId] = useState(null); // 「詳しく見る」を開いた小窓の id
  const [openTableId, setOpenTableId] = useState(null); // 活用表を開いた小窓の id
  const [aiTables, setAiTables] = useState({}); // 小窓の id → AIに頼んだ活用表の状態 { status: 'loading'|'done'|'fail', table, reason }
  // 「活用表」ボタン：開くとき、AIで作る動詞なら、その時制の表を頼む（保存済みならすぐ出る）
  const toggleTable = (entry, id) => {
    const opening = openTableId !== id;
    setOpenTableId(opening ? id : null);
    const req = entry?.tableReq;
    if (!opening || !req) return;
    const cur = aiTables[id];
    if (cur && cur.status !== 'fail') return;
    setAiTables((m) => ({ ...m, [id]: { status: 'loading' } }));
    getTable(req).then((r) => setAiTables((m) => ({ ...m, [id]: r.ok ? { status: 'done', table: r.table } : { status: 'fail', reason: r.reason } })));
  };
  const tableFailText = (reason) => (reason === 'limit' ? t('table.limit', '今日のAIの回数が上限です。あしたまた使えます') : reason === 'busy' ? t('table.busy', 'AIが混んでいます。少し待って、もう一度ボタンを押してください') : reason === 'off' ? t('table.off', 'AIを使う設定がオフです') : t('table.fail', '活用表を取れませんでした。もう一度ボタンを押してください'));
  const [toast, setToast] = useState('');
  const [saving, setSaving] = useState(false);
  const [leave, setLeave] = useState(null); // 保存していないハイライトがあるまま、戻る／移動しようとしたときの確認 { move, run }

  // 日本語訳（各段落の直下に表示）
  const [showTrans, setShowTrans] = useState(false);
  const [sentTrans, setSentTrans] = useState(null); // 段落ごとの文リスト [[{start,end,ja}]] | null
  const [grammarSt, setGrammarSt] = useState('idle'); // 文法の解説: 'idle' | 'loading' | 'done' | 'fail'
  // 解析が進んで、新しく訳ができたとき、表示中の訳も更新する
  useEffect(() => {
    if (!showTrans || !analysis?.sentences?.length) return undefined;
    let alive = true;
    translateSentences(paragraphs.map((p) => p.text), lang, analysis).then((v) => { if (alive) setSentTrans(v); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis, showTrans]);
  const grammarOf = useMemo(() => {
    const m = new Map();
    for (const x of analysis?.sentences ?? []) if (x.g) m.set(normSentence(x.s), x.g);
    return m;
  }, [analysis]);

  // マイ教材
  const [displayTitle, setDisplayTitle] = useState(session.title);
  const [materialId, setMaterialId] = useState(session.materialId ?? null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const bodyRef = useRef(null);
  const popupRef = useRef(null);
  const idRef = useRef(0);
  const downRef = useRef(null); // 直近のポインタ操作 { x, y, t, moved, selected, hadSelection }
  const lastSelKey = useRef(null);
  const lastTap = useRef(null); // 直前の有効なタップ { t, x, y, undo }
  const guardUntil = useRef(0); // この時刻までタップ判定を無効にする

  // 段落（空行で区切る）。各段落の下に訳を並べるために使う
  const paragraphs = useMemo(() => {
    const out = [];
    let cur = [];
    const flush = () => {
      if (cur.some((t) => t.type === 'word' || t.type === 'punct')) out.push(cur);
      cur = [];
    };
    // 改行トークンは1つずつ来ることがあるので、「連続する改行の合計が2以上」で段落を区切る
    let pending = []; // 連続中の改行トークン
    const newlines = (ts) => ts.reduce((n, t) => n + (t.text.match(/\n/g) || []).length, 0);
    for (const t of tokens) {
      if (t.type === 'break' || (pending.length > 0 && t.type === 'space')) {
        pending.push(t);
        continue;
      }
      if (pending.length > 0) {
        if (newlines(pending) >= 2) flush();
        else cur.push(...pending.filter((x) => x.type === 'break'));
        pending = [];
      }
      cur.push(t);
    }
    flush();
    return out.map((toks) => {
      let c = 0;
      const starts = toks.map((t) => {
        const st = c;
        c += t.text.length;
        return st;
      });
      return { tokens: toks, starts, text: toks.map((t) => t.text).join('') };
    });
  }, [tokens]);

  // トークン番号 -> ハイライトid
  const hlByToken = useMemo(() => {
    const map = new Map();
    for (const h of highlights) for (let i = h.start; i <= h.end; i++) map.set(i, h.id);
    return map;
  }, [highlights]);

  // ハイライトごとの色（品詞で色分け。辞書の結果が届くまでは標準の黄色）
  const hlColors = useMemo(() => {
    const m = new Map();
    for (const h of highlights) m.set(h.id, highlightColor(settings, h.entry));
    return m;
  }, [highlights, settings]);

  const popupHl = popup?.kind === 'word' ? highlights.find((h) => h.id === popup.hid) : null;

  const selectionInArticle = () => {
    const sel = window.getSelection();
    return !!sel && !sel.isCollapsed && !!bodyRef.current?.contains(sel.anchorNode);
  };

  const clearSelection = () => {
    lastSelKey.current = null;
    window.getSelection()?.removeAllRanges();
  };

  const closeRange = () => {
    clearSelection();
    setPopup(null);
  };

  // ---- 日本語訳の表示切り替え（初回だけ取得）----
  const toggleTrans = async () => {
    const next = !showTrans;
    setShowTrans(next);
    setPopup(null); // 段落の高さが変わるので、位置を持つ小窓は閉じる
    clearSelection();
    if (next && !sentTrans) {
      setSentTrans(await translateSentences(paragraphs.map((p) => p.text), lang, analysis));
    }
    // AIの解析があるときは、文法の解説も、あわせて頼む（できた分は保存してあるので、2回目からは待たない）
    if (next && analysis && session.materialId && aiAvailable(lang)) {
      setGrammarSt('loading');
      const r = await ensureGrammar({ materialId: session.materialId, text, lang });
      if (r.analysis) setAnalysis(r.analysis);
      setGrammarSt(r.ok ? 'done' : 'fail');
    }
  };

  // 直前のタップ（ハイライト付与/解除）を取り消す。選択操作の前触れだったと分かった時に使う
  const undoLastTap = useCallback(() => {
    const lt = lastTap.current;
    lastTap.current = null;
    if (lt && Date.now() - lt.t < UNDO_WINDOW_MS) lt.undo();
  }, []);

  // 「選択操作が始まった」ことを検知した時の共通処理
  const signalSelection = useCallback(() => {
    guardUntil.current = Date.now() + SELECTION_GUARD_MS;
    if (downRef.current) downRef.current.selected = true;
    undoLastTap();
  }, [undoLastTap]);

  // ---- ポインタ操作の記録（タップ vs 長押し/ドラッグの判定材料）----
  const onPointerDown = (e) => {
    const now = Date.now();
    // 近い位置での2回目のタップ = ダブルタップ（スマホでは単語選択の前触れ）。
    // 1回目で付いたハイライトを取り消し、この2回目の click もタップとして扱わない。
    const lt = lastTap.current;
    const doubleTap =
      !!lt &&
      now - lt.t < DOUBLE_TAP_MS &&
      Math.hypot(e.clientX - lt.x, e.clientY - lt.y) < DOUBLE_TAP_DIST;
    if (doubleTap) {
      undoLastTap();
      guardUntil.current = now + SELECTION_GUARD_MS;
    }
    downRef.current = {
      x: e.clientX,
      y: e.clientY,
      t: now,
      moved: false,
      selected: false,
      doubleTap,
      pointerType: e.pointerType,
      hadSelection: selectionInArticle(),
    };
  };
  const onPointerMove = (e) => {
    const d = downRef.current;
    if (d && !d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) > MOVE_TOLERANCE) d.moved = true;
  };
  const onPointerCancel = () => {
    if (downRef.current) downRef.current.moved = true; // スクロール開始など
  };
  const onContextMenu = () => signalSelection(); // 長押しメニュー = 選択操作

  // ---- タップ処理（イベント委譲）----
  const handleBodyClick = useCallback(
    (e) => {
      const d = downRef.current;
      // 長押し・ドラッグ・テキスト選択の一部として飛んできた click はタップとして扱わない
      if (!d || d.moved || d.selected || d.doubleTap || Date.now() - d.t > LONG_PRESS_MS) return;
      // 選択操作を検知した直後は、単語のクリックを完全に無効化
      if (Date.now() < guardUntil.current) return;

      // 選択が残っている状態でのタップ：選択と小窓を閉じるだけ（ハイライトは付けない）
      if (d.hadSelection || selectionInArticle()) {
        closeRange();
        return;
      }

      const el = e.target.closest('[data-i]');
      if (!el) {
        setPopup(null); // 余白タップ：小窓だけ閉じる
        return;
      }
      const i = Number(el.dataset.i);

      // ① ハイライト済み → 解除
      const existing = hlByToken.get(i);
      if (existing) {
        const removed = highlights.find((h) => h.id === existing);
        setHighlights((hs) => hs.filter((h) => h.id !== existing));
        setPopup(null);
        lastTap.current = {
          t: Date.now(),
          x: e.clientX,
          y: e.clientY,
          undo: () => setHighlights((hs) => (hs.some((h) => h.id === removed.id) ? hs : [...hs, removed])),
        };
        return;
      }

      // ② 新規：文脈を考慮して熟語・表現の範囲を決める
      const { start, end } = ai?.findRange(i) ?? findRange(tokens, i, lang); // AIの結果があれば、イディオムの範囲もそこから
      const phrase = tokens
        .slice(start, end + 1)
        .map((t) => t.text)
        .join('');
      const id = ++idRef.current;

      const replaced = highlights.filter((h) => !(h.end < start || h.start > end));
      setHighlights((hs) => [
        // 重なる既存ハイライト（例: 単語→熟語に広がった場合）は置き換える
        ...hs.filter((h) => h.end < start || h.start > end),
        { id, start, end, text: phrase, entry: null },
      ]);
      lastTap.current = {
        t: Date.now(),
        x: e.clientX,
        y: e.clientY,
        undo: () => {
          setHighlights((hs) => [...hs.filter((h) => h.id !== id), ...replaced]);
          setPopup((p) => (p?.hid === id ? null : p));
        },
      };

      const bRect = bodyRef.current.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      setPopup({
        id,
        kind: 'word',
        hid: id,
        anchorTop: r.top - bRect.top,
        anchorBottom: r.bottom - bRect.top,
        anchorX: r.left + r.width / 2 - bRect.left,
      });

      const context = sentenceAround(tokens, start, end);
      const fromAI = ai?.entryFor(start, end);
      // AIで解析できていないときは、簡易辞書の意味を出さず、理由を出す（小窓の「もう一度解析する」で、やりなおせる）
      if (!fromAI && aiWhy) {
        setHighlights((hs) => hs.map((h) => (h.id === id ? { ...h, blocked: true } : h)));
        return;
      }
      (fromAI ? Promise.resolve(fromAI) : lookupWord(phrase, lang, context)).then((entry) => {
        setHighlights((hs) => hs.map((h) => (h.id === id ? { ...h, entry } : h)));
      });
    },
    [hlByToken, highlights, tokens, lang, ai, aiWhy],
  );

  // ---- 長押し／ドラッグ選択 → 範囲の翻訳（画面固定カードに表示）----
  const evalSelection = useCallback(() => {
    const art = bodyRef.current;
    const sel = window.getSelection();
    if (!art || !sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);

    const a = tokenFromBoundary(range.startContainer, range.startOffset, art, false);
    const b = tokenFromBoundary(range.endContainer, range.endOffset, art, true);
    if (a == null || b == null) return;

    let start = Math.min(a, b);
    let end = Math.max(a, b);
    const blank = (t) => t.type === 'space' || t.type === 'break';
    while (start <= end && blank(tokens[start])) start++;
    while (end >= start && blank(tokens[end])) end--;
    if (start > end) return;
    if (!tokens.slice(start, end + 1).some((t) => t.type === 'word')) return;

    const key = `${start}-${end}`;
    if (lastSelKey.current === key) return; // 同じ範囲は再取得しない
    lastSelKey.current = key;

    const selText = tokens
      .slice(start, end + 1)
      .map((t) => (t.type === 'break' ? ' ' : t.text))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();

    // 選択範囲に被らない側（下を優先）にカードを出す
    const rects = range.getClientRects();
    const first = rects[0] ?? range.getBoundingClientRect();
    const last = rects[rects.length - 1] ?? first;
    const roomBelow = window.innerHeight - last.bottom;
    const roomAbove = first.top - HEADER_H;
    const card = roomBelow >= CARD_ROOM || roomAbove < CARD_ROOM ? 'bottom' : 'top';

    const id = ++idRef.current;
    setPopup({ id, kind: 'range', text: selText, result: null, card });

    translateSelection(selText, lang, sentenceAround(tokens, start, end), analysis).then((result) => {
      setPopup((p) => (p && p.id === id ? { ...p, result } : p));
    });
  }, [tokens, lang, analysis]);

  useEffect(() => {
    let timer;
    const onChange = () => {
      window.clearTimeout(timer);
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        lastSelKey.current = null; // 選択が解除された
        return;
      }
      if (bodyRef.current?.contains(sel.anchorNode)) {
        signalSelection(); // 進行中のタップを無効化／直前のタップを取り消し
        timer = window.setTimeout(evalSelection, SELECTION_DEBOUNCE_MS);
      }
    };
    document.addEventListener('selectionchange', onChange);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('selectionchange', onChange);
    };
  }, [evalSelection, signalSelection]);

  // ---- 単語小窓の位置決め（画面下にはみ出すなら上側に出す）----
  useLayoutEffect(() => {
    const el = popupRef.current;
    if (popup?.kind !== 'word' || !el || !bodyRef.current) return;
    const bRect = bodyRef.current.getBoundingClientRect();
    const h = el.offsetHeight;
    const w = el.offsetWidth;

    let top = popup.anchorBottom + 8;
    const wouldOverflowBottom = bRect.top + top + h > window.innerHeight - 12;
    const roomAbove = bRect.top + popup.anchorTop - h - 8 > HEADER_H + 4;
    if (wouldOverflowBottom && roomAbove) top = popup.anchorTop - h - 8;

    const left = Math.max(0, Math.min(popup.anchorX - w / 2, bRect.width - w));
    el.style.top = `${top}px`;
    el.style.left = `${left}px`;
    el.style.visibility = 'visible';
  }, [popup, popupHl?.entry, openDetailId, openTableId, aiTables, alwaysDetail]);

  // ---- トースト ----
  const toastTimer = useRef(null);
  const showToast = (msg) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 2400);
  };
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  // ---- 単語の保存 ----
  const handleSave = async () => {
    if (highlights.length === 0 || saving) return;
    setSaving(true);
    setPopup(null);
    try {
      const items = await Promise.all(
        highlights.map(async (h) => {
          const context = sentenceAround(tokens, h.start, h.end);
          const entry = h.entry ?? ai?.entryFor(h.start, h.end) ?? (await lookupWord(h.text, lang, context));
          return {
            lang, // 教材／AI生成で選んだ言語に自動で紐づく
            text: h.text,
            lemma: entry.lemma,
            pos: entry.pos,
            meaning: entry.meaning,
            conj: entry.conj,
            context,
            // どの文章から来た単語か（単語帳で文章ごとのフォルダーになる）
            sourceKey: session.sourceKey ?? textKey(text),
            sourceTitle: session.sourceTitle ?? displayTitle,
            materialId: materialId ?? undefined,
          };
        }),
      );
      const { added, skipped, list } = addToWordbook(items);
      onWordbookChanged?.(list.length);
      showToast(
        skipped > 0
          ? `${added}語を保存しました（${skipped}語は保存済み）`
          : `${added}語を単語帳に保存しました（20分後から復習できます）`,
      );
    } finally {
      setSaving(false);
    }
  };

  // ---- 文章（ライブラリ）の保存 ----
  const saveMaterialAs = (title, { instant = false } = {}) => {
    const wasSaved = !!materialId;
    const { record, list } = upsertMaterial({
      id: materialId,
      title,
      text,
      lang,
      source,
      level,
      genre,
    });
    setMaterialId(record.id);
    setDisplayTitle(record.title);
    onMaterialsChanged?.(list.length);
    setSheetOpen(false);
    showToast(
      wasSaved
        ? 'タイトルを変更しました'
        : instant
          ? `「${record.title}」をライブラリに保存しました`
          : 'ライブラリに保存しました',
    );
  };

  // AI生成の文章は、AIが付けたタイトルでワンタップ保存（タイトルは後から一覧で変更できる）。
  // ペーストした文章／保存済みの文章は、タイトル入力（画面上部）を開く。
  const handleSaveMaterialClick = () => {
    if (!materialId && source === 'ai') saveMaterialAs(displayTitle, { instant: true });
    else setSheetOpen(true);
  };

  // 戻る・前後の文章へ移るとき、保存していないハイライトがあれば、確認の窓を出す
  const requestLeave = (run, move = false) => {
    if (highlights.length > 0 && !saving) setLeave({ run, move });
    else run();
  };
  const handleBack = () => requestLeave(onBack);
  useBackHandler(handleBack);
  const go = (m) => {
    if (!m) return;
    requestLeave(() => onGoto?.(m), true);
  };
  const saveAndLeave = async () => {
    const run = leave?.run;
    setLeave(null);
    await handleSave();
    run?.();
  };

  // ---- 描画 ----
  const renderToken = (t) => {
    if (t.type === 'break') return <br key={t.i} data-t={t.i} />;
    const hid = hlByToken.get(t.i);
    const clickable = t.type === 'word' || (t.type === 'space' && hid !== undefined);
    const cls = [t.type === 'word' ? 'w' : '', hid !== undefined ? 'hl' : '']
      .filter(Boolean)
      .join(' ');
    const parts = ai?.partsAt(t.i) ?? null; // 韓国語：語幹と助詞を分けて見せる
    const color = hid !== undefined ? hlColors.get(hid) : null;
    const style = color ? { '--pen': color, '--pen-edge': `color-mix(in srgb, ${color} 80%, #000)` } : undefined;
    return (
      <span
        key={t.i}
        className={cls || undefined}
        style={style}
        data-t={t.i}
        data-i={clickable ? t.i : undefined}
      >
        {parts && t.type === 'word' && t.text.length > parts[0].s.length && t.text.startsWith(parts[0].s) ? (
          <>
            {parts[0].s}
            <span className="kp">{t.text.slice(parts[0].s.length)}</span>
          </>
        ) : t.text}
      </span>
    );
  };

  const range = popup?.kind === 'range' ? popup : null;
  // 翻訳カードが出ている間は、App 側の「戻る」「ホームへ」も隠す（かぶらないように）
  useEffect(() => {
    if (range) document.body.dataset.rangeOpen = '1';
    else delete document.body.dataset.rangeOpen;
    return () => { delete document.body.dataset.rangeOpen; };
  }, [range]);

  return (
    <div className="screen reader">
      <header className="topbar">
        <button className="btn ghost back-btn" onClick={handleBack} aria-label="戻る">
          ← 戻る
        </button>
        <h2 className="title">{displayTitle}</h2>
        <button
          className="btn primary small"
          onClick={() => handleSave()}
          disabled={highlights.length === 0 || saving}
          aria-label="ハイライトした単語を保存"
          data-testid="save-top"
        >
          保存{highlights.length > 0 ? ` (${highlights.length})` : ''}
        </button>
      </header>

      {meta?.note && <div className="note">{meta.note}</div>}
      {aiNoteOpen && (aiStatus === 'loading' || aiWhy) && (
        <div className={'ai-banner ' + (aiStatus === 'loading' ? 'loading' : 'problem')} role="status" onClick={() => aiStatus !== 'loading' && setAiNoteOpen(false)} data-testid="ai-banner">
          {aiStatus === 'loading' ? t('ai.loading', '🤖 AIが解析しています…できるまでは、簡易辞書で表示します。') : aiWhy}
          {aiStatus !== 'loading' && aiDetail && <div className="ai-detail" data-testid="ai-detail">{t('ai.detail', '原因のメモ')}: {aiDetail}</div>}
          {aiStatus !== 'loading' && (
            <div className="ai-banner-actions">
              <button type="button" className="btn small" onClick={(e) => { e.stopPropagation(); retry(); }} data-testid="banner-retry">{t('ai.retry', 'もう一度解析する')}</button>
              <span className="ai-banner-close">{t('ai.close', 'タップで閉じる')}</span>
            </div>
          )}
        </div>
      )}

      <main className={'content' + (range ? ' has-card' : '')}>
        {/* 上部に固定する操作バー：保存／日本語訳の切り替え */}
        <div className="action-row">
          <button
            className={'material-save' + (materialId ? ' saved' : '')}
            onClick={handleSaveMaterialClick}
            data-testid="save-material"
          >
            {materialId ? '✓ 保存済み（タイトル変更）' : '📚 この文章を保存'}
          </button>
          <button
            className={'trans-toggle' + (showTrans ? ' on' : '')}
            onClick={toggleTrans}
            aria-pressed={showTrans}
            data-testid="trans-toggle"
          >
            {showTrans ? '🌐 日本語訳を隠す' : '🌐 日本語訳を表示'}
          </button>
        </div>
        <div className="speed-row"><HelpButton onClick={tut.show} /></div>

        <p className="reader-tip">
          タップ：単語の意味＋ハイライト（再タップで解除） ／ 長押し・ドラッグ：選んだ文やフレーズを翻訳
        </p>

        <article
          ref={bodyRef}
          className="reading"
          lang={lang}
          dir={lang === 'ar' ? 'rtl' : undefined}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerCancel={onPointerCancel}
          onContextMenu={onContextMenu}
          onDoubleClick={signalSelection}
          onMouseUp={() => window.setTimeout(evalSelection, 0)}
          onClick={handleBodyClick}
          data-testid="reading"
        >
          {paragraphs.map((para, k) => {
            // 訳の表示中は、文ごとにブロックにして、その真下に訳を置く
            const sents = showTrans ? sentTrans?.[k] : null;
            if (sents) {
              return (
                <div className="para" key={k}>
                  {sents.map((st, j) => (
                    <div className="sent-block" key={j}>
                      <div className="sent">
                        {para.tokens
                          .filter((_, i) => para.starts[i] >= st.start && para.starts[i] < st.end)
                          .map(renderToken)}
                      </div>
                      <div className="sent-trans" lang="ja" data-testid="sent-trans">
                        <SpeakButton
                          className="sent-speak"
                          speed={false}
                          lang={lang}
                          text={para.tokens.filter((_, i) => para.starts[i] >= st.start && para.starts[i] < st.end).map((t) => t.text).join('').trim()}
                        />
                        {st.ja ?? <span className="sent-trans-note">（モック未対応）</span>}
                      </div>
                      {(() => {
                        const gtxt = grammarOf.get(normSentence(para.text.slice(st.start, st.end)));
                        if (gtxt) return <div className="sent-grammar" lang="ja" data-testid="sent-grammar"><span className="sent-grammar-label">📘 {t('grammar.label', '文法の解説')}</span>{gtxt}</div>;
                        if (grammarSt === 'loading' && st.ja) return <div className="sent-grammar-note">{t('grammar.loading', '📘 文法を解説しています…')}</div>;
                        return null;
                      })()}
                    </div>
                  ))}
                </div>
              );
            }
            return (
              <React.Fragment key={k}>
                <div className="para">{para.tokens.map(renderToken)}</div>
                {showTrans && (
                  <div className="sent-trans" lang="ja">
                    <span className="sent-trans-note">翻訳しています…</span>
                  </div>
                )}
              </React.Fragment>
            );
          })}

          {popup?.kind === 'word' && popupHl && (
            <div
              key={popup.id}
              ref={popupRef}
              className="popup"
              role="dialog"
              onClick={(e) => {
                e.stopPropagation();
                setPopup(null); // 小窓だけ閉じる（ハイライトは残す）
              }}
            >
              <div className="popup-head">
                <span className="popup-text">{popupHl.text}</span>
                <SpeakButton text={popupHl.text} lang={lang} />
                {popupHl.entry && popupHl.entry.lemma !== popupHl.text && (
                  <span className="popup-lemma">← {popupHl.entry.lemma}</span>
                )}
              </div>
              {popupHl.entry ? (
                <>
                  {settings.showReading && <Reading pron={popupHl.entry.pron} />}
                  <div className="popup-pos">
                    {settings.colorByPos && popupHl.entry.found !== false && (
                      <span className="pos-dot" style={{ background: settings.colors[posCategory(popupHl.entry.pos)] }} aria-hidden="true" />
                    )}
                    {popupHl.entry.pos}
                  </div>
                  <FormTags
                    tags={popupHl.entry.formTags}
                    open={openTableId === popup.id}
                    onToggle={popupHl.entry.table || popupHl.entry.tableReq ? () => toggleTable(popupHl.entry, popup.id) : undefined}
                  />
                  {openTableId === popup.id && (() => {
                    const en = popupHl.entry;
                    const st = aiTables[popup.id];
                    if (!en.tableReq) return en.table ? <ConjTable table={en.table} /> : null;
                    if (st?.status === 'done') return <ConjTable table={st.table} />;
                    if (st?.status === 'fail' && en.table) return <ConjTable table={en.table} />; // AIで取れないときは、手作りの表（あれば）
                    return (
                      <div className="wd-block conj" onClick={(e) => e.stopPropagation()} data-testid="conj-status" role="status">
                        <div className="wd-note">{st?.status === 'fail' ? tableFailText(st.reason) : t('table.loading', '活用表を作っています…')}</div>
                      </div>
                    );
                  })()}
                  <div className="popup-meaning">{popupHl.entry.meaning}</div>
                  {popupHl.entry.parts && (
                    <div className="popup-parts" data-testid="popup-parts">
                      {popupHl.entry.parts.map((x, k) => (
                        <div key={k} className="popup-part"><b>{x.s}</b> <span className="popup-part-pos">{x.p}</span> {x.m}</div>
                      ))}
                    </div>
                  )}
                  {popupHl.entry.conj && <div className="popup-conj">{popupHl.entry.conj}</div>}
                  <WordDetail
                    detail={popupHl.entry}
                    open={openDetailId === popup.id}
                    always={alwaysDetail}
                    onToggle={() => setOpenDetailId((id) => (id === popup.id ? null : popup.id))}
                  />
                </>
              ) : popupHl.blocked && aiWhy ? (
                <div className="popup-why" data-testid="popup-why" role="status">
                  <div className="popup-why-title">{t('ai.why.title', '⚠ AIで解析できていないため、意味を表示できません')}</div>
                  <div className="popup-why-body">{aiWhy}</div>
                  {aiDetail && <div className="ai-detail">{t('ai.detail', '原因のメモ')}: {aiDetail}</div>}
                  <button type="button" className="btn small popup-why-retry" onClick={(e) => { e.stopPropagation(); retry(); }} data-testid="popup-retry">
                    {t('ai.retry', 'もう一度解析する')}
                  </button>
                </div>
              ) : popupHl.blocked ? (
                <div className="popup-loading" data-testid="popup-retrying">{t('ai.retrying', 'AIが解析しています…できたら、ここに意味が出ます')}</div>
              ) : (
                <div className="popup-loading">調べています…</div>
              )}
              <div className="popup-foot">
                <label className="popup-always" onClick={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    checked={alwaysDetail}
                    onChange={(e) => {
                      setAlwaysDetail(e.target.checked);
                      saveAlwaysDetail(e.target.checked);
                    }}
                  />
                  いつも詳しく表示
                </label>
                <span>タップで閉じる</span>
              </div>
            </div>
          )}
        </article>

      </main>

      {/* 範囲選択の翻訳：画面に固定。OSのコピーメニュー（選択範囲の近く）と重ならない */}
      {range && (
        <aside
          className={'range-card ' + range.card}
          role="dialog"
          aria-label="選択範囲の翻訳"
          data-testid="range-card"
        >
          <button className="range-close" onClick={closeRange} aria-label="閉じる">
            ✕
          </button>
          <div className="popup-pos">
            選択範囲の翻訳{range.result?.kind === 'sentence' ? '（文）' : '（フレーズ）'}
          </div>
          <div className="popup-src">
            {range.text}
            <SpeakButton className="range-speak" lang={lang} text={range.text} />
          </div>
          {range.result ? (
            <>
              <div className="popup-meaning">{range.result.text}</div>
              {range.result.note && <div className="popup-note">{range.result.note}</div>}
              {range.result.sentence && (
                <div className="popup-conj">この文の訳：{range.result.sentence}</div>
              )}
            </>
          ) : (
            <div className="popup-loading">翻訳しています…</div>
          )}
        </aside>
      )}

      {sheetOpen && (
        <TitleSheet
          heading={materialId ? 'タイトルを変更' : 'この文章を保存'}
          initial={displayTitle}
          confirmLabel={materialId ? '変更する' : '保存する'}
          onSave={(t) => saveMaterialAs(t)}
          onClose={() => setSheetOpen(false)}
        />
      )}

      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
      {/* 画面下の操作：保存（中央）・前後の文章（右）・音声の速さ（右下）。翻訳カードが出ている間は、かぶらないよう隠す */}
      {!range && (
        <>
          {nav && (nav.prev || nav.next || nav.isBook) && (
        <nav className="reader-nav" data-testid="reader-nav" aria-label={nav.kind === 'page' ? t('nav.pages', 'ページの移動') : t('nav.texts', '文章の移動')}>
          <button className="btn reader-nav-btn" disabled={!nav.prev} onClick={() => go(nav.prev)} data-testid="nav-prev"
            aria-label={nav.kind === 'page' ? t('nav.prevpage', '前のページ') : t('nav.prevtext', '前の文章')}>‹</button>
          <span className="reader-nav-label" data-testid="nav-label">
            {nav.kind === 'page' ? t('nav.pageof', '{i} / {n} ページ', { i: nav.index, n: nav.total }) : t('nav.textof', '{i} / {n} 件目', { i: nav.index, n: nav.total })}
          </span>
          <button className="btn reader-nav-btn" disabled={!nav.next && !nav.isBook} onClick={() => (nav.next ? go(nav.next) : onAddPage?.())} data-testid="nav-next"
            aria-label={nav.kind === 'page' ? (nav.next ? t('nav.nextpage', '次のページ') : t('nav.addpage', '次のページを登録')) : t('nav.nexttext', '次の文章')}>›</button>
        </nav>
      )}
        </>
      )}

      {leave && (
        <div className="sheet-backdrop" onClick={() => setLeave(null)}>
          <div className="sheet menu-sheet" role="alertdialog" aria-label={t('leave.title', '単語を保存せずに戻りますか？')} onClick={(e) => e.stopPropagation()} data-testid="leave-dialog">
            <h3 className="sheet-title menu-title">{leave.move ? t('leave.title.move', '単語を保存せずに移動しますか？') : t('leave.title', '単語を保存せずに戻りますか？')}</h3>
            <p className="menu-confirm">{t('leave.body', 'ハイライトした単語が {n} 個、まだ保存されていません。', { n: highlights.length })}</p>
            <div className="menu-actions">
              <button className="btn primary block" onClick={saveAndLeave} data-testid="leave-save">{leave.move ? t('leave.save.move', '保存して移動') : t('leave.save', '保存して戻る')}</button>
              <button className="btn block danger-text" onClick={() => { const r = leave.run; setLeave(null); r?.(); }} data-testid="leave-discard">{leave.move ? t('leave.discard.move', 'そのまま移動') : t('leave.discard', 'そのまま戻る')}</button>
              <button className="btn ghost block" onClick={() => setLeave(null)}>{t('common.cancel', 'キャンセル')}</button>
            </div>
          </div>
        </div>
      )}
      {tut.node}
    </div>
  );
}
