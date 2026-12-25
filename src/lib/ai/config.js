// AI解析の設定値。鍵はここには無い（サーバー側の環境変数にだけある）。
export const AI_ENDPOINT = {
  start: '/.netlify/functions/analyze-start',
  status: '/.netlify/functions/analyze-status',
};
export const AI_DEFAULT_LANGS = ['en', 'es', 'ko']; // 最初に対応する言語（設定でほかの言語も選べる）
export const CHUNK_WORDS = 100; // 1回のお願いに入れる単語数の目安（長いページは、分けて、同時に頼む。分けるほど、待ち時間が短くなる）
export const POLL_MS = 1000; // 結果ができたか聞く間隔
export const POLL_MAX_MS = 5 * 60 * 1000; // これ以上待ったらあきらめる
export const STORE_KEY = 'lingo-reader:analysis:v1'; // スマホに保存するAIの結果（バックアップ対象外・リセットで消える）
export const LIMIT_KEY = 'lingo-reader-ai-limit:v1'; // 今日は回数制限に達した、という印（端末設定）
export const BUSY_KEY = 'lingo-reader-ai-busy:v1'; // AI会社側が混んでいる（1分あたりの回数制限など）ので、少しのあいだ使わない、という印（端末設定）
export const LAST_KEY = 'lingo-reader-ai-last:v1'; // 直前の解析にかかった時間など（端末設定。設定画面に表示）
export const TABLE_KEY = 'lingo-reader:tables:v1'; // スマホに保存する活用表（バックアップ対象外・リセットで消える。もう一度頼めば作り直せる）
export const MAX_TABLES = 300; // 保存する活用表の数（古いものから消す）
export const MAX_SAVED = 40; // 保存する解析の数（古いものから消す。スマホの保存容量を使い切らないため）
