// AIを呼んで、結果を ai-jobs に置く（バックグラウンド関数と、受付関数の「その場で実行」の両方が使う）
// 途中経過（どこまで進んだか）も、ときどき書く。画面の「○%」はこれを読む。
import { translateWithDeepL, deeplSupports } from './deepl.mjs';
import { missingWords, neededWords, buildPrompt, buildTablePrompt, normalizeTable, callAI, pickProvider, parseJson, normalizeOutput, normalizeGrammar, estimateProgress } from './aiCore.mjs';

export async function runJob({ jobs, jobId, created, input, env }) {
  // 途中経過の書きこみは、順番どおりに1つずつ（あとから「できた」を書くとき、追い越されないように）
  const t0 = Date.now();
  const meta = {};
  let chain = Promise.resolve();
  let lastWrite = 0;
  let best = 0;
  const onText = input.mode === 'grammar' ? undefined : (partial) => {
    const now = Date.now();
    if (now - lastWrite < 1000) return;
    lastWrite = now;
    best = Math.max(best, estimateProgress(partial, { wordIdx: input.words.map((w) => w.i), sentenceCount: input.sentences.length }));
    const progress = best;
    chain = chain.then(() => jobs.setJSON(jobId, { status: 'pending', created, progress })).catch(() => {});
  };
  try {
    const provider = pickProvider(env);
    if (!provider) throw new Error('not_configured');
    // 動詞の活用表：小さなお願い（翻訳・補い直しは、いらない）
    if (input.mode === 'table') {
      const tp = buildTablePrompt(input);
      const tt = await callAI(provider, { system: tp.system, user: tp.user, meta });
      const table = normalizeTable(parseJson(tt));
      await jobs.setJSON(jobId, { status: 'done', created, result: table, meta: { model: meta.model ?? provider.model, ms: Date.now() - t0 } });
      return;
    }
    // 文の翻訳は DeepL（無料）に任せられるなら任せる。できなければ、今までどおりAIに訳してもらう
    let deeplTr = null;
    if (input.mode !== 'grammar' && env.DEEPL_API_KEY && deeplSupports(input.lang)) {
      try {
        deeplTr = await translateWithDeepL({ apiKey: env.DEEPL_API_KEY, lang: input.lang, sentences: input.sentences, fetchImpl: globalThis.fetch });
        meta.deepl = 'ok';
      } catch (e) {
        meta.deepl = String(e?.message ?? e).slice(0, 40);
      }
    }
    const { system, user } = buildPrompt({ ...input, noTr: Boolean(deeplTr) });
    const text = await callAI(provider, { system, user, onText, meta });
    const raw = parseJson(text);
    const result = input.mode === 'grammar'
      ? normalizeGrammar(raw, { sentenceCount: input.sentences.length })
      : normalizeOutput(raw, { wordIdx: input.words.map((w) => w.i), sentenceCount: input.sentences.length });
    // AIが、一部の単語にしか意味を返さなかったとき、足りない単語だけ、もう一度頼む（足りないと、タップで簡易辞書になるため）
    if (input.mode !== 'grammar') {
      meta.dropped = (result.dropped ?? 0) + (raw._salvaged?.skipped ?? 0); // 崩れて飛ばした項目も、「無効」に数える
      const miss = missingWords(input.words, result.e);
      meta.missing = miss.length;
      if (miss.length > 0) {
        try {
          const p2 = buildPrompt({ ...input, words: miss, noTr: true, fill: true });
          const t2 = await callAI(provider, { system: p2.system, user: p2.user, meta: {} });
          const r2 = normalizeOutput(parseJson(t2), { wordIdx: miss.map((w) => w.i), sentenceCount: input.sentences.length });
          result.e.push(...r2.e);
          meta.dropped += r2.dropped ?? 0;
          Object.assign(result.p, r2.p);
          meta.repaired = r2.e.length;
        } catch (e2) {
          meta.repair = 'fail';
        }
      }
      const need = neededWords(input.words);
      const covered = new Set();
      for (const e of result.e) for (const i of e[0]) covered.add(i);
      meta.cover = { n: need.filter((w) => covered.has(w.i)).length, of: need.length };
    }
    delete result.dropped;
    if (deeplTr && input.mode !== 'grammar') result.tr = deeplTr.map((x) => String(x).slice(0, 600));
    await chain;
    const model = `${meta.model ?? provider.model}${deeplTr ? ' +DeepL' : meta.deepl ? ` (DeepL×:${meta.deepl})` : ''}`;
    await jobs.setJSON(jobId, { status: 'done', created, result, meta: { model, ms: Date.now() - t0, cover: meta.cover, missing: meta.missing, dropped: meta.dropped, repaired: meta.repaired, repair: meta.repair } });
  } catch (e) {
    await chain;
    await jobs.setJSON(jobId, { status: 'error', created, error: String(e?.message ?? e).slice(0, 120) });
  }
}
