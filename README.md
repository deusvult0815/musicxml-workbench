# MusicXML 樂譜工作台（V1.1）

純前端、零外部依賴、免安裝 Python 的 MusicXML 樂譜處理工作台，專為搭配 GitHub Pages 與 AI 分段校正工作流設計。所有樂譜檔全程僅在本機瀏覽器記憶體中處理，不會上傳至任何伺服器。

## V1.1 升級亮點
- **修復 5 項 MusicXML 邊界 Bug**：
  1. 合譜時建立 `oldId -> newId` 樂器 ID 對應表並同步更新 `<note><instrument>`，MIDI Channel 自動跳過 Channel 10（打擊樂通道）。
  2. 全站統一以真實 `<measure number="...">` 定位小節，完整支援弱起小節 `m.0`。
  3. 完整處理多聲部 `<backup>` 與 `<forward>` 游標偏移，並改採分聲部 `prevMidiByVoice` 檢查大跳。
  4. 修正和弦音插入 `<pitch>` 的 XSD 順序、擴充 `find_note_at_beat(voice, chord_index)`、嚴格依 XSD 順序補插截段 `<attributes>`，以及多聲部／和弦級斷尾 `tie` 清理。
  5. Pyodide 每次執行改用全新隔離命名空間 `exec_ns`，杜絕前次變數或 `OUTPUT_XML` 殘留。
- **智慧繼承檔名與自訂存檔名**：內建 `deriveScoreBaseName()` 自動剝離樂器與版本後綴，頂部下載、合譜、拆譜（統一前綴／單部改名／ZIP 檔名）、截段與 Lite 版皆支援自動繼承與手動編輯。
- **新增 Tab 6 業餘樂團「Lite 簡化版」生成器**：支援四分／八分／二分音符骨幹格點、僅簡化快速音門檻、雙音取最高音、拍點休止符策略、前後文字對照預覽與強制拍數複驗。

## 部署至 GitHub Pages
將本資料夾內的 6 支檔案覆蓋上傳至 GitHub Repo 根目錄（已帶 `?v=1.1.0` 防快取版本參數），commit 後約 30–60 秒即自動生效。
