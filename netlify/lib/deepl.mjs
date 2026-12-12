// DeepL で「文ごとの日本語訳」を作る（無料プランは月50万文字まで）。鍵はここだけで使い、画面には届かない。
// 失敗したとき（上限・鍵のまちがい・通信）は、呼んだ側が「AIに訳してもらう」やり方にもどる。

// アプリの言語コード → DeepL の言語コード（DeepL が扱えない言語は、ここに無い）
const SOURCE = { en: 'EN', es: 'ES', fr: 'FR', de: 'DE', zh: 'ZH', ko: 'KO', ru: 'RU', id: 'ID', ar: 'AR' };

export const deeplSupports = (lang) => Boolean(SOURCE[lang]);

// 無料の鍵は「:fx」で終わり、専用の入り口を使う
export const deeplHost = (key) => (String(key).endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com');

const BATCH = 40; // 1回に送る文の数（DeepL の上限は50）

export async function translateWithDeepL({ apiKey, lang, sentences, fetchImpl = fetch }) {
  const source = SOURCE[lang];
  if (!source) throw new Error('deepl_lang');
  const out = [];
  for (let a = 0; a < sentences.length; a += BATCH) {
    const part = sentences.slice(a, a + BATCH);
    const res = await fetchImpl(`${deeplHost(apiKey)}/v2/translate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `DeepL-Auth-Key ${apiKey}` },
      body: JSON.stringify({ text: part, source_lang: source, target_lang: 'JA' }),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`deepl_http_${res.status}`); // 456 = 今月の無料ぶんを使い切った
    const data = await res.json();
    const list = Array.isArray(data?.translations) ? data.translations : [];
    if (list.length !== part.length) throw new Error('deepl_count');
    for (const t of list) out.push(typeof t?.text === 'string' ? t.text : '');
  }
  return out;
}
