/* MusicXML 樂譜工作台 V1.2 — 原地舞台聚光燈說明模式 + 新手三步（獨立模組） */
(function (global) {
  'use strict';

  // =========================================================================
  // 1. 說明文案庫（白話、精簡、顏色語意標註）
  // =========================================================================
  const HELP_DOCS = {
    'brand': {
      cat: '頂部工作列',
      title: '樂譜工作台與版本',
      desc: '全程在你的瀏覽器本機處理 MusicXML，譜檔不會上傳至伺服器，並與同網域「弦樂練琴室」共用 IndexedDB 曲庫。'
    },
    'open-vault': {
      cat: '共用曲庫',
      title: '📚 共用曲庫',
      desc: '展開右側共用曲庫清單（與弦樂練琴室同步），可依曲名、檔名或標籤搜尋，直接載入編輯、送去練琴室試聽，或刪除不要的檔案。',
      bullets: [
        '<span class="c-blue">FullScore</span> 總譜 · <span class="c-green">Lite</span> 簡化版 · <span class="c-orange">Slice</span> 截段 · <span class="c-navy">Part</span> 分部譜。',
        '兩邊分頁同時開著時，曲庫變動會即時同步更新。'
      ]
    },
    'active-pill': {
      cat: '頂部工作列',
      title: '目前工作檔狀態',
      desc: '顯示目前載入的檔名、聲部數與小節範圍（若含弱起小節會標註 <code>m.0</code>）。',
      bullets: [
        '<span class="c-green">綠底且開頭有 📚</span>：代表這份譜與共用曲庫綁定，可直接按「覆蓋原曲」。',
        '若從電腦拖入全新本地檔，會自動解除舊曲庫綁定，避免誤覆蓋上一首曲子。'
      ]
    },
    'active-filename': {
      cat: '頂部工作列',
      title: '目前工作檔名（可隨時改名）',
      desc: '直接修改存檔與下載用的檔名，系統會自動過濾非法字元並補齊 <code>.musicxml</code> 副檔名。'
    },
    'vault-update': {
      cat: '共用曲庫',
      title: '💾 覆蓋原曲（保留練琴設定）',
      desc: '把剛修好的樂譜直接寫回共用曲庫原本的曲目 ID（只有從曲庫載入或已存過曲庫時才可按）。',
      bullets: [
        '因為保留原本的曲目 ID，你在<span class="c-green">弦樂練琴室</span>裡拉好的速度曲線、氣口與分部音量<span class="c-orange">完全不會被洗掉</span>。',
        '覆蓋後，若練琴室正開著這首譜，頂部會自動跳出提示條讓你一鍵重載。'
      ]
    },
    'vault-save-new': {
      cat: '共用曲庫',
      title: '💾 另存新曲',
      desc: '套用目前輸入框的檔名，在共用曲庫裡建立一筆全新的獨立曲目，並將工作台切換綁定到這筆新曲。'
    },
    'vault-save-play': {
      cat: '雙向直連',
      title: '▶ 存入並試聽',
      desc: '<span class="c-green">綠色一鍵試聽鈕</span>：若已綁定曲庫會先自動「覆蓋原曲」，否則自動「另存新曲」，接著立刻開啟或跳回「弦樂練琴室」分頁載入這份譜讓你拉琴試聽。'
    },
    'undo': {
      cat: '頂部工作列',
      title: '↶ 復原上一步',
      desc: '退回上一次修改前的樂譜狀態（最多保留 20 步歷史紀錄），跑完 Python 腳本、截段或 Lite 簡化不滿意都能一鍵退回。'
    },
    'download-current': {
      cat: '頂部工作列',
      title: '⬇ 下載 .musicxml',
      desc: '<span class="c-orange">橘色下載鈕</span>：以目前輸入框的檔名將樂譜匯出到電腦，方便丟進 MuseScore 排版或傳給團員。'
    },
    'main-dropzone': {
      cat: '載入樂譜',
      title: '主工作檔拖曳區',
      desc: '把電腦裡的 <code>.musicxml</code>、<code>.mxl</code>（壓縮樂譜）或 <code>.xml</code> 直接拖進來，或點一下選檔。',
      bullets: [
        '內建純前端 <code>.mxl</code> 解壓縮，免先轉檔。',
        '載入後六個分頁會共用這份工作檔，且會自動清除前一次的曲庫 ID 綁定防誤覆蓋。'
      ]
    },
    'tabs-nav': {
      cat: '六大加工分頁',
      title: '功能分頁切換列',
      desc: '在說明模式下點任意分頁鈕，除了會顯示該分頁介紹，<span class="c-blue">畫面也會同步切進該分頁</span>，讓你接著點裡面的每個按鈕看說明。'
    },
    'tab-btn-audit': {
      cat: '分頁 1',
      title: '1. 自動體檢與分段摘要',
      desc: '1 秒掃出拍數異常、超出樂器音域、異常大跳與低音提琴移調缺漏；並匯出精簡文字索引表給 Gemini 對照原譜圖片抓錯。'
    },
    'tab-btn-python': {
      cat: '分頁 2',
      title: '2. Python 腳本編輯',
      desc: '瀏覽器內建 Python 隔離沙盒（Pyodide），免安裝 Python、免開終端機，直接貼上 Gemini 產出的 Patch JSON 或內建範本就能無損改譜。'
    },
    'tab-btn-merge': {
      cat: '分頁 3',
      title: '3. 分譜合成總譜',
      desc: '把多份單部樂譜無損合成一份多聲部總譜，自動建立樂器 ID 對應表並跳過 GM 打擊樂 Channel 10，存檔自動加上 <span class="c-blue">FullScore</span> 標籤。'
    },
    'tab-btn-split': {
      cat: '分頁 4',
      title: '4. 總譜拆成分部譜',
      desc: '將多聲部總譜拆出獨立分譜，自動從第一聲部補齊速度、排練記號與反覆線，支援批次存入共用曲庫（<span class="c-navy">Part</span>）或一鍵 ZIP 打包。'
    },
    'tab-btn-slice': {
      cat: '分頁 5',
      title: '5. 截取特定小節',
      desc: '從長總譜切出指定小節區間成為獨立樂譜檔（自動補齊譜號／調號／拍號／速度並清掉斷裂連結線），方便局部慢練或丟給練琴室。'
    },
    'tab-btn-lite': {
      cat: '分頁 6',
      title: '6. 業餘 Lite 簡化版',
      desc: '把密集的 16 分／8 分音群自動簡化為穩定拍點骨幹音（例如每拍 1 顆四分音符），保留長音、強弱表情與小節結構，讓業餘團員輕鬆跟上。'
    },
    // Tab 1 controls
    'audit-stats': {
      cat: '分頁 1 · 自動體檢',
      title: '全譜體檢數據與異常清單',
      desc: '載入或每次改譜後自動掃描：支援弱起小節 <code>m.0</code>、多聲部 <code>backup/forward</code> 游標與分聲部大跳偵測。',
      bullets: [
        '<span class="c-red">錯誤</span>：各聲部小節數不一致或小節拍數不符拍號（需優先修）。',
        '<span class="c-orange">警告</span>：超出常見樂器音域或低音提琴少移調標籤。',
        '<span class="c-blue">提醒</span>：單聲部相鄰音大跳超過 19 半音（疑似 OMR 八度誤判）。'
      ]
    },
    'summary-range': {
      cat: '分頁 1 · 分段摘要',
      title: '分段區間與聲部篩選',
      desc: '設定要匯出給 AI 核對的小節起迄點與聲部。建議單分部譜一次抓 <b>8–16 小節</b>、五部總譜一次抓 <b>4–8 小節</b>，核對最精準。'
    },
    'summary-copy': {
      cat: '分頁 1 · 分段摘要',
      title: '📋 複製給 Gemini 核對（含提示詞）',
      desc: '<span class="c-orange">橘色一鍵複製鈕</span>：自動附上標準校譜提示詞與目前區間的文字索引表，貼到 Gemini 並附上原譜截圖，AI 就會直接回傳可執行的 Patch JSON。'
    },
    'summary-out': {
      cat: '分頁 1 · 分段摘要',
      title: '精簡文字索引輸出區',
      desc: '以「小節 → @拍點:音高/時值(弓法/指法/圓滑線)」格式呈現，與原譜小節號（含 <code>m.0</code>）及 Python Patch 完全對齊。'
    },
    // Tab 2 controls
    'py-load': {
      cat: '分頁 2 · Python 編輯',
      title: '⚡ 預先載入 Python 引擎',
      desc: '首次使用時從 CDN 載入瀏覽器端 Python（Pyodide，約 5–10 秒），之後整個分頁期間秒速執行；直接按「執行腳本」也會自動載入。'
    },
    'py-run': {
      cat: '分頁 2 · Python 編輯',
      title: '▶ 執行腳本並更新工作檔',
      desc: '<span class="c-orange">橘色執行鈕</span>：在全新隔離沙盒中跑下方程式碼，跑完自動把結果寫回工作台並立刻重跑拍數體檢；不滿意可隨時按頂部「↶ 復原」。',
      keys: ['Ctrl + Enter / Cmd + Enter']
    },
    'py-template': {
      cat: '分頁 2 · Python 編輯',
      title: '內建 6 套弦樂修改範本',
      desc: '免從頭寫程式：內建套用 Gemini Patch JSON、清除寫死座標交給 MuseScore 自動排版、補齊低音提琴移調、跨聲部同步強弱、區間移八度與標記統計掃描。'
    },
    'py-editor': {
      cat: '分頁 2 · Python 編輯',
      title: 'Python 程式碼編輯區',
      desc: '可直接使用內建變數 <code>root</code>（MusicXML 根節點）與函式 <code>apply_patch_list(root, PATCHES)</code>、<code>find_note_at_beat(..., voice, chord_index)</code>。支援 Tab 縮排與快速鍵執行。',
      keys: ['Tab 縮排', 'Ctrl / Cmd + Enter 執行']
    },
    'py-console': {
      cat: '分頁 2 · Python 編輯',
      title: '執行日誌與自動拍數複驗',
      desc: '顯示腳本的 <code>print()</code> 訊息、錯誤追蹤，以及修改後的總聲部數、音符數與硬性拍數錯誤數。'
    },
    // Tab 3 controls
    'merge-dropzone': {
      cat: '分頁 3 · 分譜合成總譜',
      title: '批次拖入多份分部譜',
      desc: '一次選取或分次補拖多份 <code>.musicxml</code> / <code>.mxl</code> 分譜；排在第 1 順位（P1）的檔案會自動作為全局骨架與預設檔名主幹來源。'
    },
    'merge-options': {
      cat: '分頁 3 · 分譜合成總譜',
      title: '總譜檔名、曲名與大括號設定',
      desc: '檔名自動剝離 P1 的樂器後綴並加上 <code>_FullScore</code>；勾選「大括號」會在總譜左側加上標準弦樂合奏 Bracket。'
    },
    'merge-list': {
      cat: '分頁 3 · 分譜合成總譜',
      title: '聲部排序與樂器名稱清單',
      desc: '可用右側 <code>↑ / ↓</code> 調整總譜由上而下的排列順序（通常為 Vln.1 → Vln.2 → Vla. → Vc. → Cb.），並直接修改各聲部顯示全名與簡稱。'
    },
    'merge-actions': {
      cat: '分頁 3 · 分譜合成總譜',
      title: '合譜輸出方式',
      desc: '可選擇「載入到工作台」繼續修譜、<span class="c-green">「存入共用曲庫並試聽」</span>（自動標註 <code>FullScore</code> 並直開練琴室），或直接下載總譜檔。'
    },
    // Tab 4 controls
    'split-options': {
      cat: '分頁 4 · 總譜拆成分部譜',
      title: '統一前綴、ZIP 檔名與全局記號補齊',
      desc: '修改「分譜統一前綴」會自動同步更新所有未手動改名的聲部列；勾選「自動補齊全局記號」會把 P1 的速度、排練記號與反覆線一併複製到各分譜。'
    },
    'split-list': {
      cat: '分頁 4 · 總譜拆成分部譜',
      title: '分部清單與單部改名',
      desc: '可勾選要匯出的聲部、逐列自訂輸出檔名，或點擊右側「⬇ 單獨下載」只抓單一樂器分譜。'
    },
    'split-actions': {
      cat: '分頁 4 · 總譜拆成分部譜',
      title: '批次入庫與 ZIP 打包',
      desc: '<span class="c-green">「📚 批次存入共用曲庫」</span>會把勾選的分譜逐一寫入曲庫並加上 <code>Part</code> 標籤；<span class="c-orange">「📦 ZIP 打包」</span>則一次打包下載方便分發給團員。'
    },
    // Tab 5 controls
    'slice-options': {
      cat: '分頁 5 · 截取特定小節',
      title: '截段起迄小節、檔名與編號',
      desc: '輸入想切出的起始與結束小節（支援弱起 <code>m.0</code>），並可勾選是否「重新從第 1 小節編號」以及保留哪些聲部；首尾斷裂的連結線會自動清理乾淨。'
    },
    'slice-actions': {
      cat: '分頁 5 · 截取特定小節',
      title: '截段輸出方式',
      desc: '支援載入工作台、<span class="c-green">「存入共用曲庫並試聽」</span>（自動標註 <code>Slice</code> 並跳轉練琴室），或直接下載獨立片段。'
    },
    // Tab 6 controls
    'lite-options': {
      cat: '分頁 6 · 業餘 Lite 簡化版',
      title: 'Lite 簡化規則設定',
      desc: '依團員程度選擇簡化強度，完整保留長音、強弱表情與小節結構。',
      bullets: [
        '<b>每拍 1 音（四分音符骨幹）</b>：推薦給業餘弦樂團，快速 16 分音群直接轉成穩定拍點主幹音。',
        '<b>每半拍 1 音（八分音符骨幹）</b>：專門把 16 分／32 分音群降為好拉的八分音符。',
        '<b>雙音簡化為單音</b>：自動保留最高音主旋律，免除雙音音準壓力。',
        '<b>僅簡化快速音</b>：長音、二分／全音符與純休止符原樣不動。'
      ]
    },
    'lite-range': {
      cat: '分頁 6 · 業餘 Lite 簡化版',
      title: '簡化範圍與套用聲部',
      desc: '可以只針對最難的幾小節或特定聲部（例如只簡化第一小提琴的快速華彩段）做 Lite 簡化，未勾選聲部完全維持原譜。'
    },
    'lite-actions': {
      cat: '分頁 6 · 業餘 Lite 簡化版',
      title: '預覽對照與輸出 Lite 版',
      desc: '先按「🔍 預覽簡化前後對照」看音符精簡幅度與 0 錯誤拍數複驗，滿意後按<span class="c-green">「💾 存入共用曲庫並試聽」</span>（自動標註 <code>Lite</code>）馬上到練琴室試聽效果。'
    },
    // Vault Drawer
    'vault-drawer': {
      cat: '共用曲庫抽屜',
      title: '共用本機曲庫管理',
      desc: '顯示目前裝置裡所有存在 <code>StringPracticeStudioDB_v1</code> 的樂譜與總佔用容量，點「📂 載入編輯」回工作台、點「▶ 送至練琴室」直接開琴房。'
    }
  };

  // =========================================================================
  // 2. Selector Resolver
  // =========================================================================
  const SELECTOR_MAP = [
    ['.brand-area', 'brand'],
    ['#btn-open-vault', 'open-vault'],
    ['#btn-dropzone-vault', 'open-vault'],
    ['#pill-active-file', 'active-pill'],
    ['.save-name-group', 'active-filename'],
    ['#inp-active-filename', 'active-filename'],
    ['#btn-vault-update', 'vault-update'],
    ['#btn-vault-save-new', 'vault-save-new'],
    ['#btn-vault-save-and-play', 'vault-save-play'],
    ['#btn-undo', 'undo'],
    ['#btn-download-current', 'download-current'],
    ['#main-dropzone', 'main-dropzone'],
    ['button.tab-btn[data-tab="tab-audit"]', 'tab-btn-audit'],
    ['button.tab-btn[data-tab="tab-python"]', 'tab-btn-python'],
    ['button.tab-btn[data-tab="tab-merge"]', 'tab-btn-merge'],
    ['button.tab-btn[data-tab="tab-split"]', 'tab-btn-split'],
    ['button.tab-btn[data-tab="tab-slice"]', 'tab-btn-slice'],
    ['button.tab-btn[data-tab="tab-lite"]', 'tab-btn-lite'],
    ['nav.tabs', 'tabs-nav'],
    // Tab 1
    ['#btn-rerun-audit', 'audit-stats'],
    ['#tab-audit .stats-row', 'audit-stats'],
    ['#audit-result-wrap', 'audit-stats'],
    ['#btn-copy-prompt', 'summary-copy'],
    ['#btn-prev-chunk', 'summary-range'],
    ['#btn-next-chunk', 'summary-range'],
    ['#btn-gen-summary', 'summary-range'],
    ['#sum-part-chips', 'summary-range'],
    ['#tab-audit .toolbar', 'summary-range'],
    ['#txt-summary-out', 'summary-out'],
    // Tab 2
    ['#btn-load-pyodide', 'py-load'],
    ['#btn-run-py', 'py-run'],
    ['#tab-python .py-status-bar', 'py-load'],
    ['#sel-py-template', 'py-template'],
    ['#btn-apply-template', 'py-template'],
    ['#tab-python .toolbar', 'py-template'],
    ['#txt-py-code', 'py-editor'],
    ['#pre-py-console', 'py-console'],
    // Tab 3
    ['#btn-clear-merge', 'merge-actions'],
    ['#btn-do-merge-load', 'merge-actions'],
    ['#btn-do-merge-vault', 'merge-actions'],
    ['#btn-do-merge-dl', 'merge-actions'],
    ['#merge-dropzone', 'merge-dropzone'],
    ['#tab-merge .toolbar', 'merge-options'],
    ['#merge-list-wrap', 'merge-list'],
    // Tab 4
    ['#btn-split-vault', 'split-actions'],
    ['#btn-split-zip', 'split-actions'],
    ['#tab-split .toolbar', 'split-options'],
    ['#split-list-wrap', 'split-list'],
    // Tab 5
    ['#btn-slice-load', 'slice-actions'],
    ['#btn-slice-vault', 'slice-actions'],
    ['#btn-slice-dl', 'slice-actions'],
    ['#tab-slice .toolbar', 'slice-options'],
    ['#slice-part-chips', 'slice-options'],
    // Tab 6
    ['#btn-lite-preview', 'lite-actions'],
    ['#btn-lite-load', 'lite-actions'],
    ['#btn-lite-vault', 'lite-actions'],
    ['#btn-lite-dl', 'lite-actions'],
    ['#tab-lite .option-box', 'lite-options'],
    ['#tab-lite .toolbar', 'lite-range'],
    ['#lite-part-chips', 'lite-range'],
    ['#lite-stats-bar', 'lite-actions'],
    ['#lite-preview-grid', 'lite-actions'],
    // Vault Drawer
    ['#vault-drawer', 'vault-drawer']
  ];

  function resolveHelpTarget(rawNode) {
    if (!rawNode || rawNode.nodeType !== 1) return null;
    for (let i = 0; i < SELECTOR_MAP.length; i++) {
      const [sel, key] = SELECTOR_MAP[i];
      const matched = rawNode.closest(sel);
      if (matched) return { el: matched, key };
    }
    return null;
  }

  function activateTabPanel(tabId) {
    if (!tabId) return;
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tabId));
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('active', p.id === tabId));
  }

  // =========================================================================
  // 3. Stage Spotlight Curtain Controller
  // =========================================================================
  const helpState = {
    active: false,
    activeEl: null,
    hoverEl: null,
    rafPending: false
  };

  let els = {};

  function setMaskRect(rectEl, domEl, pad) {
    if (!rectEl) return;
    if (!domEl || !domEl.isConnected) {
      rectEl.setAttribute('width', '0');
      rectEl.setAttribute('height', '0');
      return;
    }
    const r = domEl.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) {
      rectEl.setAttribute('width', '0');
      rectEl.setAttribute('height', '0');
      return;
    }
    const p = pad || 5;
    rectEl.setAttribute('x', String(Math.max(0, r.left - p)));
    rectEl.setAttribute('y', String(Math.max(0, r.top - p)));
    rectEl.setAttribute('width', String(r.width + p * 2));
    rectEl.setAttribute('height', String(r.height + p * 2));
    rectEl.setAttribute('rx', String(Math.min(12, Math.max(6, Math.round(r.height * 0.22)))));
  }

  function updateStageLights() {
    helpState.rafPending = false;
    if (!helpState.active) return;

    setMaskRect(els.spotExit, els.btnHelpMode, 4);
    setMaskRect(els.ringExit, els.btnHelpMode, 4);

    if (helpState.activeEl) {
      setMaskRect(els.spotActive, helpState.activeEl, 6);
      setMaskRect(els.ringActive, helpState.activeEl, 6);
    } else {
      setMaskRect(els.spotActive, null, 0);
      setMaskRect(els.ringActive, null, 0);
    }

    if (helpState.hoverEl && helpState.hoverEl !== helpState.activeEl && helpState.hoverEl !== els.btnHelpMode) {
      setMaskRect(els.spotHover, helpState.hoverEl, 5);
    } else {
      setMaskRect(els.spotHover, null, 0);
    }
  }

  function scheduleLightSync() {
    if (!helpState.active || helpState.rafPending) return;
    helpState.rafPending = true;
    requestAnimationFrame(updateStageLights);
  }

  // =========================================================================
  // 4. Popover & Onboarding Card Positioning
  // =========================================================================
  function positionPopoverNear(el) {
    const pop = els.popover;
    if (global.innerWidth <= 767) {
      pop.style.left = '';
      pop.style.top = '';
      pop.style.width = '';
      return;
    }
    const rect = el.getBoundingClientRect();
    const vw = global.innerWidth;
    const vh = global.innerHeight;
    const pw = Math.min(350, vw - 24);
    pop.style.width = pw + 'px';

    pop.style.visibility = 'hidden';
    pop.classList.remove('hidden');
    const ph = pop.offsetHeight;

    const margin = 12;
    if (rect.width <= 0 || rect.height <= 0) {
      pop.style.left = Math.round((vw - pw) * 0.5) + 'px';
      pop.style.top = Math.round(Math.max(margin, (vh - ph) * 0.42)) + 'px';
      pop.style.visibility = 'visible';
      return;
    }

    let top = rect.bottom + 14;
    let left = rect.left + (rect.width - pw) * 0.5;

    if (top + ph > vh - margin) {
      const above = rect.top - ph - 14;
      if (above >= margin) {
        top = above;
      } else if (rect.right + pw + 16 < vw - margin) {
        left = rect.right + 14;
        top = Math.max(margin, Math.min(vh - ph - margin, rect.top));
      } else if (rect.left - pw - 16 > margin) {
        left = rect.left - pw - 14;
        top = Math.max(margin, Math.min(vh - ph - margin, rect.top));
      } else {
        top = Math.max(margin, (vh - ph) * 0.5);
      }
    }

    left = Math.max(margin, Math.min(vw - pw - margin, left));
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
    pop.style.visibility = 'visible';
  }

  function closePopover() {
    helpState.activeEl = null;
    els.popover.classList.add('hidden');
    scheduleLightSync();
  }

  function showHelpFor(el, key) {
    const doc = HELP_DOCS[key];
    if (!doc || !el) return;

    hideOnboardingCard(true);

    // If user clicked a tab button while in Help Mode, switch that tab open so its inner controls are ready to inspect!
    if (el.matches('button.tab-btn') && el.dataset.tab) {
      activateTabPanel(el.dataset.tab);
    }

    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.bottom > global.innerHeight) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    helpState.activeEl = el;
    els.mpCat.textContent = doc.cat;
    els.mpTitle.innerHTML = doc.title;
    els.mpDesc.innerHTML = doc.desc;

    if (doc.bullets && doc.bullets.length) {
      els.mpList.innerHTML = doc.bullets.map(b => '<li>' + b + '</li>').join('');
      els.mpList.classList.remove('hidden');
    } else {
      els.mpList.innerHTML = '';
      els.mpList.classList.add('hidden');
    }

    if (doc.keys && doc.keys.length) {
      els.mpKeys.innerHTML = '<span>快捷鍵：</span>' + doc.keys.map(k => '<span class="mp-kbd">' + k + '</span>').join('');
      els.mpKeys.classList.remove('hidden');
    } else {
      els.mpKeys.classList.add('hidden');
    }

    els.popover.classList.remove('hidden');
    positionPopoverNear(el);
    scheduleLightSync();
  }

  function showOnboardingCard() {
    closePopover();
    els.onboarding.classList.remove('hidden');
    els.floatingDock.classList.add('hidden');
  }

  function hideOnboardingCard(showDock) {
    els.onboarding.classList.add('hidden');
    if (helpState.active && showDock) {
      els.floatingDock.classList.remove('hidden');
    }
  }

  // =========================================================================
  // 5. Enter / Exit Help Mode
  // =========================================================================
  function enterHelpMode() {
    if (helpState.active) return;
    helpState.active = true;
    helpState.activeEl = null;
    helpState.hoverEl = null;

    document.body.classList.add('help-mode');
    els.btnHelpMode.classList.add('active');
    els.btnHelpMode.setAttribute('aria-pressed', 'true');
    els.helpBtnTxt.textContent = '離開說明';

    els.curtain.classList.remove('hidden');
    showOnboardingCard();
    scheduleLightSync();
  }

  function exitHelpMode() {
    if (!helpState.active) return;
    helpState.active = false;
    helpState.activeEl = null;
    helpState.hoverEl = null;

    document.body.classList.remove('help-mode');
    els.btnHelpMode.classList.remove('active');
    els.btnHelpMode.setAttribute('aria-pressed', 'false');
    els.helpBtnTxt.textContent = '使用說明';

    els.curtain.classList.add('hidden');
    els.popover.classList.add('hidden');
    els.onboarding.classList.add('hidden');
    els.floatingDock.classList.add('hidden');
  }

  function toggleHelpMode() {
    if (helpState.active) exitHelpMode();
    else enterHelpMode();
  }

  // =========================================================================
  // 6. Event Interception & Step Pointers
  // =========================================================================
  function isHelpChrome(node) {
    if (!node || node.nodeType !== 1) return false;
    return !!(
      node.closest('#btn-help-mode') ||
      node.closest('#help-popover') ||
      node.closest('#help-onboarding') ||
      node.closest('#help-floating-dock')
    );
  }

  function bindHelpEvents() {
    els.btnHelpMode.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      els.btnHelpMode.blur();
      toggleHelpMode();
    });

    els.mpClose.addEventListener('click', closePopover);
    els.btnOnboardExplore.addEventListener('click', () => hideOnboardingCard(true));
    els.btnOnboardExit.addEventListener('click', exitHelpMode);
    els.btnDockOnboard.addEventListener('click', showOnboardingCard);
    els.btnDockExit.addEventListener('click', exitHelpMode);

    // Beginner 3-Step "打燈看位置" buttons
    els.onboarding.querySelectorAll('[data-guide-target]').forEach(btn => {
      btn.addEventListener('click', () => {
        const tabId = btn.getAttribute('data-guide-tab');
        if (tabId) activateTabPanel(tabId);
        const sel = btn.getAttribute('data-guide-target');
        const key = btn.getAttribute('data-guide-key');
        const target = document.querySelector(sel);
        if (target && key) {
          showHelpFor(target, key);
        }
      });
    });

    // Capture-phase interception while Help Mode is active
    document.addEventListener('pointerdown', e => {
      if (!helpState.active || isHelpChrome(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
    }, true);

    document.addEventListener('mousedown', e => {
      if (!helpState.active || isHelpChrome(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
    }, true);

    document.addEventListener('click', e => {
      if (!helpState.active || isHelpChrome(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      const found = resolveHelpTarget(e.target);
      if (found) {
        showHelpFor(found.el, found.key);
      } else {
        closePopover();
        if (els.onboarding.classList.contains('hidden')) {
          els.floatingDock.classList.remove('hidden');
        }
      }
    }, true);

    document.addEventListener('mousemove', e => {
      if (!helpState.active) return;
      if (isHelpChrome(e.target)) {
        if (helpState.hoverEl) {
          helpState.hoverEl = null;
          scheduleLightSync();
        }
        return;
      }
      const found = resolveHelpTarget(e.target);
      const nextEl = found ? found.el : null;
      if (nextEl !== helpState.hoverEl) {
        helpState.hoverEl = nextEl;
        scheduleLightSync();
      }
    }, { passive: true });

    document.addEventListener('keydown', e => {
      if (!helpState.active) return;
      if (e.code === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!els.popover.classList.contains('hidden')) {
          closePopover();
        } else {
          exitHelpMode();
        }
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    }, true);

    global.addEventListener('scroll', () => {
      if (!helpState.active) return;
      scheduleLightSync();
      if (helpState.activeEl && !els.popover.classList.contains('hidden')) {
        positionPopoverNear(helpState.activeEl);
      }
    }, { passive: true });

    global.addEventListener('resize', () => {
      if (!helpState.active) return;
      scheduleLightSync();
      if (helpState.activeEl && !els.popover.classList.contains('hidden')) {
        positionPopoverNear(helpState.activeEl);
      }
    });
  }

  function initHelpGuide() {
    const $ = id => document.getElementById(id);
    els = {
      btnHelpMode: $('btn-help-mode'),
      helpBtnTxt: $('help-btn-txt'),
      curtain: $('help-stage-curtain'),
      spotExit: $('help-spot-exit'),
      spotHover: $('help-spot-hover'),
      spotActive: $('help-spot-active'),
      ringExit: $('help-ring-exit'),
      ringActive: $('help-ring-active'),
      popover: $('help-popover'),
      mpCat: $('mp-cat'),
      mpTitle: $('mp-title'),
      mpDesc: $('mp-desc'),
      mpList: $('mp-list'),
      mpKeys: $('mp-keys'),
      mpClose: $('mp-close'),
      onboarding: $('help-onboarding'),
      btnOnboardExplore: $('btn-onboard-explore'),
      btnOnboardExit: $('btn-onboard-exit'),
      floatingDock: $('help-floating-dock'),
      btnDockOnboard: $('btn-dock-onboard'),
      btnDockExit: $('btn-dock-exit')
    };
    if (!els.btnHelpMode || !els.curtain) return;
    bindHelpEvents();
  }

  global.WorkbenchHelpGuide = {
    isActive: () => helpState.active,
    enter: enterHelpMode,
    exit: exitHelpMode,
    toggle: toggleHelpMode
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initHelpGuide);
  } else {
    initHelpGuide();
  }
})(window);
