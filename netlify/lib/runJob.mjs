// AIを呼んで、結果を ai-jobs に置く（バックグラウンド関数と、受付関数の「その場で実行」の両方が使う）
import { buildPrompt, callAI, pickProvider, parseJson, normalizeOutput, normalizeGrammar } from './aiCore.mjs';

export async function runJob({ jobs, jobId, created, input, env }) {
  try {
    const { system, user } = buildPrompt(input);
    const provider = pickProvider(env);
    if (!provider) throw new Error('not_configured');
    const text = await callAI(provider, { system, user });
    const raw = parseJson(text);
    const result = input.mode === 'grammar'
      ? normalizeGrammar(raw, { sentenceCount: input.sentences.length })
      : normalizeOutput(raw, { wordIdx: input.words.map((w) => w.i), sentenceCount: input.sentences.length });
    await jobs.setJSON(jobId, { status: 'done', created, result });
  } catch (e) {
    await jobs.setJSON(jobId, { status: 'error', created, error: String(e?.message ?? e).slice(0, 120) });
  }
}
