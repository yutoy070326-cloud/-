// サーバー側の中心部分の確認（node netlify/lib/aiCore.check.mjs）。回数制限・あいことば・入出力のチェックを試す。
import * as C from './aiCore.mjs';
let fails=0; const ok=(c,m)=>{ console.log((c?'PASS':'FAIL'),m); if(!c) fails++; };
// validate
const good={lang:'en',deviceId:'abcdef123456',words:[{i:0,t:'I'},{i:2,t:'took'},{i:4,t:'him'},{i:6,t:'to'}],sentences:['I took him to school.']};
ok(C.validateInput(good).ok,'valid input accepted');
ok(!C.validateInput({...good,lang:'xx'}).ok,'bad lang rejected');
ok(!C.validateInput({...good,deviceId:'x'}).ok,'bad deviceId rejected');
ok(!C.validateInput({...good,words:[]}).ok,'empty words rejected');
ok(!C.validateInput({...good,sentences:['a'.repeat(9000)]}).ok,'too long rejected');
ok(!C.validateInput({...good,words:[{i:1,t:'a'},{i:1,t:'b'}]}).ok,'duplicate index rejected');
// passcode
ok(C.checkPasscode('secret','secret'),'passcode match');
ok(!C.checkPasscode('wrong','secret'),'passcode mismatch');
ok(!C.checkPasscode('', 'secret') && !C.checkPasscode('x',''),'empty passcode rejected');
// quota with fake store
const mem=new Map(); const store={async get(k){return mem.get(k)??null},async setJSON(k,v){mem.set(k,v)}};
const lim={perDevice:2,global:3};
const r1=await C.checkAndCount(store,'dev1aaaa',lim), r2=await C.checkAndCount(store,'dev1aaaa',lim), r3=await C.checkAndCount(store,'dev1aaaa',lim);
ok(r1.ok&&r2.ok&&!r3.ok&&r3.scope==='device','per-device limit (2/day) enforced: '+JSON.stringify(r3));
const r4=await C.checkAndCount(store,'dev2bbbb',lim), r5=await C.checkAndCount(store,'dev3cccc',lim);
ok(r4.ok&&!r5.ok&&r5.scope==='global','global limit (3/day) enforced: '+JSON.stringify(r5));
ok((await C.checkAndCount(store,'dev1aaaa',lim,Date.now()+864e5*2)).ok,'limit resets next day');
// prompt
const p=C.buildPrompt({...good}); ok(p.system.includes('take 人 to')&&p.user.includes('2:took'),'prompt mentions idiom slot + numbered words');
ok(C.buildPrompt({...good,lang:'ko'}).system.includes('particle'),'korean prompt asks for particle split');
// normalize
const raw={tr:['私は彼を学校へ連れて行った。'],e:[[[0],'I','代名詞','私','',0,''],[[2,4,6],'take 人 to','熟語','〜を…へ連れて行く','過去形',1,'take 人 to'],[[999],'x','名詞','x','',0,''],[[4],'him','BAD','彼','',0,'']],p:{'2':[['a','名詞','b']]}};
const n=C.normalizeOutput(raw,{wordIdx:[0,2,4,6],sentenceCount:2});
ok(n.tr.length===2&&n.tr[1]==='','translations padded to sentence count');
ok(n.e.length===3&&n.e[1][0].join()==='2,4,6'&&n.e[2][2]==='その他','invalid index dropped, bad pos -> その他');
ok(Object.keys(n.p).length===0,'single-part particle split dropped');
// parse
ok(C.parseJson('Here: {"a":1} thanks').a===1,'JSON extracted from chatter');
let threw=false; try{C.parseJson('nothing')}catch{threw=true}; ok(threw,'no JSON -> error');
// callModel with fake fetch (key only in header)
let seen;
const fake=async(url,opts)=>{seen={url,opts};return {ok:true,json:async()=>({content:[{type:'text',text:'{"tr":[],"e":[],"p":{}}'}]})}};
const t=await C.callModel({apiKey:'sk-test',model:'m',system:'s',user:'u',fetchImpl:fake});
ok(!('temperature' in JSON.parse(seen.opts.body)),'claude: no temperature sent (rejected by new models)');
ok(seen.url==='https://api.anthropic.com/v1/messages'&&seen.opts.headers['x-api-key']==='sk-test'&&!seen.opts.body.includes('sk-test'),'key sent only in header, not in body');
const bad=async()=>({ok:false,status:500,text:async()=>'server error sk-test'});
let msg=''; try{await C.callModel({apiKey:'sk-test',model:'m',system:'s',user:'u',fetchImpl:bad})}catch(e){msg=e.message}
ok(msg.startsWith('model_http_500')&&!msg.includes('sk-test'),'model http error reported, key scrubbed: '+msg);
// ---- Gemini ----
let g;
const gfake=async(url,opts)=>{g={url,opts};return {ok:true,json:async()=>({candidates:[{content:{parts:[{text:'{"tr":[],"e":[],"p":{}}'}]}}]})}};
await C.callGemini({apiKey:'g-key',model:'gemini-2.5-flash',system:'s',user:'u',fetchImpl:gfake});
const gbody=JSON.parse(g.opts.body);
ok(g.url.includes('/models/gemini-2.5-flash:generateContent')&&!g.url.includes('g-key')&&g.opts.headers['x-goog-api-key']==='g-key'&&!g.opts.body.includes('g-key'),'Gemini key only in header (not URL, not body)');
ok(gbody.generationConfig.responseMimeType==='application/json'&&gbody.generationConfig.thinkingConfig.thinkingBudget===0&&gbody.systemInstruction.parts[0].text==='s','Gemini request: JSON mode, thinking off, system prompt separate');
const g429=async()=>({ok:false,status:429,text:async()=>'quota g-key'});
let gm=''; try{await C.callGemini({apiKey:'g-key',model:'m',system:'s',user:'u',fetchImpl:g429})}catch(e){gm=e.message}
ok(gm==='provider_limit','Gemini 429 -> provider_limit (shown to user as "limit")');
const g500=async()=>({ok:false,status:500,text:async()=>'boom g-key'});
gm=''; try{await C.callGemini({apiKey:'g-key',model:'m',system:'s',user:'u',fetchImpl:g500})}catch(e){gm=e.message}
ok(gm.startsWith('model_http_500')&&!gm.includes('g-key'),'Gemini error scrubbed: '+gm);
// provider choice
ok(C.pickProvider({GEMINI_API_KEY:'a'}).name==='gemini'&&C.pickProvider({ANTHROPIC_API_KEY:'b'}).name==='anthropic','provider chosen by which key exists');
ok(C.pickProvider({GEMINI_API_KEY:'a',ANTHROPIC_API_KEY:'b',AI_PROVIDER:'anthropic'}).name==='anthropic','AI_PROVIDER overrides');
ok(C.pickProvider({AI_PROVIDER:'gemini'})===null&&C.pickProvider({})===null,'no key -> null (not configured)');
ok(C.pickProvider({GEMINI_API_KEY:'a'}).model==='gemini-2.5-flash'&&C.pickProvider({GEMINI_API_KEY:'a',AI_MODEL:'x'}).model==='x','default model and AI_MODEL override');
// Gemini: 古いモデル名が404のとき、一覧から選んでやりなおす
{
  const calls=[];
  const f=async(url)=>{ calls.push(String(url));
    if(String(url).includes('/v1beta/models?')) return new Response(JSON.stringify({models:[{name:'models/gemini-2.5-flash',supportedGenerationMethods:['generateContent']},{name:'models/gemini-9-flash-lite',supportedGenerationMethods:['generateContent']},{name:'models/gemini-9-flash-preview',supportedGenerationMethods:['generateContent']},{name:'models/gemini-4-flash',supportedGenerationMethods:['generateContent']},{name:'models/gemini-4-flash-image',supportedGenerationMethods:['generateContent']}]}),{status:200});
    if(String(url).includes('gemini-2.5-flash:')) return new Response('{"error":{"code":404,"message":"no longer available"}}',{status:404});
    return new Response(JSON.stringify({candidates:[{content:{parts:[{text:'{"tr":[]}'}]}}]}),{status:200}); };
  const out=await C.callGemini({apiKey:'g-key',model:'gemini-2.5-flash',system:'s',user:'u',fetchImpl:f});
  ok(out==='{"tr":[]}' && calls.some(u=>u.includes('gemini-4-flash:generateContent')),'404 -> discover newest stable flash and retry: '+calls.map(u=>u.split('/').pop().slice(0,40)).join(' | '));
  ok(C.pickGeminiModel([{name:'models/gemini-3-flash-preview',supportedGenerationMethods:['generateContent']}])==='gemini-3-flash-preview','falls back to preview when no stable');
  ok(C.pickGeminiModel([])===null,'no candidates -> null');
}
// Gemini: 混んでいる(503)ときは、待ってやりなおし、それでもだめなら別のモデルを試す
{
  const calls=[]; let n503=0;
  const models={models:[{name:'models/gemini-4-flash',supportedGenerationMethods:['generateContent']},{name:'models/gemini-4-flash-lite',supportedGenerationMethods:['generateContent']}]};
  const f=async(url)=>{ const u=String(url); calls.push(u.split('/').pop().slice(0,32));
    if(u.includes('/v1beta/models?')) return new Response(JSON.stringify(models),{status:200});
    if(u.includes('gemini-4-flash:')) return new Response('{"error":{"code":503,"message":"high demand"}}',{status:503});
    if(u.includes('gemini-2.5-flash:')){ n503++; return n503<2? new Response('{"error":{"code":503}}',{status:503}) : new Response(JSON.stringify({candidates:[{content:{parts:[{text:'{"ok":1}'}]}}]}),{status:200}); }
    return new Response(JSON.stringify({candidates:[{content:{parts:[{text:'{"ok":2}'}]}}]}),{status:200}); };
  const sleeps=[]; const sleep=async(ms)=>{sleeps.push(ms)};
  const o1=await C.callGemini({apiKey:'g-key',model:'gemini-2.5-flash',system:'s',user:'u',fetchImpl:f,sleep});
  ok(o1==='{"ok":1}'&&sleeps.length===1,'503 once -> waits and retries same model: sleeps='+sleeps);
  n503=-99; calls.length=0; sleeps.length=0; C.resetGeminiCache();
  // 2.5が何度も503 → 一覧から別モデル(4-flash=503, 4-flash-lite=OK)
  const f2=async(url)=>{ const u=String(url); calls.push(u.split('/').pop().slice(0,34));
    if(u.includes('/v1beta/models?')) return new Response(JSON.stringify(models),{status:200});
    if(u.includes('gemini-4-flash-lite:')) return new Response(JSON.stringify({candidates:[{content:{parts:[{text:'{"ok":3}'}]}}]}),{status:200});
    return new Response('{"error":{"code":503}}',{status:503}); };
  const o2=await C.callGemini({apiKey:'g-key',model:'gemini-2.5-flash',system:'s',user:'u',fetchImpl:f2,sleep});
  ok(o2==='{"ok":3}','persistent 503 -> falls back to other models, lite last: '+calls.join(' | '));
  let msg=''; try{ await C.callGemini({apiKey:'g-key',model:'m',system:'s',user:'u',fetchImpl:async(u)=>new Response('{"error":{"code":400}}',{status:400}),sleep}) }catch(e){msg=e.message}
  ok(msg.startsWith('model_http_400'),'400 is not retried: '+msg.slice(0,20));
}
// Gemini: 世代ごとの「考える時間」の設定。合わなければ(400)なしでやりなおす
{
  const bodies=[];
  const f=async(url,init)=>{ const b=JSON.parse(init.body); bodies.push(b.generationConfig.thinkingConfig??null);
    if(b.generationConfig.thinkingConfig && String(url).includes('gemini-4-flash')) return new Response('{"error":{"code":400,"message":"bad thinking"}}',{status:400});
    return new Response(JSON.stringify({candidates:[{content:{parts:[{text:'{}'}]}}]}),{status:200}); };
  await C.callGemini({apiKey:'g-key',model:'gemini-4-flash',system:'s',user:'u',fetchImpl:f});
  ok(JSON.stringify(bodies)==='[{"thinkingLevel":"minimal"},{"thinkingLevel":"low"},null]','gen>=3: thinkingLevel minimal -> low -> none on 400: '+JSON.stringify(bodies));
  bodies.length=0; await C.callGemini({apiKey:'g-key',model:'gemini-2.5-flash-x',system:'s',user:'u',fetchImpl:async(u,i)=>{bodies.push(JSON.parse(i.body).generationConfig.thinkingConfig);return new Response(JSON.stringify({candidates:[{content:{parts:[{text:'{}'}]}}]}),{status:200})}});
  ok(bodies[0].thinkingBudget===0,'2.5-flash: thinkingBudget 0');
}
// 進みぐあいの見積もり + ストリーミング
{
  const wordIdx=[0,2,4,6,8,10,12,14,16,18];
  const e=(i)=>`[[${i}],"w${i}","名詞","m","",0,""]`;
  const p0=C.estimateProgress('{"tr":["',{wordIdx,sentenceCount:1});
  const p1=C.estimateProgress('{"tr":["訳"],"e":[',{wordIdx,sentenceCount:1});
  const p2=C.estimateProgress('{"tr":["訳"],"e":['+[0,2,4,6,8].map(e).join(',')+',',{wordIdx,sentenceCount:1});
  const p3=C.estimateProgress('{"tr":["訳"],"e":['+wordIdx.map(e).join(',')+'],"p":{}}',{wordIdx,sentenceCount:1});
  ok(p0>=0&&p0<=0.1&&p1<p2&&p2<p3&&p3<=0.97&&p0<p1,'progress increases with output: '+[p0,p1,p2,p3].map(x=>x.toFixed(2)).join(' < '));
  ok(C.estimateProgress('',{wordIdx,sentenceCount:1})===0,'empty output -> 0');
  // SSE stream
  const sse=(parts)=>new Response(new ReadableStream({start(c){const enc=new TextEncoder();for(const t of parts)c.enqueue(enc.encode('data: '+JSON.stringify({candidates:[{content:{parts:[{text:t}]}}]})+'\r\n\r\n'));c.close();}}),{status:200});
  const urls=[]; const seen=[];
  const out=await C.callGemini({apiKey:'g-key',model:'gemini-2.5-flash',system:'s',user:'u',fetchImpl:async(u)=>{urls.push(String(u));return sse(['{"tr":["a"],','"e":[],"p":{}}'])},onText:(t)=>seen.push(t.length)});
  ok(out==='{"tr":["a"],"e":[],"p":{}}'&&urls[0].includes('streamGenerateContent?alt=sse')&&seen.length===2&&seen[0]<seen[1],'streaming: text accumulates and onText called per chunk: '+seen);
}
// 速さの工夫：短い形式・品詞の番号・小さな数え方
{
  const pr=C.buildPrompt({lang:'en',words:[{i:0,t:'the'},{i:2,t:'cat'}],sentences:['The cat.'],mode:'analyze'});
  ok(pr.system.includes('0=動詞')&&pr.system.includes('12=熟語')&&pr.system.includes('Return an entry for EVERY one of the 2 listed words')&&pr.system.includes('不定詞のto')&&pr.system.includes('GRAMMAR UNITS')&&pr.system.includes('"was written" -> lemma "be written"')&&pr.system.includes('"for": 〜のために')&&pr.system.includes('from, into, about')&&!pr.system.includes('may skip'),'prompt: compact entries, integer pos, skip trivial words (non-ko)');
  ok(C.buildPrompt({lang:'ko',words:[{i:0,t:'a'}],sentences:['a'],mode:'analyze'}).system.includes('Return an entry for EVERY one of the 1 listed words'),'korean prompt does not skip words');
  const n=C.normalizeOutput({tr:['x'],e:[[[2],'cat',1,'猫'],[[0],'the',99,'その']]},{wordIdx:[0,2],sentenceCount:1});
  ok(n.e.length===2&&n.e[0][2]==='名詞'&&n.e[0][3]==='猫'&&n.e[0][4]===''&&n.e[1][2]==='その他','normalize: integer pos -> label, short entries ok, bad pos -> その他');
  const mem2=new Map(); const st={async get(k){return mem2.get(k)??null},async setJSON(k,v){mem2.set(k,v)}};
  const lim2={perDevice:2,global:10};
  const a1=await C.checkAndCount(st,'devWeight1',lim2,Date.now(),1);
  const a2=await C.checkAndCount(st,'devWeight1',lim2,Date.now(),0.25);
  const a3=await C.checkAndCount(st,'devWeight1',lim2,Date.now(),0.25);
  const a4=await C.checkAndCount(st,'devWeight1',lim2,Date.now(),1);
  const a5=await C.checkAndCount(st,'devWeight1',lim2,Date.now(),1);
  ok(a1.ok&&a2.ok&&a3.ok&&a4.ok&&!a5.ok,'weighted count: continuation chunks cost 0.25 each: '+[a1,a2,a3,a4,a5].map(x=>x.ok).join(','));
  ok(C.validateInput({lang:'en',deviceId:'abcdef123456',words:[{i:0,t:'a'}],sentences:['a'],cont:true}).value.cont===true,'cont flag passes validation');
}

// ---- DeepL（文の翻訳）＋ AI（単語・熟語）----
{
  const D = await import('./deepl.mjs');
  const { runJob } = await import('./runJob.mjs');
  ok(C.pickProvider({ AI_PROVIDER: 'claude', ANTHROPIC_API_KEY: 'k' })?.name === 'anthropic', 'AI_PROVIDER=claude is accepted as anthropic');
  ok(D.deeplHost('abc:fx') === 'https://api-free.deepl.com' && D.deeplHost('abc') === 'https://api.deepl.com', 'free key (:fx) uses the free endpoint');
  ok(D.deeplSupports('en') && D.deeplSupports('ko') && !D.deeplSupports('ja') && !D.deeplSupports('th'), 'supported languages');
  // 85文 → 3回に分けて送る。鍵はヘッダーだけ
  const reqs = [];
  const okFetch = async (url, o) => { const b = JSON.parse(o.body); reqs.push({ url, o, b }); return { ok: true, status: 200, json: async () => ({ translations: b.text.map((x) => ({ text: '訳:' + x })) }) }; };
  const sents = Array.from({ length: 85 }, (_, i) => 's' + i);
  const tr = await D.translateWithDeepL({ apiKey: 'dk:fx', lang: 'en', sentences: sents, fetchImpl: okFetch });
  ok(tr.length === 85 && tr[84] === '訳:s84' && reqs.length === 3, 'deepl: 85 sentences in 3 batches, order kept');
  ok(reqs[0].b.source_lang === 'EN' && reqs[0].b.target_lang === 'JA' && reqs[0].o.headers.authorization === 'DeepL-Auth-Key dk:fx' && !reqs[0].o.body.includes('dk:fx'), 'deepl: languages + key only in header');
  let code = ''; try { await D.translateWithDeepL({ apiKey: 'dk:fx', lang: 'en', sentences: ['a'], fetchImpl: async () => ({ ok: false, status: 456 }) }); } catch (e) { code = e.message; }
  ok(code === 'deepl_http_456', 'deepl: quota exceeded -> deepl_http_456');
  code = ''; try { await D.translateWithDeepL({ apiKey: 'dk:fx', lang: 'en', sentences: ['a', 'b'], fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ translations: [{ text: 'x' }] }) }) }); } catch (e) { code = e.message; }
  ok(code === 'deepl_count', 'deepl: wrong count -> error (falls back to AI)');

  // runJob の通し（globalThis.fetch を差しかえ）
  const realFetch = globalThis.fetch;
  const run = async (env, { deeplStatus = 200, lang = 'en' } = {}) => {
    const seenAI = []; let deeplCalls = 0;
    globalThis.fetch = async (url, o) => {
      if (String(url).includes('deepl.com')) {
        deeplCalls++;
        if (deeplStatus !== 200) return { ok: false, status: deeplStatus };
        const b = JSON.parse(o.body);
        return { ok: true, status: 200, json: async () => ({ translations: b.text.map((x) => ({ text: '【DeepL】' + x })) }) };
      }
      const b = JSON.parse(o.body); seenAI.push(b);
      return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: '{"tr":["AI訳1","AI訳2"],"e":[[[2],"take","動詞","連れて行く"]],"p":{}}' }] }) };
    };
    const store = new Map(); const jobs = { async setJSON(k, v) { store.set(k, v); } };
    const input = { lang, mode: 'analyze', words: [{ i: 0, t: 'I' }, { i: 2, t: 'took' }], sentences: ['I took it.', 'Fine.'] };
    try { await runJob({ jobs, jobId: 'j', created: 1, input, env }); } finally { globalThis.fetch = realFetch; }
    return { done: store.get('j'), seenAI, deeplCalls };
  };
  const base = { ANTHROPIC_API_KEY: 'ak', AI_PROVIDER: 'claude' };
  let r = await run({ ...base, DEEPL_API_KEY: 'dk:fx' });
  ok(r.done.status === 'done' && r.done.result.tr[0] === '【DeepL】I took it.' && r.done.result.e.length === 1, 'runJob: translations come from DeepL, words from AI');
  ok(!r.seenAI[0].system.includes('"tr":[...]') && r.seenAI[0].system.includes('Do NOT translate'), 'runJob: AI is told not to translate (shorter answer)');
  ok(r.done.meta.model.includes('+DeepL'), 'runJob: model label shows +DeepL');
  r = await run({ ...base, DEEPL_API_KEY: 'dk:fx' }, { deeplStatus: 456 });
  ok(r.done.result.tr[0] === 'AI訳1' && r.seenAI[0].system.includes('"tr":[...]') && r.done.meta.model.includes('deepl_http_456'), 'runJob: DeepL quota out -> AI translates as before');
  r = await run(base);
  ok(r.deeplCalls === 0 && r.done.result.tr[0] === 'AI訳1', 'runJob: no DeepL key -> unchanged behavior');
  r = await run({ ...base, DEEPL_API_KEY: 'dk:fx' }, { lang: 'ja' });
  ok(r.deeplCalls === 0, 'runJob: unsupported language skips DeepL');
}

// ---- AIが一部の単語にしか答えなかったとき、足りない単語だけ頼みなおす ----
{
  const { runJob } = await import('./runJob.mjs');
  ok(C.missingWords([{i:0,t:'The'},{i:2,t:'cat'},{i:4,t:'sat'}],[[[2],'cat','名詞','猫']]).map((w)=>w.i).join()==='0,4','missingWords: small words (The) are required too');
  ok(C.buildPrompt({lang:'en',words:[{i:0,t:'I'}],sentences:['I.'],mode:'analyze'}).system.includes('MUST be written in Japanese'),'prompt: meaning must be Japanese');
  const realFetch = globalThis.fetch;
  const run = async (second) => {
    const calls = [];
    globalThis.fetch = async (url, o) => {
      const b = JSON.parse(o.body); calls.push(b);
      if (calls.length === 1) return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: '{"tr":["訳"],"e":[[[2],"take","動詞","連れて行く"]],"p":{}}' }] }) };
      return second();
    };
    const store = new Map(); const jobs = { async setJSON(k, v) { store.set(k, v); } };
    const input = { lang: 'en', mode: 'analyze', words: [{ i: 0, t: 'I' }, { i: 2, t: 'took' }, { i: 4, t: 'him' }, { i: 6, t: 'to' }], sentences: ['I took him to school.'] };
    try { await runJob({ jobs, jobId: 'j', created: 1, input, env: { ANTHROPIC_API_KEY: 'k', AI_PROVIDER: 'claude' } }); } finally { globalThis.fetch = realFetch; }
    return { done: store.get('j'), calls };
  };
  let r = await run(async () => ({ ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: '{"e":[[[0],"I","代名詞","私"],[[4],"he","代名詞","彼","目的格"],[[6],"to","前置詞","〜へ"]],"p":{}}' }] }) }));
  ok(r.calls.length === 2 && r.calls[1].system.includes('EVERY') && r.calls[1].messages[0].content.includes('0:I 4:him 6:to') && !r.calls[1].messages[0].content.includes('2:took'), 'repair: second call asks only for the missing words (I, him, to), including small words');
  ok(r.done.status === 'done' && r.done.result.e.length === 4 && r.done.result.e.every((e) => e[0].length === 1) && r.done.result.e.some((e) => e[0][0] === 6), 'repair: missing words are merged in');
  ok(r.done.meta.cover.n === 4 && r.done.meta.cover.of === 4 && r.done.meta.repaired === 3 && r.done.meta.missing === 3, 'repair: coverage 4/4 reported in meta');
  r = await run(async () => ({ ok: false, status: 500, text: async () => 'x' }));
  ok(r.done.status === 'done' && r.done.result.e.length === 1 && r.done.meta.repair === 'fail' && r.done.meta.cover.n === 1, 'repair failure keeps the first answer (still done)');
}

// ---- 意味が空・日本語でない答えは捨てて、足りない単語として頼みなおす ----
{
  const { runJob } = await import('./runJob.mjs');
  const n = C.normalizeOutput({ e: [[[0], 'to', 5, ''], [[2], 'of', 5, 'in, of, from'], [[4], 'go', 0, '行く'], [[6], 'by', 5, '〜によって']] }, { wordIdx: [0, 2, 4, 6], sentenceCount: 1 });
  ok(n.e.length === 2 && n.dropped === 2 && n.e[0][3] === '行く', 'normalize: empty / non-Japanese meanings are dropped and counted');
  ok(C.buildPrompt({ lang: 'en', words: [{ i: 0, t: 'to' }], sentences: ['to.'], mode: 'analyze' }).system.includes('ENTRY EXAMPLES'), 'prompt: concrete entry examples with the meaning in the 4th position');
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    const text = calls === 1
      ? '{"tr":["訳"],"e":[[[0],"I",4,"私は"],[[2],"took",0,"連れて行った","過去形"],[[4],"him",4,""],[[6],"to",5,"to"]],"p":{}}'
      : '{"e":[[[4],"he",4,"彼を","目的格"],[[6],"to",5,"〜へ（前置詞のto）"]],"p":{}}';
    return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text }] }) };
  };
  const store = new Map(); const jobs = { async setJSON(k, v) { store.set(k, v); } };
  const input = { lang: 'en', mode: 'analyze', words: [{ i: 0, t: 'I' }, { i: 2, t: 'took' }, { i: 4, t: 'him' }, { i: 6, t: 'to' }], sentences: ['I took him to school.'] };
  try { await runJob({ jobs, jobId: 'j', created: 1, input, env: { ANTHROPIC_API_KEY: 'k', AI_PROVIDER: 'claude' } }); } finally { globalThis.fetch = realFetch; }
  const d = store.get('j');
  ok(d.status === 'done' && calls === 2 && d.result.e.length === 4 && d.result.e.every((e) => /[\u3040-\u30ff\u3400-\u9fff]/.test(e[3])), 'runJob: invalid answers are re-asked and replaced with Japanese meanings');
  ok(d.meta.dropped === 2 && d.meta.cover.n === 4 && d.meta.cover.of === 4 && !('dropped' in d.result), 'runJob: dropped count in meta, not in result');
}

// ---- Haiku 5.x は「考える処理」をオフにして送る（出力トークンを減らす）／受け付けないときは付けずに再送 ----
{
  const bodies = [];
  const mk = (status, text) => async (url, init) => { bodies.push(JSON.parse(init.body)); return { ok: status === 200, status, clone() { return this; }, text: async () => text, json: async () => ({ content: [{ type: 'text', text: '{"ok":1}' }], usage: { input_tokens: 10, output_tokens: 5 } }) }; };
  const meta = {};
  await C.callModel({ apiKey: 'k', model: 'claude-haiku-5-5', system: 's', user: 'u', fetchImpl: mk(200, ''), meta });
  ok(bodies[0].thinking?.type === 'disabled' && !('temperature' in bodies[0]), 'claude haiku 5: thinking disabled, no temperature');
  ok(meta.tin === 10 && meta.tout === 5, 'claude: token usage recorded in meta');
  bodies.length = 0;
  await C.callModel({ apiKey: 'k', model: 'claude-sonnet-5-6', system: 's', user: 'u', fetchImpl: mk(200, '') });
  ok(!('thinking' in bodies[0]), 'claude other models: thinking untouched');
  bodies.length = 0;
  let n = 0;
  const flaky = async (url, init) => { bodies.push(JSON.parse(init.body)); n++; const bad = n === 1; return { ok: !bad, status: bad ? 400 : 200, clone() { return this; }, text: async () => (bad ? 'thinking: disabled not supported' : ''), json: async () => ({ content: [{ type: 'text', text: '{}' }] }) }; };
  await C.callModel({ apiKey: 'k', model: 'claude-haiku-5-5', system: 's', user: 'u', fetchImpl: flaky });
  ok(bodies.length === 2 && !('thinking' in bodies[1]), 'claude: retries without thinking param when it is rejected');
}

// ---- ロシア語：原形（名詞は単数主格・形容詞は男性単数主格）と、決まった言葉の語形ラベル ----
{
  const ru = C.buildPrompt({ lang: 'ru', words: [{ i: 0, t: 'Антона' }], sentences: ['Я видела Антона.'], mode: 'analyze' }).system;
  const en = C.buildPrompt({ lang: 'en', words: [{ i: 0, t: 'the' }], sentences: ['the.'], mode: 'analyze' }).system;
  ok(ru.includes('RUSSIAN FORM LABELS') && ru.includes('活動体') && ru.includes('造格') && ru.includes('不完了体') && ru.includes('（対：'), 'prompt(ru): gender / animacy / case / aspect labels and the aspect partner');
  ok(!en.includes('RUSSIAN FORM LABELS'), 'prompt(en): no Russian block (keeps other languages short and fast)');
  ok(ru.includes('nominative singular') && ru.includes('masculine nominative singular'), 'prompt: lemma rule covers nouns and adjectives');
}

// ---- 返事のJSONが1か所崩れても、読める項目だけ使う ----
{
  const good = C.parseJson('{"e":[[[0],"a",0,"あ"]],"p":{}}');
  ok(good.e.length === 1 && !good._salvaged, 'parseJson: valid JSON is parsed as before');
  const bad1 = C.parseJson('{"e":[[[0],"a",0,"ok"],[[1],"b",0,"bad "x" meaning"],[[2],"c",0,"fine"]],"p":{}}');
  ok(bad1.e.length === 2 && bad1._salvaged.skipped === 1 && bad1.e[1][1] === 'c', 'parseJson: a broken entry is skipped, the others are kept');
  const bad2 = C.parseJson('{"e":[[[0],"a",0,"ok"],[[1],"b",0,"ok2"]] "p":{}}');
  ok(bad2.e.length === 2, 'parseJson: a missing comma after the e array still yields the entries');
  const bad3 = C.parseJson('{"tr":["訳1","訳2"],"e":[[[0],"a",0,"ok"],[[1],"b",0,"x]"],[[2],"c",0,"y"]]}');
  ok(bad3.e.length === 3 && bad3.tr.length === 2, 'parseJson: brackets inside strings do not confuse the scan');
  let msg = ''; try { C.parseJson('{"x": nope }'); } catch (e) { msg = e.message; }
  ok(/^bad_json( @\d+)?: /.test(msg), 'parseJson: nothing to salvage -> error with a short snippet around the position');
}

// ---- 動詞の活用表（押した形の時制の表を1つだけ）----
{
  const v = C.validateInput({ lang: 'ru', mode: 'table', lemma: 'покупать', surface: 'покупала', form: '不完了体・過去形・女性', deviceId: 'dev12345678' });
  ok(v.ok && v.value.mode === 'table' && v.value.lemma === 'покупать' && v.value.sentences.length === 0 && v.value.words.length === 0, 'validate: table request needs only lemma / surface / form (no text is sent)');
  ok(!C.validateInput({ lang: 'ru', mode: 'table', surface: 'x', deviceId: 'dev12345678' }).ok, 'validate: table request without lemma is refused');
  const pr = C.buildTablePrompt({ lang: 'ru', lemma: 'покупать', surface: 'покупала', form: '不完了体・過去形・女性' });
  ok(pr.system.includes('男性 / 女性 / 中性 / 複数') && pr.system.includes('ONE tense') && pr.user.includes('покупала') && pr.user.includes('不完了体・過去形・女性'), 'table prompt(ru): past tense rows by gender, one tense, word and form label');
  ok(C.buildTablePrompt({ lang: 'es', lemma: 'ir', surface: 'fue', form: '' }).system.includes('yo / tú'), 'table prompt(es): six persons');
  const t = C.normalizeTable({ t: '直説法点過去', r: [['yo', 'fui'], ['tú', 'fuiste'], ['', 'x'], 'bad', ['él', '']], n: '不規則動詞' });
  ok(t.t === '直説法点過去' && t.r.length === 2 && t.r[0][1] === 'fui' && t.n === '不規則動詞', 'normalizeTable: keeps valid rows only');
  let th = false; try { C.normalizeTable({ t: 'x', r: [['a', 'b']] }); } catch { th = true; }
  ok(th, 'normalizeTable: fewer than 2 rows -> error');
  const { runJob } = await import('./runJob.mjs');
  const realFetch = globalThis.fetch; let calls = 0;
  globalThis.fetch = async () => { calls++; return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: '{"t":"過去形","r":[["男性","покупал"],["女性","покупала"],["中性","покупало"],["複数","покупали"]],"n":"対：купить"}' }], usage: { input_tokens: 5, output_tokens: 5 } }) }; };
  const store = new Map(); const jobs = { async setJSON(k, v) { store.set(k, v); } };
  try { await runJob({ jobs, jobId: 'tj', created: 1, input: v.value, env: { ANTHROPIC_API_KEY: 'k', AI_PROVIDER: 'claude', DEEPL_API_KEY: 'd:fx' } }); } finally { globalThis.fetch = realFetch; }
  const d = store.get('tj');
  ok(d.status === 'done' && calls === 1 && d.result.r.length === 4 && d.result.n === '対：купить', 'runJob(table): one AI call (no DeepL, no repair pass), result is the table');
}
console.log(fails?`${fails} FAILED`:'ALL PASSED');
