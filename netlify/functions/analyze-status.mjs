// 結果を受け取る窓口。画面が、数秒おきに「できた？」と聞きに来る。
import { getStore } from '@netlify/blobs';
import { checkPasscode } from '../lib/aiCore.mjs';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export default async (req) => {
  if (!process.env.APP_PASSCODE) return json(503, { error: 'not_configured' });
  if (!checkPasscode(req.headers.get('x-app-passcode'), process.env.APP_PASSCODE)) return json(401, { error: 'passcode' });
  const jobId = new URL(req.url).searchParams.get('job') ?? '';
  if (!/^[a-f0-9]{32}$/.test(jobId)) return json(400, { error: 'bad_request' });
  try {
    const jobs = getStore('ai-jobs');
    const job = await jobs.get(jobId, { type: 'json' });
    if (!job) return json(404, { error: 'not_found' });
    if (job.status === 'pending') {
      if (Date.now() - job.created > 10 * 60 * 1000) { await jobs.delete(jobId); return json(200, { status: 'error', error: 'timeout' }); }
      return json(200, { status: 'pending', progress: typeof job.progress === 'number' ? job.progress : null });
    }
    await jobs.delete(jobId); // 受け取ったら片づける
    return json(200, job.status === 'done' ? { status: 'done', result: job.result, meta: job.meta ?? null } : { status: 'error', error: job.error ?? 'failed' });
  } catch {
    return json(503, { error: 'store_unavailable' });
  }
};
