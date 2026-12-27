# Tieblock Origin

TieFoxブラウザ標準搭載のブロッカー。uBlock Originのフォークで、
Firefox（Manifest V2）向けに移植したもの。単体でもFirefoxへ
インストールできる。

**uBlock Origin本家およびRaymond Hill氏とは無関係です。**
ブロッカー本体の功績はすべて本家にあります。本フォークは
下記の追加機能だけを足したものです。

- ベース：uBlock Origin dev 1.77.5.101（upstream `eceb1ec`）
- Tieblock版：**1.77.5.1103**
- gecko ID：`tieblock-origin@seasea1010.github.io`
- ライセンス：GPLv3（`LICENSE.txt`、本家と同じ）
- 企画・指示：seasea1010／実装・移植作業の大部分はAI（Muse）の全面的な支援

## 追加機能（詳細は TIEBLOCK.md）

1. **サイト別プリセット＋10分一時停止**（厳しめ／普通／オフ、
   サブドメイン継承、バックアップ／復元に含まれる）
2. **日本／YouTube強化**（AdGuard JapaneseとAnnoyances既定ON、
   同梱YouTube保険リスト、quick fixes系は最大4時間で再取得）
3. **フィルタ更新失敗通知**（失敗を成功扱いせず要約通知）
4. **TieFox連携API**（同伴built-in拡張からのみ、sender ID照合。
   hello／getState／toggleTrustedSite／pauseSite／setPreset／
   updateFilters／getStats）。TieFoxとの深連携システム設計は
   `docs/TIEFOX-INTEGRATION.md`。

## ビルド

```sh
make firefox        # dist/build/tieblock.firefox.xpi
node tools/test-seasea-fork.mjs     # 純ロジックの自己テスト
python3 tools/validate-tieblock.py  # manifest・参照・ブランド静的検証
```

## 更新

- TieFox同梱時はブラウザ更新と一緒に上がる（`docs/TIEFOX-INTEGRATION.md`）。
- 単体配布時はAMO unlisted署名＋
  `https://tiefox.pages.dev/tieblock/updates.json` 経由の自動更新。

## 出典

`NOTICE.md` を参照。フィルタリストは各リストのライセンスに従う。
