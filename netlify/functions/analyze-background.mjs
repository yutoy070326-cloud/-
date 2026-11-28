// AIを呼ぶ本体（バックグラウンド関数：最大15分かけられる）。結果は Blobs に置いて、画面は analyze-status で受け取る。
import { getStore } from '@netlify/blobs';
import { runJob } from '../lib/runJob.mjs';

export default async (req) => {
  let body;
  try { body = await req.json(); } catch { return; }
  const { jobId, nonce, input } = body ?? {};
  if (typeof jobId !== 'string' || typeof nonce !== 'string' || !input) return;
  const jobs = getStore('ai-jobs');
  const job = await jobs.get(jobId, { type: 'json' });
  // start 関数が作った札と、合言葉が合うときだけ動く（外から直接呼んでも、AIは使えない）
  if (!job || job.status !== 'pending' || job.nonce !== nonce) return;
  await runJob({ jobs, jobId, created: job.created, input, env: process.env });
};
