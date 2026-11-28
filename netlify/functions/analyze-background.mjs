// AIを呼ぶ本体（バックグラウンド関数：最大15分かけられる）。結果は Blobs に置いて、画面は analyze-status で受け取る。
import { getStore } from '@netlify/blobs';
import { buildPrompt, callAI, pickProvider, parseJson, normalizeOutput } from '../lib/aiCore.mjs';

export default async (req) => {
  let body;
  try { body = await req.json(); } catch { return; }
  const { jobId, nonce, input } = body ?? {};
  if (typeof jobId !== 'string' || typeof nonce !== 'string' || !input) return;
  const jobs = getStore('ai-jobs');
  const job = await jobs.get(jobId, { type: 'json' });
  // start 関数が作った札と、合言葉が合うときだけ動く（外から直接呼んでも、AIは使えない）
  if (!job || job.status !== 'pending' || job.nonce !== nonce) return;
  try {
    const { system, user } = buildPrompt(input);
    const provider = pickProvider(process.env);
    if (!provider) throw new Error('not_configured');
    const text = await callAI(provider, { system, user });
    const result = normalizeOutput(parseJson(text), { wordIdx: input.words.map((w) => w.i), sentenceCount: input.sentences.length });
    await jobs.setJSON(jobId, { status: 'done', created: job.created, result });
  } catch (e) {
    await jobs.setJSON(jobId, { status: 'error', created: job.created, error: String(e?.message ?? e).slice(0, 120) });
  }
};
