// 画面はサーバーで描かず、静的な枠（index.html）にブラウザで描く。直接開いたときは Cloudflare が枠を返し
// Worker を起動しない（cloudflare.config.ts の assets）。Worker が画面の URL に答えるとき（Sec-Fetch-Mode を送らないブラウザなど）も、
// 枠だけを返す。データはアプリ内の移動と同じく、サーバーの load（__data.json）と画面の関数で取る
export const ssr = false;
