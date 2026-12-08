# プライバシーポリシー / Privacy Policy

[English version below](#english)

対象: 「オフライン文字起こし」（Transcribe 2.0 Mobile JP）の Android アプリと、GitHub Pages で公開しているブラウザ版（PWA, https://fukahi.github.io/transcribe-2.0-mobile-jp/ ）

最終更新日: 2026 年 12 月 8 日

## 要点

- 開発者は、利用者の音声・文字起こし結果・個人情報を**一切受け取りません**。このアプリには開発者が運営するサーバーがありません。
- 録音と文字起こしはすべて端末の中で行い、結果も端末の中にだけ保存します。
- 外部と通信するのは、ブラウザ版のページを開くときと、音声認識モデルをダウンロードするときだけです。

## 1. 端末内に保存する情報

以下の情報は利用者の端末の中にだけ保存され、開発者を含む外部には送信されません。

| 情報 | Android アプリ | ブラウザ版 |
|---|---|---|
| 録音した音声・取り込んだ音声（WAV） | アプリ専用の保存領域 | ブラウザの IndexedDB |
| 文字起こし結果・タイトル・発話区間など | アプリ専用の保存領域 | ブラウザの IndexedDB |
| アプリの設定 | アプリ専用の保存領域 | ブラウザの localStorage |
| 音声認識モデル | アプリ専用の保存領域 | ブラウザの OPFS または Cache Storage |
| 音声ファイル取り込み中の一時ファイル（ファイルを直接読めない場合だけ作成） | キャッシュ領域（処理後に削除） | — |
| アプリ本体のファイル | — | Service Worker のキャッシュ（オフラインで開くため） |

Android アプリのデータは、Google のクラウドバックアップとデバイス間のデータ転送の対象から除外しています。

## 2. 通信先

| 通信先 | 通信するとき | 先方に届く情報 |
|---|---|---|
| GitHub Pages（GitHub, Inc.） | ブラウザ版のページを開くとき | IP アドレスやブラウザの種類などの一般的なアクセス情報。GitHub は、セキュリティ目的で GitHub Pages の訪問者の IP アドレスを記録すると[公表しています](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages#data-collection) |
| Hugging Face（配信用の CDN を含む） | 利用者がモデルのダウンロードを選んだとき（Android・ブラウザ版とも） | IP アドレスなどの一般的なアクセス情報 |

- どちらの通信でも、音声や文字起こし結果は送りません。
- Android アプリは、Hugging Face のドメイン（およびそこから転送される配信用 CDN）に HTTPS で接続する場合にだけダウンロードを許可しています。
- 各社が受け取った情報は、それぞれのプライバシーポリシーに従って扱われます: [GitHub General Privacy Statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) / [Hugging Face Privacy Policy](https://huggingface.co/privacy)
- APK を GitHub Releases からダウンロードするときも、GitHub のプライバシーステートメントが適用されます。

## 3. 解析・広告・トラッキング

アクセス解析、広告、クラッシュレポートなどの SDK やサービスは使っていません。トラッキング用の Cookie も使いません。
Android のシステムログ（logcat）に出力するのは動作状態やエラーの種類だけで、録音の内容や文字起こし結果は出力しません。

## 4. 端末の権限

Android アプリが使う権限とその理由は次のとおりです。

| 権限 | 理由 |
|---|---|
| マイク（`RECORD_AUDIO`） | 録音するため |
| フォアグラウンドサービス（`FOREGROUND_SERVICE` / `FOREGROUND_SERVICE_MICROPHONE`） | 画面を消したり別のアプリに切り替えたりしても録音を続けるため |
| 通知（`POST_NOTIFICATIONS`） | 録音中であることを通知に表示するため |
| インターネット（`INTERNET`） | 音声認識モデルをダウンロードするため |

ストレージ全体へのアクセス権限は使いません。音声ファイルの取り込みでは、利用者がファイル選択画面・「共有」・「アプリで開く」で選んだファイルだけを読み込みます。
ブラウザ版は、録音を始めるときにブラウザの確認画面でマイクの使用許可を求めます。

## 5. コピー・共有したとき

文字起こし結果をコピーしたり、他のアプリに共有したりした場合、その後の扱いはコピー先・共有先のアプリやサービスに従います。
Android 13 以降では、コピーした内容がクリップボードのプレビューに表示されないよう「機密情報」として扱います。

## 6. データの削除

- **Android アプリ**: 録音とモデルはアプリ内で個別に削除できます。アプリをアンインストールすると、すべてのデータが削除されます。
- **ブラウザ版**: 録音とモデルはアプリ内で個別に削除できます。ブラウザの設定からこのサイトのデータ（「サイトデータ」「Cookie とサイトデータ」など）を削除すると、すべてのデータが削除されます。

開発者はデータを受け取っていないため、開発者の側で削除や開示に対応できるデータはありません。

## 7. このポリシーの変更

内容を変更するときはこのファイルを更新します。変更履歴はこのリポジトリの Git の履歴で確認できます。

## 8. お問い合わせ

このリポジトリの [Issues](https://github.com/Fukahi/transcribe-2.0-mobile-jp/issues) からお問い合わせください。Issue は公開されるため、個人情報や録音の内容は書かないでください。
セキュリティ上の問題は [SECURITY.md](https://github.com/Fukahi/transcribe-2.0-mobile-jp/blob/main/SECURITY.md) の手順で、非公開で報告してください。

---

## English

Applies to: the "オフライン文字起こし" (Transcribe 2.0 Mobile JP) Android app and the browser version (PWA) published on GitHub Pages at https://fukahi.github.io/transcribe-2.0-mobile-jp/

Last updated: December 8, 2026

### Summary

- The developer **does not receive** any of your audio, transcripts or personal information. The app has no developer-operated server.
- Recording and transcription run entirely on your device, and the results are stored only on your device.
- The only network traffic is loading the browser version's pages and downloading speech recognition models.

### 1. Data stored on your device

The following data stays on your device and is never sent to the developer or anyone else.

| Data | Android app | Browser version |
|---|---|---|
| Recorded and imported audio (WAV) | App-private storage | IndexedDB |
| Transcripts, titles, speech segments | App-private storage | IndexedDB |
| App settings | App-private storage | localStorage |
| Speech recognition models | App-private storage | OPFS or Cache Storage |
| Temporary files while importing audio (only created when the file cannot be read directly) | Cache directory (deleted after processing) | — |
| App files | — | Service Worker cache (for offline use) |

Android app data is excluded from Google cloud backup and device-to-device transfer.

### 2. Network connections

| Destination | When | What the destination receives |
|---|---|---|
| GitHub Pages (GitHub, Inc.) | When you open the browser version | Standard access information such as IP address and browser type. GitHub [states](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages#data-collection) that it logs the IP address of GitHub Pages visitors for security purposes |
| Hugging Face (including its CDN) | When you choose to download a model (Android and browser) | Standard access information such as IP address |

- Neither connection sends audio or transcripts.
- The Android app only allows model downloads over HTTPS from Hugging Face domains (and the CDN hosts they redirect to).
- Each company handles the information it receives under its own policy: [GitHub General Privacy Statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) / [Hugging Face Privacy Policy](https://huggingface.co/privacy)
- Downloading the APK from GitHub Releases is also covered by GitHub's privacy statement.

### 3. Analytics, advertising and tracking

The app uses no analytics, advertising or crash-reporting SDKs or services, and no tracking cookies.
The Android system log (logcat) only receives status and error types, never recorded audio or transcript text.

### 4. Permissions

| Android permission | Why |
|---|---|
| Microphone (`RECORD_AUDIO`) | To record audio |
| Foreground service (`FOREGROUND_SERVICE` / `FOREGROUND_SERVICE_MICROPHONE`) | To keep recording when the screen is off or you switch apps |
| Notifications (`POST_NOTIFICATIONS`) | To show that recording is in progress |
| Internet (`INTERNET`) | To download speech recognition models |

The app does not request broad storage access. When importing audio, it only reads the file you pick in the file picker or send via "Share" / "Open with".
The browser version asks for microphone permission through the browser's own prompt when you start recording.

### 5. Copying and sharing

When you copy a transcript or share it with another app, what happens next is governed by that app or service.
On Android 13 and later, copied text is flagged as sensitive so it is not shown in the clipboard preview.

### 6. Deleting your data

- **Android app**: delete recordings and models individually in the app. Uninstalling the app deletes all of its data.
- **Browser version**: delete recordings and models individually in the app. Clearing this site's data in your browser settings deletes everything.

Because the developer never receives your data, there is no data on the developer's side to delete or disclose.

### 7. Changes to this policy

Changes are made by updating this file; the full history is available in this repository's Git history.

### 8. Contact

Please use this repository's [Issues](https://github.com/Fukahi/transcribe-2.0-mobile-jp/issues). Issues are public, so do not include personal information or recording content.
Report security issues privately as described in [SECURITY.md](https://github.com/Fukahi/transcribe-2.0-mobile-jp/blob/main/SECURITY.md).
