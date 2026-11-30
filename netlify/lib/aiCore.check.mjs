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
  ok(pr.system.includes('0=動詞')&&pr.system.includes('12=熟語')&&pr.system.includes('SKIP entries for the most trivial function words'),'prompt: compact entries, integer pos, skip trivial words (non-ko)');
  ok(C.buildPrompt({lang:'ko',words:[{i:0,t:'a'}],sentences:['a'],mode:'analyze'}).system.includes('Cover every content word'),'korean prompt does not skip words');
  const n=C.normalizeOutput({tr:['x'],e:[[[2],'cat',1,'猫'],[[0],'the',99,'x']]},{wordIdx:[0,2],sentenceCount:1});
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
console.log(fails?`${fails} FAILED`:'ALL PASSED');
