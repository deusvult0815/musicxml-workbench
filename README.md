# MusicXML 樂譜工作台（V1.2）

純前端、零外部依賴、免安裝 Python 的 MusicXML 樂譜處理工作台，與同網域的 **弦樂練琴室（`/score-reading/`）** 共用 IndexedDB 本機曲庫（`StringScoreVault_v1`），支援跨分頁即時同步與雙向直連跳轉。

## V1.2 新增功能
- **共用本機曲庫（`score-vault.js`）**：與 `/score-reading/` 共享 `StringScoreVault_v1`（`scores` 與獨立 `practice_prefs`），透過 `BroadcastChannel('string_score_vault_sync_v1')` 即時跨分頁同步。
- **雙向直連跳轉**：支援 `?openId=<id>` 自動載入曲庫樂譜；頂部提供「📚 從共用曲庫開啟」、「💾 覆蓋更新原曲（保留練琴室慢練設定）」、「💾 另存為新曲至曲庫」與「▶ 存入並送至練琴室試聽」。
- **加工分頁一鍵入庫**：合譜（`FullScore`）、截段（`Slice`）、業餘 Lite 簡化版（`Lite`）皆支援一鍵「存入共用曲庫並試聽」；拆譜支援「📚 批次存入共用曲庫」（`Part`）。

## 部署至 GitHub Pages
將本資料夾內的 7 支檔案覆蓋上傳至 `musicxml-workbench` Repo 根目錄（已帶 `?v=1.2.0` 防快取版本參數），commit 後即可生效。
