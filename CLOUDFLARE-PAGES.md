# Cloudflare Pages への移し方

Brown Work はいま Vercel で動いています。
Vercel の無料（Hobby）プランは規約で「個人または非商用の利用に限る」とされており、
会社の勤怠・給与システムは商用利用にあたります。
そのため、**Vercel Pro にする**か、**別のホスティングに移す**かを決める必要があります。

この文書は、後者を選んだときの手順です。
準備（`public/_headers`）は済ませてあるので、ここに書いたとおりに進めれば移せます。

---

## 先に済ませてあること

**独自ドメインは 2026年12月2日に用意済みです。**

アドレスは `work.brownkyoto.com` です。
ドメインは Squarespace（旧 Google Domains）で管理しています。
Supabase の Redirect URLs にも登録済みです。

そのため、この移行でスタッフ側は**何もしなくてよくなります**。
向き先（CNAME）を Cloudflare に変えるだけで、アドレスは変わりません。

（独自ドメインが無いまま移すと、アドレスが `〇〇.pages.dev` に変わり、
ホーム画面に追加したアプリは**別のアプリ扱い**になって、
スタッフ全員が入れ直しになります。）

---

## 手順

### 1. Cloudflare Pages でプロジェクトを作る

GitHub の `br-snishino-code/brown-work` をつなぎます。設定は次のとおりです。

| 項目 | 値 |
|---|---|
| フレームワーク | なし（または Vite） |
| ビルドコマンド | `npm run build` |
| 出力ディレクトリ | `dist` |
| ルートディレクトリ | 空のまま |

### 2. 環境変数を入れる

Vercel と同じ2つです。値は Vercel の設定からそのまま写してください。

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`

**本番（Production）とプレビュー（Preview）の両方**に入れてください。
片方だけだと、もう片方のビルドで画面が真っ白になります。

### 3. 最初のビルドが通ることを確かめる

Node のバージョンは `package.json` で指定していないため、Cloudflare の既定が使われます。
ビルドが落ちるときは、環境変数 `NODE_VERSION` に `22` を入れてやり直してください
（開発に使っている版に合わせています）。

### 4. セキュリティヘッダーが効いているか確かめる

ここが一番大事です。`public/_headers` がビルド結果に含まれ、Cloudflare がそれを読みます。

ブラウザの開発者ツール → ネットワーク → いちばん上のリクエストの「応答ヘッダー」で、
次の6つが付いていることを確かめてください。

- `Content-Security-Policy`
- `Strict-Transport-Security`
- `X-Frame-Options`
- `X-Content-Type-Options`
- `Referrer-Policy`
- `Permissions-Policy`

**1つでも欠けていたら、そこで止めてください。** 守りが外れた状態で公開することになります。

### 5. 画面遷移が動くか確かめる

ログインして、いくつかの画面を開いてから**再読み込み**してください。
`_redirects` は意図的に作っていません（理由は `public/_headers` の冒頭に書いてあります）。
Cloudflare Pages の既定の動きで、画面遷移は正しく動くはずです。
もし再読み込みで 404 が出るようなら、そのとき改めてご相談ください。

### 6. Supabase に新しいアドレスを登録する

Supabase → Authentication → URL Configuration で、新しいアドレスを許可します。
**これを入れないと、ログインとパスワード再設定が通りません。**

### 7. アプリの中のログインURLは、そのままで構いません

2026年12月2日に独自ドメイン `work.brownkyoto.com` へ切り替えたため、
`src/App.tsx` の `APP_LOGIN_URL` は独自ドメインを指しています。

次のステップで DNS の向き先だけを変えるので、**ここを直す必要はありません。
スタッフへの案内も要りません。**これが独自ドメインにしておく一番の利点です。

（もし独自ドメインを使わず `pages.dev` のアドレスで運用する場合は、
ここを書き換えて、スタッフ全員に新しいアドレスを案内してください。）

### 8. 独自ドメインを新しい方に向ける

Squarespace（旧 Google Domains）の DNS 画面で、`work` の CNAME を
Cloudflare Pages が指定する値に変えます。
`account.squarespace.com/domains` →ドメインを選ぶ→「DNS」→
「カスタム レコード」の `work` の行を編集します。

⚠ MX（5件）と TXT（2件）は Google Workspace のメール設定です。
  絶対に触らないでください。消すと会社のメールが届かなくなります。

証明書は Cloudflare が自動で用意します。

### 9. しばらく両方を生かしておく

Vercel をすぐ消さないでください。何かあったとき、DNS を戻すだけで元に戻せます。
1〜2週間、問題が出ないことを確かめてから Vercel 側を止めてください。

---

## 移したあとも続くこと

**`vercel.json` と `public/_headers` は同じ中身に保ってください。**

どちらか片方のヘッダーを直して、もう片方を直し忘れると、
戻したときや移したときに守りが古いままになります。

`npm run check-headers` で、ずれていないかを調べられます。
ずれていれば、どのヘッダーがどう違うかを出して止まります。

---

## 移さないもの

- **Supabase** … データベース・ログイン・Edge Function はそのままです。データは一切動きません
- **Google Apps Script** … シフトの取り込みもそのままです
- **ビルドの手順** … `npm run build` と出力先 `dist` は変わりません
