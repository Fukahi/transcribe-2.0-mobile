# セキュリティポリシー / Security Policy

## 対象バージョン / Supported versions

最新のリリース（Android APK）と、GitHub Pages で公開している最新の PWA のみを対象とします。

Only the latest release of the Android app and the currently deployed PWA are supported.

## 脆弱性の報告 / Reporting a vulnerability

**脆弱性は公開 Issue に書かないでください。**
GitHub の [Private vulnerability reporting](../../security/advisories/new)（リポジトリの **Security** タブ →
**Report a vulnerability**）から非公開で報告してください。

**Please do not report security vulnerabilities through public issues.**
Use GitHub's [private vulnerability reporting](../../security/advisories/new)
(**Security** tab → **Report a vulnerability**) instead.

報告には、可能な範囲で以下を含めてください。

- 影響を受けるコンポーネント（Android アプリ / PWA / CI）とバージョン
- 再現手順、または PoC
- 想定される影響

個人で運営しているプロジェクトのため対応はベストエフォートですが、受領後できるだけ早く返信します。

This is a personal, volunteer-run project; responses are best-effort.

## 範囲 / Scope

このアプリは「音声データを端末の外に出さない」ことを前提にしています。特に以下は重要な問題として扱います。

- 録音データ・文字起こし結果が意図せず端末外（ネットワーク・バックアップ・他アプリ）に漏れる問題
- モデルファイルのダウンロード時の検証（SHA-256）の回避
- 悪意のある音声ファイル・共有インテント経由でのクラッシュやメモリ破壊（JNI / ネイティブコード）
- PWA の Service Worker / キャッシュを悪用した改ざん

上流プロジェクト（transcribe.cpp、ggml、CrispASR など）自体の脆弱性は、それぞれの上流にも報告してください。

Vulnerabilities in upstream projects (transcribe.cpp, ggml, CrispASR, ...) should also be
reported to the respective upstream project.
