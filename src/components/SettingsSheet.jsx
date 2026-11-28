import React, { useState } from 'react';
import SpeedSwitch from './SpeedSwitch.jsx';
import { resetAllLearningData } from '../lib/reset.js';
import { uxSummary, uxResultJson } from '../lib/uxExperiment.js';
import { PASTE_LANGUAGES } from '../lib/storyAI.js';
import { clearLimitMark } from '../lib/ai/store.js';
import { t, UI_LANGS, getUiLang } from '../lib/i18n.js';
import {
  POS_CATEGORIES, DEFAULT_COLORS, COLOR_CHOICES, loadSettings, saveSettings,
} from '../lib/settings.js';

// ホームの「設定」。変更はすぐに保存される（このシートを閉じたあとに開く文章から反映）
export default function SettingsSheet({ onClose, onChangeLang }) {
  const [st, setSt] = useState(loadSettings);
  const [copied, setCopied] = useState(false);
  const [resetStep, setResetStep] = useState(0); // 0: 通常 / 1: 確認中
  const update = (patch) => setSt(saveSettings(patch));
  const setColor = (id, color) => update({ colors: { ...st.colors, [id]: color } });

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet settings-sheet" role="dialog" aria-label={t('home.settings', '設定')} onClick={(e) => e.stopPropagation()} data-testid="settings-sheet">
        <h3 className="sheet-title">{t('settings.title', '⚙ 設定')}</h3>

        <section className="set-section">
          <h4 className="set-h">{t('settings.language', '表示言語 / Language')}</h4>
          <label className="set-row">
            <span>{t('settings.uilang', '画面の言語')}</span>
            <select className="input" style={{ width: 'auto' }} value={getUiLang()} onChange={(e) => onChangeLang?.(e.target.value)} data-testid="set-ui-lang">
              {UI_LANGS.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
            </select>
          </label>
        </section>

        <section className="set-section">
          <h4 className="set-h">{t('settings.highlight', '単語のハイライト')}</h4>
          <label className="set-row">
            <span>{t('settings.colorbypos', '品詞で色分けする')}</span>
            <input type="checkbox" checked={st.colorByPos} onChange={(e) => update({ colorByPos: e.target.checked })} data-testid="set-color-by-pos" />
          </label>

          {st.colorByPos && (
            <div className="set-colors">
              {POS_CATEGORIES.map((c) => (
                <div key={c.id} className="set-color" data-testid={`set-color-${c.id}`}>
                  <span className="set-color-name">
                    <span className="set-sample" style={{ background: st.colors[c.id] }}>{c.label}</span>
                  </span>
                  <span className="set-swatches">
                    {COLOR_CHOICES.map((col) => (
                      <button
                        key={col}
                        type="button"
                        className={'swatch' + (st.colors[c.id].toLowerCase() === col ? ' on' : '')}
                        style={{ background: col }}
                        aria-label={`${c.label}の色を ${col} にする`}
                        onClick={() => setColor(c.id, col)}
                      />
                    ))}
                    <input
                      type="color"
                      className="swatch-input"
                      value={st.colors[c.id]}
                      aria-label={`${c.label}の色を選ぶ`}
                      onChange={(e) => setColor(c.id, e.target.value)}
                    />
                  </span>
                </div>
              ))}
              <button type="button" className="btn ghost small" onClick={() => update({ colors: DEFAULT_COLORS })} data-testid="set-colors-reset">
                {t('settings.colorreset', '色を初期設定に戻す')}
              </button>
            </div>
          )}
        </section>

        <section className="set-section">
          <h4 className="set-h">{t('settings.popup', '意味の小窓・単語テスト')}</h4>
          <label className="set-row">
            <span>{t('settings.reading', '読み（拼音・ローマ字）を表示する')}</span>
            <input type="checkbox" checked={st.showReading} onChange={(e) => update({ showReading: e.target.checked })} data-testid="set-show-reading" />
          </label>
          <label className="set-row">
            <span>{t('settings.alwaysdetail', '「詳しく見る」を最初から開く')}</span>
            <input type="checkbox" checked={st.alwaysDetail} onChange={(e) => update({ alwaysDetail: e.target.checked })} data-testid="set-always-detail" />
          </label>
        </section>

        <section className="set-section" data-testid="ai-section">
          <h4 className="set-h">{t('settings.ai', 'AIの辞書・翻訳')}</h4>
          <label className="set-row">
            <span>{t('settings.ai.on', 'AIを使う（文章を登録したとき、1回だけ解析します）')}</span>
            <input type="checkbox" checked={st.aiEnabled} onChange={(e) => update({ aiEnabled: e.target.checked })} data-testid="set-ai-on" />
          </label>
          <label className="set-row">
            <span>{t('settings.ai.pass', 'あいことば')}</span>
            <input type="password" className="input" style={{ width: '46%' }} autoComplete="off" value={st.aiPasscode} placeholder={t('settings.ai.pass.ph', 'サーバーに設定したもの')}
              onChange={(e) => { update({ aiPasscode: e.target.value }); clearLimitMark(); }} data-testid="set-ai-pass" />
          </label>
          <div className="set-h" style={{ marginTop: 8 }}>{t('settings.ai.langs', 'AIで解析する言語')}</div>
          <div className="ai-langs">
            {PASTE_LANGUAGES.map((l) => (
              <label key={l.code} className="ai-lang">
                <input type="checkbox" checked={(st.aiLangs ?? []).includes(l.code)}
                  onChange={(e) => update({ aiLangs: e.target.checked ? [...new Set([...(st.aiLangs ?? []), l.code])] : (st.aiLangs ?? []).filter((x) => x !== l.code) })} data-testid={`set-ai-lang-${l.code}`} />
                {l.label.split(' ')[0]}
              </label>
            ))}
          </div>
          <p className="hint">{t('settings.ai.hint', 'チェックした言語の文章を登録すると、AIが全文の翻訳と、単語・イディオムの意味を、まとめて作ります。結果はこのスマホに保存されます。回数の上限に達したときや、つながらないときは、簡易辞書で表示します。')}</p>
          <p className="hint" data-testid="ai-copyright-note">{t('settings.ai.copyright', '【著作権について】登録した文章は、AI会社（Google／Anthropic）に送られます。本・歌詞などの著作物は、自分で勉強する範囲で、短い部分ずつ使ってください。他の人への共有・公開はしないでください。送りたくない文章は、上の「AIを使う」をオフにすると送られません。')}</p>
        </section>

        <section className="set-section">
          <h4 className="set-h">{t('settings.speed', '音声の速さ')}</h4>
          <div className="set-row"><span>{t('settings.speed.row', '🐢 ゆっくり ／ 🧑 ふつう ／ 🐇 はやい')}</span><SpeedSwitch /></div>
        </section>

        <section className="set-section">
          <h4 className="set-h">{t('settings.notes', '達成ノート')}</h4>
          <label className="set-row">
            <span>{t('settings.notetoast', '書いたときのお知らせを表示する')}</span>
            <input type="checkbox" checked={st.noteToast} onChange={(e) => update({ noteToast: e.target.checked })} data-testid="set-note-toast" />
          </label>
        </section>

        <section className="set-section">
          <h4 className="set-h">{t('settings.greet', '開始・終了のあいさつ')}</h4>
          <label className="set-row">
            <span>{t('settings.mute', 'あいさつの声を出さない（テキストのみ）')}</span>
            <input type="checkbox" checked={st.muteGreeting} onChange={(e) => update({ muteGreeting: e.target.checked })} data-testid="set-mute-greeting" />
          </label>
        </section>

        <section className="set-section" data-testid="beta-section">
          <h4 className="set-h">{t('settings.beta', 'ベータ版テスト（ボタンの位置の比較）')}</h4>
          {(() => {
            const u = uxSummary();
            const row = (kind, label) => {
              const c = u.counts[kind];
              const d = u.decided[kind];
              return (
                <div className="set-row" data-testid={`beta-${kind}`}>
                  <span>{label}</span>
                  <span className="beta-count">{t('settings.beta.count', '上 {a}回 ／ 下 {b}回', { a: c.top, b: c.bottom })}{d ? ` → ${d === 'top' ? t('settings.beta.top', '上を残しました') : t('settings.beta.bottom', '下を残しました')}` : ''}</span>
                </div>
              );
            };
            return (
              <>
                {row('back', t('settings.beta.back', '戻るボタン（左上 ／ 左下）'))}
                {row('save', t('settings.beta.save', '保存ボタン（右上 ／ 下の中央）'))}
                <p className="hint">{u.daysLeft > 0 ? t('settings.beta.left', 'あと{n}日たつと、使われなかった方を自動で消します。', { n: u.daysLeft }) : t('settings.beta.done', '期間が終わり、使われなかった方を消しました。')}</p>
                <button type="button" className="btn small" data-testid="beta-copy" onClick={async () => { try { await navigator.clipboard.writeText(uxResultJson()); setCopied(true); } catch { setCopied(false); } }}>
                  {copied ? t('settings.beta.copied', 'コピーしました') : t('settings.beta.copy', '結果をコピー（開発者に送る）')}
                </button>
              </>
            );
          })()}
        </section>

        <section className="set-section danger-zone" data-testid="reset-section">
          <h4 className="set-h">{t('settings.reset', 'データのリセット')}</h4>
          {resetStep === 0 ? (
            <button type="button" className="btn danger-text block" onClick={() => setResetStep(1)} data-testid="reset-open">
              {t('settings.reset.btn', '🗑 すべての学習データを削除する…')}
            </button>
          ) : (
            <div role="alertdialog" aria-label={t('settings.reset', 'データのリセット')} data-testid="reset-confirm">
              <p className="menu-confirm">
                {t('settings.reset.warn', '単語帳・文章・本・ファイル・達成ノート・メダル・スタンプ・積み木・総学習時間・連続学習日数を、すべて削除します。元に戻せません。（表示言語や色などの設定は残ります）')}
              </p>
              <p className="hint">{t('settings.reset.tip', '先にホームの「データの保管」でバックアップしておくと、あとで復元できます。')}</p>
              <div className="sheet-actions">
                <button type="button" className="btn" onClick={() => setResetStep(0)} data-testid="reset-cancel">{t('settings.reset.cancel', 'やめる')}</button>
                <button type="button" className="btn danger" onClick={() => { resetAllLearningData(); window.location.reload(); }} data-testid="reset-yes">{t('settings.reset.yes', 'すべて削除する')}</button>
              </div>
            </div>
          )}
        </section>

        <p className="hint" data-testid="build-at">{t('settings.build', 'アプリの版（公開した日時・日本時間）')}: {typeof __BUILD_AT__ === 'string' ? __BUILD_AT__ : '-'}</p>
        <div className="sheet-actions">
          <button className="btn primary" onClick={onClose}>{t('common.close', '閉じる')}</button>
        </div>
      </div>
    </div>
  );
}
