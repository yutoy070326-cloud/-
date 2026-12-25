// 解析をはじめる窓口（すぐ返事をする）。あいことば・回数制限をチェックして、順番待ち札（jobId）を渡す。
// 実際のAI呼び出しは、時間がかかるので analyze-background.mjs（バックグラウンド関数）に任せる。
import { getStore } from '@netlify/blobs';
import { runJob } from '../lib/runJob.mjs';
import { validateInput, checkPasscode, checkAndCount, newId, pickProvider } from '../lib/aiCore.mjs';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export default async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'method' });
  const env = process.env;
  // AIの鍵（GEMINI_API_KEY か ANTHROPIC_API_KEY）とあいことばが設定されていなければ、動かさない（安全側）
  if (!pickProvider(env) || !env.APP_PASSCODE) return json(503, { error: 'not_configured' });
  if (!checkPasscode(req.headers.get('x-app-passcode'), env.APP_PASSCODE)) return json(401, { error: 'passcode' });
  let body;
  try { body = await req.json(); } catch { return json(400, { error: 'bad_request' }); }
  const v = validateInput(body);
  if (!v.ok) return json(400, { error: 'bad_request', detail: v.error });

  try {
    const q = await checkAndCount(getStore('ai-usage'), v.value.deviceId, {
      perDevice: Number(env.AI_DAILY_LIMIT_PER_DEVICE) || 100,
      global: Number(env.AI_DAILY_LIMIT_GLOBAL) || 500,
    }, Date.now(), v.value.cont || v.value.mode === 'table' ? 0.25 : 1); // 活用表は小さなお願いなので、回数は4分の1
    if (!q.ok) return json(429, { error: 'limit', scope: q.scope, limit: q.limit });
    const jobId = newId();
    const nonce = newId(); // バックグラウンド関数だけが知っている合言葉（外から直接呼ばれないように）
    await getStore('ai-jobs').setJSON(jobId, { status: 'pending', nonce, created: Date.now() });
    const jobs = getStore('ai-jobs');
    const created = Date.now();
    let started = false;
    try {
      const res = await fetch(new URL('/.netlify/functions/analyze-background', req.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jobId, nonce, input: v.value }),
      });
      started = res.status === 202 || res.ok;
    } catch { started = false; }
    // 作業用の関数を呼べなかったとき（ログインを求められるなど）は、この関数の中で、そのままAIを呼ぶ
    if (!started) await runJob({ jobs, jobId, created, input: v.value, env });
    return json(200, { jobId, remaining: q.remaining });
  } catch (e) {
    return json(503, { error: 'store_unavailable', why: String(e?.message ?? e).slice(0, 80) }); // 回数を数えられないときは、動かさない（安全側）
  }
};
