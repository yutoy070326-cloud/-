// AIで解析できなかった理由を、ことばで見せるための部品。簡易辞書にこっそり切り替えず、理由と「もう一度解析する」を出す。
import { PASTE_LANGUAGES } from '../storyAI.js';
import { loadSettings } from '../settings.js';
import { t } from '../i18n.js';

const langName = (code) => (PASTE_LANGUAGES.find((l) => l.code === code)?.label ?? code).split(' ')[0];

// 設定のせいで、解析していない理由。'disabled'（AIを使わない設定）は、自分で選んだ状態なので、理由は出さない（null）
export function offWhy(lang) {
  const s = loadSettings();
  if (!s.aiEnabled) return 'disabled';
  if (!s.aiPasscode) return 'nopass';
  if (!(s.aiLangs ?? []).includes(lang)) return 'lang';
  return null;
}

// 解析の状態（ensureAnalysis の reason）から、画面に出す理由の文章を作る。出さない状態なら null
export function problemText(status, lang) {
  const L = langName(lang);
  if (status === 'off') {
    const why = offWhy(lang);
    if (why === 'lang') return t('ai.why.lang', `設定の「AIで解析する言語」で${L}にチェックが入っていないため、解析していません。${L}にチェックを入れてから、「もう一度解析する」を押してください。`, { lang: L });
    if (why === 'nopass') return t('ai.why.nopass', '設定の「あいことば」が入っていないため、AIを使えず、解析していません。あいことばを入れてから、「もう一度解析する」を押してください。');
    return null;
  }
  if (status === 'limit') return t('ai.why.limit', '今日のAIの回数の上限に達したため、解析できませんでした。あしたになると、また使えます。');
  if (status === 'busy') return t('ai.why.busy', 'AIが混み合っている（短い時間の回数制限）ため、解析できませんでした。1〜3分ほど待ってから、「もう一度解析する」を押してください。');
  if (status === 'offline') return t('ai.why.offline', 'AIにつながらなかったため、解析できませんでした。通信のようすを確かめてから、「もう一度解析する」を押してください。');
  if (status === 'not_configured') return t('ai.why.notconfigured', 'AIのサーバー側の設定（鍵・あいことば）が終わっていないため、解析できませんでした。');
  if (status === 'passcode') return t('ai.why.passcode', '設定の「あいことば」が、サーバーのものと違うため、解析できませんでした。入れなおしてから、「もう一度解析する」を押してください。');
  if (status === 'error') return t('ai.why.error', 'AIの解析中に不具合が起きたため、解析できませんでした。「もう一度解析する」を押してみてください。');
  return null;
}
