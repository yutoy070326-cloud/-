import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import SpeedSwitch from './SpeedSwitch.jsx';
import { loadSettings } from '../lib/settings.js';
import { t } from '../lib/i18n.js';

// 音声マーク（🔊）の横に置く、小さな速さのボタン（「1x」）。押すと、速さを変えるスライダーが出る。
// 小窓は画面に固定して出す（まわりの窓や、スクロールする枠に切られないように）。
const stop = (e) => e.stopPropagation();

export default function SpeedChip() {
  const [open, setOpen] = useState(false);
  const [rate, setRate] = useState(() => loadSettings().speechRate || 1);
  return (
    <>
      <button
        type="button"
        className="speed-chip"
        aria-label={t('speed.label', '音声の速さ')}
        aria-expanded={open}
        data-testid="speed-chip"
        onClick={(e) => { e.stopPropagation(); setRate(loadSettings().speechRate || 1); setOpen((o) => !o); }}
      >
        {rate}x
      </button>
      {open && createPortal(
        <div className="speed-pop-backdrop" onClick={(e) => { e.stopPropagation(); setOpen(false); }} onPointerDown={stop} onPointerUp={stop} onTouchStart={stop} onTouchEnd={stop} onMouseDown={stop} onMouseUp={stop}>
          <div className="speed-pop" role="dialog" aria-label={t('speed.label', '音声の速さ')} data-testid="speed-pop" onClick={stop} onPointerDown={stop} onPointerMove={stop} onPointerUp={stop} onTouchStart={stop} onTouchMove={stop} onTouchEnd={stop} onMouseDown={stop} onMouseUp={stop}>
            <div className="speed-pop-title">{t('speed.label', '音声の速さ')}</div>
            <SpeedSwitch onChange={setRate} />
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
