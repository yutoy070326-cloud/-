// AIを呼んで、結果を ai-jobs に置く（バックグラウンド関数と、受付関数の「その場で実行」の両方が使う）
// 途中経過（どこまで進んだか）も、ときどき書く。画面の「○%」はこれを読む。
import { translateWithDeepL, deeplSupports } from './deepl.mjs';
import { buildPrompt, callAI, pickProvider, parseJson, normalizeOutput, normalizeGrammar, estimateProgress } from './aiCore.mjs';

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
    if (deeplTr && input.mode !== 'grammar') result.tr = deeplTr.map((x) => String(x).slice(0, 600));
    await chain;
    const model = `${meta.model ?? provider.model}${deeplTr ? ' +DeepL' : meta.deepl ? ` (DeepL×:${meta.deepl})` : ''}`;
    await jobs.setJSON(jobId, { status: 'done', created, result, meta: { model, ms: Date.now() - t0 } });
  } catch (e) {
    await chain;
    await jobs.setJSON(jobId, { status: 'error', created, error: String(e?.message ?? e).slice(0, 120) });
  }
}
