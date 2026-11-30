// AIを呼んで、結果を ai-jobs に置く（バックグラウンド関数と、受付関数の「その場で実行」の両方が使う）
// 途中経過（どこまで進んだか）も、ときどき書く。画面の「○%」はこれを読む。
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
    const { system, user } = buildPrompt(input);
    const provider = pickProvider(env);
    if (!provider) throw new Error('not_configured');
    const text = await callAI(provider, { system, user, onText, meta });
    const raw = parseJson(text);
    const result = input.mode === 'grammar'
      ? normalizeGrammar(raw, { sentenceCount: input.sentences.length })
      : normalizeOutput(raw, { wordIdx: input.words.map((w) => w.i), sentenceCount: input.sentences.length });
    await chain;
    await jobs.setJSON(jobId, { status: 'done', created, result, meta: { model: meta.model ?? provider.model, ms: Date.now() - t0 } });
  } catch (e) {
    await chain;
    await jobs.setJSON(jobId, { status: 'error', created, error: String(e?.message ?? e).slice(0, 120) });
  }
}
