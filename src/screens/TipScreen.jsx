import React, { useEffect, useState } from 'react';
import { TIPS } from '../lib/tips.js';
import { t } from '../lib/i18n.js';
import { ensureAnalysis } from '../lib/ai/analyze.js';

// 文章・物語に進む前に挟む「ヒント・豆知識」の画面。
// AIの解析ができるまで、ここで待つ（ぐるぐる）。できたら「文章に進む」を出す。AIを使わない文章は、すぐに出る。
export default function TipScreen({ onContinue, material }) {
  const [i, setI] = useState(() => Math.floor(Math.random() * TIPS.length));
  const another = () => setI((k) => (k + 1 + Math.floor(Math.random() * (TIPS.length - 1))) % TIPS.length);
  // 'loading' | 'ready'（解析できた・使わない）| 'failed'
  const [state, setState] = useState(material?.materialId ? 'loading' : 'ready');
  const [detail, setDetail] = useState('');
  const [waited, setWaited] = useState(false); // 長く待っているとき、待たずに進めるように
  const [sec, setSec] = useState(0); // 待っている秒数
  useEffect(() => {
    if (!material?.materialId) return undefined;
    let alive = true;
    ensureAnalysis(material).then((r) => {
      if (!alive) return;
      if (r.ok || r.reason === 'off') setState('ready');
      else { setState('failed'); setDetail(r.detail ?? ''); }
    });
    const timer = setTimeout(() => alive && setWaited(true), 30000);
    const t0 = Date.now();
    const tick = setInterval(() => alive && setSec(Math.floor((Date.now() - t0) / 1000)), 1000);
    return () => { alive = false; clearTimeout(timer); clearInterval(tick); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [material?.materialId]);
  return (
    <div className="screen tip-screen" data-testid="tip-screen">
      <main className="tip-screen-body">
        <div className="tip-screen-ico" aria-hidden="true">💡</div>
        <h2 className="tip-screen-title">{t('tip.title', '💡 ヒント・豆知識')}</h2>
        <p className="tip-screen-text" data-testid="tip-text">{t(`tip.${i}`, TIPS[i])}</p>
        <button type="button" className="btn link" onClick={another} data-testid="tip-another">{t('tip.next', '別のヒント ↻')}</button>
        {state === 'loading' && (
          <div className="tip-loading" role="status" data-testid="tip-loading">
            <span className="tip-spinner" aria-hidden="true" />
            {t('tip.loading', 'AIが文章を解析しています…（少し時間がかかります）')} {sec > 0 && <span data-testid="tip-sec">{sec}{t('tip.sec', '秒')}</span>}
          </div>
        )}
        {state === 'loading' && waited && (
          <button type="button" className="btn link" onClick={onContinue} data-testid="tip-skip">{t('tip.skip', '待たずに進む（簡易辞書で表示）')}</button>
        )}
        {state === 'failed' && (
          <div className="tip-failed" data-testid="tip-failed">
            {t('tip.failed', 'AIの解析ができなかったため、簡易辞書で表示します。')}
            {detail && <div className="ai-detail">{t('ai.detail', '原因のメモ')}: {detail}</div>}
          </div>
        )}
        {state !== 'loading' && (
          <button type="button" className="btn primary block tip-screen-go" onClick={onContinue} data-testid="tip-continue" autoFocus>
            {t('tip.go', '文章に進む ›')}
          </button>
        )}
      </main>
    </div>
  );
}
