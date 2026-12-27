# Tieblock Origin × TieFox 深連携システム設計

表面的な「標準搭載」ではなく、TieFox本体・TieShields・Tieblockを
1つのシステムとして設計する。決定事項（2026-12-25）：
TieblockはTieFox標準搭載、**消せないが無効化できる**。
できるものは全部手抜きなしで本気実装。

## 1. 単一の真実（Single Source of Truth）

サイト別状態の正は **TieFox本体側ストア** だけが持つ。
TieblockとTieShieldsパネルは同じ状態を読み書きする表示・実行層であり、
それぞれが独自に状態を保持して食い違うことを禁止する。

### 1.1 データモデル（本体ストア）

プロファイル内 `tiefox-site-state.json`（将来SQLite化可、スキーマ版付き）：

```json
{
  "schema": 1,
  "revision": 1234,
  "sites": {
    "example.com": {
      "preset": "strict | normal | off",
      "exception": false,
      "pauseUntil": 1766700000000,
      "shields": { "farbling": true, "cookies": "block-third-party",
                   "httpsUpgrade": true, "queryStrip": true },
      "updatedAt": 1766699000000,
      "origin": "panel | tieblock-popup | settings | import"
    }
  },
  "global": {
    "engineMode": "tieblock | shields | both-warned",
    "masterPauseUntil": null
  }
}
```

- キーは登録可能ドメイン（eTLD+1）ではなくホスト名。サブドメイン継承は
  Tieblock現行仕様（親設定が子に効く、子での明示操作が親エントリを消す）を
  本体ストア側の解決規則としてそのまま採用し、両エンジンで同一解決を使う。
- 表示優先順位は一時停止 ＞ オフ（例外）＞ 厳しめ ＞ 普通（現行仕様維持）。
- `revision` は単調増加。書き込みは本体だけが行い、変更は購読者へ
  ブロードキャストする。競合は「本体が勝つ」で一意に決まる。

### 1.2 書き込み経路

- TieShieldsパネル／設定UI → 本体ストアへ直接書く。
- Tieblockポップアップでの操作 → 連携APIで本体へ「意図」を送る
  （`state.setIntent`）。本体が確定し、確定状態をTieblockへ押し戻す。
  Tieblockは確定通知を受けてから自分の実行状態（信頼サイト・プリセット・
  一時停止）を合わせる。楽観的更新は表示のみ、実行は確定後。
- Tieblock単体利用時（通常Firefox）は、Tieblock内部ストレージが
  同じスキーマの縮小版を持ち、TieFoxへ移行時にインポートできる。
  スキーマを共有するので移行は変換なし。

## 2. 内部連携API

拡張APIの外側に、TieFox専用の権限付き内部メッセージングを置く。
段階：Phase 1は同伴built-in拡張（gecko ID
`tiefox-companion@seasea1010.github.io`）経由の
`runtime.sendMessage`＋Tieblock側sender ID許可リスト照合
（Firefoxは `externally_connectable.ids` を無視するため照合が唯一の門）。
将来はTieFox本体に `tiefoxInternal` 権限を新設し、この権限を持つ
拡張（Tieblockのみ）にだけ内部メッセージングを許可する形へ移す。
ワイヤ形式は現行APIを継承：`{ what, apiVersion, ...args }` →
`{ ok, result } | { ok:false, error:{code,message} }`、
未知コマンド・未知フィールド・型違いは拒否。

### 2.1 メッセージ種別

| 種別 | 方向 | 内容 |
|---|---|---|
| `hello` | 本体→Tieblock | ハンドシェイク。apiVersion・Tieblock版・capabilitiesを返す（実装済み） |
| `state.get` | 本体→Tieblock | サイト別状態・遮断数（現行 `getState`） |
| `state.setIntent` | Tieblock→本体 | ポップアップ操作の意図。本体が確定して `state.changed` を返す |
| `state.changed` | 本体→Tieblock | 確定状態の押し戻し（revision付き）。Tieblockは実行状態を合わせる |
| `state.subscribe` | Tieblock→本体 | 起動時に全状態スナップショット＋以後の差分購読 |
| `preset.set` / `exception.toggle` / `pause.set` | 本体→Tieblock | 現行 `setPreset`／`toggleTrustedSite`／`pauseSite`。本体ストア確定後の実行指示 |
| `stats.report` | Tieblock→本体 | タブ別・累計の遮断／許可数。本体がTieShields統計と統合表示 |
| `stats.query` | 本体→Tieblock | 現行 `getStats` |
| `filters.status` / `filters.update` | 双方向 | リスト状態・更新実行（現行 `updateFilters`）。失敗通知は本体通知へも出す |
| `achievement.unlock` | Tieblock→本体 | 実績解除イベント（遮断1000件等）。本体がマイクラ式トーストを出す |
| `ui.open` | 本体→Tieblock | ダッシュボード／ロガーを開く。`tiefox://tieblock` から遷移 |
| `lifecycle` | 本体→Tieblock | 無効化／有効化／エンジンモード切替の事前通知と後片付け |

### 2.2 統計統合・実績・内部ページ・設定UI

- 遮断数はTieblockとTieShields（adblock-rust）の両方から本体へ集約し、
  パネルには合計と内訳を出す。二重遮断しない設計（§3）なので
  合計が二重計上にならない。
- 実績トーストは本体側の実績システムが一元管理。Tieblockは
  イベントを送るだけ（遮断数マイルストーン、プリセット初使用等）。
- `tiefox://tieblock`：Tieblock専用内部ページ。状態・統計・例外一覧・
  フィルタ状態を表示し、ダッシュボード／ロガーへの入口を持つ。
  実体は本体ページ＋連携API、またはTieblockの
  `moz-extension://<id>/dashboard.html` への誘導。
- 設定UI統合：TieFox設定にTieblock節を置き、プリセット既定・
  更新失敗通知・エンジンモードを本体設定として扱う。
  Tieblockダッシュボードの詳細設定とは役割を分け、同じ項目を
  両方に置かない（置く場合は本体ストア経由で同期）。

## 3. 役割分担の根本（エンジン所有権）

層ごとに所有者を1つだけ決める。二重遮断はシステムとして禁止する。

| 層 | 既定の所有者 | 備考 |
|---|---|---|
| ネットワーク遮断 | **Tieblock** | 日本語・YouTubeリスト、動的フィルタ、ロガーが売り |
| cosmetic filtering | **Tieblock** | scriptlet注入も同じくTieblock |
| scriptlet注入 | **Tieblock** | TieShields側は注入しない |
| farbling（指紋ランダム化） | TieShields | 拡張ではできない層 |
| Cookie／ストレージ制御 | TieShields | 本体機能 |
| HTTPSアップグレード | TieShields | 本体機能 |
| 追跡クエリ除去・debounce・GPC・Referrer | TieShields | 本体機能 |
| CNAME uncloaking | Tieblock | Firefoxの `dns` 権限で実施（現行manifest済み） |

- `engineMode: tieblock`（既定）：TieShieldsのadblock-rustネットワーク
  遮断は切る。TieShieldsは拡張でできない層だけを担当。
- `engineMode: shields`：逆。Tieblockは無効化するかロガー用途に限定し、
  ネットワーク／cosmetic／scriptletはadblock-rustが担当。
- `both-warned`：上級者向け警告付き。例外は単一ストアで共有されるため
  「片方にしか例外が効かない」破損は起きない。切り分け手順をUIに出す。
- モード切替は原子的：新エンジン有効化と旧エンジン停止を同じ
  トランザクションで行い、両方止まる／両方動く瞬間を作らない。
- マスター一時停止（10分）は両エンジンへ同時適用する。

## 4. フィルタリスト配信・更新経路の統一

- 配信先は `https://tiefox.pages.dev` に統一する。
  Tieblockの `update_url` は `https://tiefox.pages.dev/tieblock/updates.json`、
  フィルタリストは同ドメインのミラー経由を既定とし、原典への
  フォールバックを持つ。TieShields側リストも同じミラーを使う。
- ミラーは署名付きマニフェスト（リスト名・版・ハッシュ）で配り、
  改竄・巻き戻しを検出する。assetsレジストリはローカル専用の
  現行仕様を維持し、上流に巻き戻されない。
- 同意ゲート前はフィルタ更新も含め外部通信ゼロ。同意後に初回更新。
- 更新間隔：quick fixes系は最大4時間（現行仕様）、他はExpires尊重。
  失敗は成功扱いせず、Tieblock通知＋本体通知の両方に出す
  （同じ集合の再通知は24時間に1回まで、現行仕様）。

## 5. 同梱・更新・互換

- 同梱方式：TieFoxビルドに **built-in（system）add-on** として入れる
  （`browser/extensions/tieblock` → アプリの `features/`）。
  about:addonsからアンインストールできず、無効化はできる
  ＝「消せないが無効化できる」決定に一致する唯一の標準方式。
  ポリシー `force_installed` は無効化も不可になるため使わない。
  `distribution/extensions`＋`normal_installed` は消せるため不採用。
- 署名：TieFox同梱版はTieFox自身の検証ルートで署名（Mozilla署名不要）。
  単体配布版はAMO unlisted署名＋GitHub Releasesに署名済みXPI。
- 自動更新：同梱版はブラウザ更新と一緒に上がるのが正。
  緊急修正だけ `update_url` 経由で先行配布できる二段構え。
  単体版は `updates.json` 経由。
- バージョン互換：連携APIは `apiVersion` で交渉する（`hello`）。
  対応表をリリースごとにこの文書へ追記する：

  | TieFox | Tieblock | apiVersion |
  |---|---|---|
  | （Phase 1初版） | 1.77.5.1103 | 1 |

  本体が新しいapiVersionを要求しTieblockが古い場合は、連携を
  読み取り専用に落として警告を出し、遮断自体は止めない。

## 6. プライバシー

- 連携はブラウザ内部メッセージングのみ。外部通信を一切増やさない。
- 統計（遮断数・実績）はローカルのみ。テレメトリ送信なし。
- 連携APIはsender ID許可リスト照合が唯一の門。Webページからは到達不可。
  カスタムリストURL等の秘匿情報はAPI応答に含めない（現行仕様維持）。
- 例外・プリセット等のサイト別状態は本体ストアにのみ保存し、
  Sync対象にするかはSync設計側で決める（既定は同期しない）。

## 7. 実装状況（2026-12-27）

- ブートストラップ初回run 51743162570は失敗していた：上流履歴内の
  `.github/workflows/*` のためGITHUB_TOKENのpushが拒否された。
  orphan単一コミット＋workflowファイル除外に直して再実行し、
  run 52086822432が成功、`tieblock`ブランチとXPI artifact
  （tieblock-origin-firefox、約4.4MB）ができた。
- 除外されていた `.github/workflows/build.yml` はOAuth contents API
  （workflowスコープ）で `tieblock` ブランチへ追加済み。
  pushでBuild Tieblock Origin（run 52086929964）が成功し、
  XPI artifactを確認した。
- TieFox本体への同梱は暫定配線：build-windows.yml／build-macos.ymlに
  Tieblockを固定コミットからビルドして
  `distribution/extensions/tieblock-origin@seasea1010.github.io.xpi`
  へ置くステップを追加した（uBlock Origin同梱ステップは維持）。
  ただし§5の本命（built-in system add-on＋TieFox署名ルート）は未実装で、
  暫定XPIは未署名のためreleaseチャンネルでは自動インストールされず、
  distribution配置は削除も可能。「消せないが無効化できる」は未達。
- 実Firefox／実TieFoxでの起動・遮断・ポップアップ確認は未了。
