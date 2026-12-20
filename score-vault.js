/* 共用本機曲庫模組 score-vault.js v1.1.0
 * 統一使用 StringPracticeStudioDB_v1（保留弦樂練琴室既有曲庫，並自動匯入舊 StringScoreVault_v1 資料）
 * 完整相容 /score-reading/ 與 /musicxml-workbench/ 雙方 API、.mxl 解壓、跨分頁同步與雙向跳轉
 */
(function (global) {
  'use strict';

  const DB_NAME = 'StringPracticeStudioDB_v1';
  const DB_VERSION = 2;
  const LEGACY_VAULT_DB = 'StringScoreVault_v1';
  const STORE_SCORES = 'scores';
  const STORE_PREFS = 'practice_prefs';
  const CHANNEL_NAME = 'string_score_vault_sync_v1';
  const STORAGE_PING_KEY = '__string_score_vault_ping_v1__';
  const MIGRATION_FLAG_KEY = '__sps_vault_migrated_v1__';

  let dbPromise = null;
  let migrationPromise = null;
  let bc = null;
  const listeners = new Set();
  const memFallback = new Map();

  // =========================================================================
  // 1. Cross-Tab Sync (BroadcastChannel + localStorage fallback)
  // =========================================================================
  function getBroadcastChannel() {
    if (bc) return bc;
    if (typeof global.BroadcastChannel === 'function') {
      try {
        bc = new global.BroadcastChannel(CHANNEL_NAME);
        bc.onmessage = function (ev) {
          if (ev && ev.data && ev.data.type === 'vault_changed') {
            emitLocalListeners(ev.data);
          }
        };
      } catch (_) {
        bc = null;
      }
    }
    return bc;
  }

  if (typeof global.addEventListener === 'function') {
    global.addEventListener('storage', function (ev) {
      if (ev.key === STORAGE_PING_KEY && ev.newValue) {
        try {
          const msg = JSON.parse(ev.newValue);
          if (msg && msg.type === 'vault_changed') {
            emitLocalListeners(msg);
          }
        } catch (_) {}
      }
    });
  }

  function emitLocalListeners(payload) {
    listeners.forEach(fn => {
      try { fn(payload); } catch (err) { console.error('[ScoreVault] listener error:', err); }
    });
  }

  function broadcastChange(action, scoreId, title, fromApp) {
    const payload = {
      type: 'vault_changed',
      action: action || 'update',
      scoreId: scoreId || '',
      title: title || '',
      fromApp: fromApp || 'unknown',
      ts: Date.now()
    };
    const ch = getBroadcastChannel();
    if (ch) {
      try { ch.postMessage(payload); } catch (_) {}
    } else {
      try {
        global.localStorage.setItem(STORAGE_PING_KEY, JSON.stringify(payload));
      } catch (_) {}
    }
    emitLocalListeners(payload);
  }

  // =========================================================================
  // 2. Native Zero-Dependency .mxl (ZIP) Extractor
  // =========================================================================
  async function inflateRaw(uint8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('此瀏覽器不支援原生 .mxl 解壓縮，請在 MuseScore 匯出「未壓縮 .musicxml」檔。');
    }
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(uint8);
    writer.close();
    const resp = new Response(ds.readable);
    const buf = await resp.arrayBuffer();
    return new Uint8Array(buf);
  }

  async function extractXmlFromMxl(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const view = new DataView(arrayBuffer);
    let eocdOffset = -1;
    const minOff = Math.max(0, bytes.length - 65558);
    for (let i = bytes.length - 22; i >= minOff; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset < 0) {
      throw new Error('檔案不是有效的 .mxl 壓縮樂譜。');
    }

    const totalEntries = view.getUint16(eocdOffset + 10, true);
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    const dec = new TextDecoder('utf-8');
    const entries = new Map();

    let ptr = cdOffset;
    for (let i = 0; i < totalEntries; i++) {
      if (view.getUint32(ptr, true) !== 0x02014b50) break;
      const method = view.getUint16(ptr + 10, true);
      const compSize = view.getUint32(ptr + 20, true);
      const nameLen = view.getUint16(ptr + 28, true);
      const extraLen = view.getUint16(ptr + 30, true);
      const commentLen = view.getUint16(ptr + 32, true);
      const localHeaderOff = view.getUint32(ptr + 42, true);
      const name = dec.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
      entries.set(name, { name, method, compSize, localHeaderOff });
      ptr += 46 + nameLen + extraLen + commentLen;
    }

    async function readEntryText(entry) {
      const lh = entry.localHeaderOff;
      if (view.getUint32(lh, true) !== 0x04034b50) {
        throw new Error('ZIP 本地標頭損毀：' + entry.name);
      }
      const lNameLen = view.getUint16(lh + 26, true);
      const lExtraLen = view.getUint16(lh + 28, true);
      const dataStart = lh + 30 + lNameLen + lExtraLen;
      const compData = bytes.subarray(dataStart, dataStart + entry.compSize);
      let raw;
      if (entry.method === 0) raw = compData;
      else if (entry.method === 8) raw = await inflateRaw(compData);
      else throw new Error('不支援的 ZIP 壓縮格式：' + entry.method);
      return dec.decode(raw);
    }

    let targetPath = null;
    if (entries.has('META-INF/container.xml')) {
      const containerXml = await readEntryText(entries.get('META-INF/container.xml'));
      const m = containerXml.match(/full-path\s*=\s*["']([^"']+)["']/);
      const rawCand = m ? m[1].replace(/^\.\//, '') : '';
      let decCand = rawCand;
      try { decCand = decodeURIComponent(rawCand); } catch (_) {}
      if (rawCand && entries.has(rawCand)) targetPath = rawCand;
      else if (decCand && entries.has(decCand)) targetPath = decCand;
    }
    if (!targetPath) {
      for (const name of entries.keys()) {
        if (!name.startsWith('META-INF/') && /\.(musicxml|xml)$/i.test(name)) {
          targetPath = name;
          break;
        }
      }
    }
    if (!targetPath) {
      throw new Error('.mxl 壓縮檔中找不到樂譜 XML 檔案。');
    }
    return await readEntryText(entries.get(targetPath));
  }

  // =========================================================================
  // 3. IndexedDB Opening & One-Time Legacy Migration (StringScoreVault_v1 -> StringPracticeStudioDB_v1)
  // =========================================================================
  function openMainDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!global.indexedDB) {
        reject(new Error('此瀏覽器不支援 IndexedDB，無法啟用共用曲庫。'));
        return;
      }
      const req = global.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function (ev) {
        const db = ev.target.result;
        if (!db.objectStoreNames.contains(STORE_SCORES)) {
          db.createObjectStore(STORE_SCORES, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_PREFS)) {
          db.createObjectStore(STORE_PREFS, { keyPath: 'scoreId' });
        }
      };
      req.onsuccess = function (ev) {
        const db = ev.target.result;
        db.onversionchange = function () {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = function (ev) {
        dbPromise = null;
        reject(ev.target.error || new Error('開啟 ' + DB_NAME + ' 失敗'));
      };
    });
    return dbPromise;
  }

  async function migrateLegacyVaultIfNeeded(mainDb) {
    if (migrationPromise) return migrationPromise;
    migrationPromise = (async () => {
      try {
        if (global.localStorage && global.localStorage.getItem(MIGRATION_FLAG_KEY) === '1') {
          return;
        }
        if (!global.indexedDB) return;

        // If browser supports indexedDB.databases(), skip opening legacy DB if it doesn't exist
        if (typeof global.indexedDB.databases === 'function') {
          const dbs = await global.indexedDB.databases();
          const hasLegacy = dbs && dbs.some(d => d && d.name === LEGACY_VAULT_DB);
          if (!hasLegacy) {
            try { global.localStorage.setItem(MIGRATION_FLAG_KEY, '1'); } catch (_) {}
            return;
          }
        }

        const legacyDb = await new Promise(resolve => {
          try {
            const req = global.indexedDB.open(LEGACY_VAULT_DB);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
          } catch (_) { resolve(null); }
        });

        if (!legacyDb) return;
        try {
          if (legacyDb.objectStoreNames.contains(STORE_SCORES)) {
            const legacyRows = await new Promise(resolve => {
              try {
                const tx = legacyDb.transaction(STORE_SCORES, 'readonly');
                const req = tx.objectStore(STORE_SCORES).getAll();
                req.onsuccess = () => resolve(req.result || []);
                req.onerror = () => resolve([]);
              } catch (_) { resolve([]); }
            });

            if (legacyRows.length > 0) {
              const existingIds = await new Promise(resolve => {
                try {
                  const tx = mainDb.transaction(STORE_SCORES, 'readonly');
                  const req = tx.objectStore(STORE_SCORES).getAllKeys();
                  req.onsuccess = () => resolve(new Set(req.result || []));
                  req.onerror = () => resolve(new Set());
                } catch (_) { resolve(new Set()); }
              });

              const toImport = legacyRows.filter(r => r && r.id && !existingIds.has(r.id));
              if (toImport.length > 0) {
                await new Promise(resolve => {
                  const tx = mainDb.transaction(STORE_SCORES, 'readwrite');
                  const store = tx.objectStore(STORE_SCORES);
                  toImport.forEach(r => store.put(normalizeRecord(r)));
                  tx.oncomplete = () => resolve();
                  tx.onerror = () => resolve();
                });
              }
            }
          }
        } finally {
          legacyDb.close();
        }
        try { global.localStorage.setItem(MIGRATION_FLAG_KEY, '1'); } catch (_) {}
      } catch (_) {}
    })();
    return migrationPromise;
  }

  async function openDB() {
    const db = await openMainDB();
    await migrateLegacyVaultIfNeeded(db);
    return db;
  }

  // =========================================================================
  // 4. Metadata & Field Normalization (100% Compatible Across Both Apps)
  // =========================================================================
  const FIFTHS_TO_KEY = {
    '-7': 'Cb', '-6': 'Gb', '-5': 'Db', '-4': 'Ab', '-3': 'Eb', '-2': 'Bb', '-1': 'F',
    '0': 'C', '1': 'G', '2': 'D', '3': 'A', '4': 'E', '5': 'B', '6': 'F#', '7': 'C#'
  };

  function generateId() {
    const rnd = Math.random().toString(36).slice(2, 8);
    return 'sc_' + Date.now() + '_' + rnd;
  }

  function calcByteSize(str) {
    if (!str) return 0;
    try { return new TextEncoder().encode(String(str)).length; }
    catch (_) { return String(str).length * 2; }
  }

  function inferTagsFromFilename(filename, partCount) {
    const fn = String(filename || '');
    const tags = [];
    if (/[_\-\s(（]Lite[_\-\s)）.]/i.test(fn) || /簡化版/.test(fn)) tags.push('Lite');
    if (/[_\-\s]m\d+[_\-]\d+/i.test(fn) || /[_\-\s]slice/i.test(fn)) tags.push('Slice');
    if (/[_\-\s]edited/i.test(fn) || /修正版/.test(fn)) tags.push('Edited');
    if (/[_\-\s]Full[_\-\s]?Score/i.test(fn) || /總譜/.test(fn)) {
      tags.push('FullScore');
    } else if (
      /[_\-\s](?:Violin|Vln\.?|Viola|Vla\.?|Cello|Violoncello|Vc\.?|Contrabass|Bass|Cb\.?|一提|二提|三提|中提|大提|低提|第一小提琴|第二小提琴|中提琴|大提琴|低音提琴|分譜|分部)/i.test(fn)
    ) {
      tags.push('Part');
    } else if (typeof partCount === 'number' && partCount > 1) {
      tags.push('FullScore');
    } else if (typeof partCount === 'number' && partCount === 1) {
      tags.push('Part');
    }
    return Array.from(new Set(tags));
  }

  function deriveTitleFromFilename(filename) {
    if (global.MusicXmlEngine && typeof global.MusicXmlEngine.deriveScoreBaseName === 'function') {
      return global.MusicXmlEngine.deriveScoreBaseName(filename);
    }
    const base = String(filename || '').replace(/^.*[\\/]/, '').replace(/\.(musicxml|xml|mxl)$/i, '').trim();
    return base || '未命名樂譜';
  }

  function inspectXmlMeta(xmlText, filename) {
    let title = '';
    let partCount = 0;
    let measureCount = 0;
    let keyName = '';

    if (xmlText && typeof global.DOMParser === 'function') {
      try {
        const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
        if (!doc.querySelector('parsererror') && doc.documentElement) {
          const root = doc.documentElement;
          const wt = root.querySelector('work > work-title') || root.querySelector('movement-title');
          if (wt && wt.textContent && wt.textContent.trim()) {
            title = wt.textContent.trim();
          }
          const fifthsEl = root.querySelector('attributes > key > fifths');
          if (fifthsEl && fifthsEl.textContent) {
            const fStr = String(parseInt(fifthsEl.textContent, 10) || 0);
            keyName = FIFTHS_TO_KEY[fStr] || '';
          }
          const parts = [];
          for (let i = 0; i < root.children.length; i++) {
            if (root.children[i].tagName === 'part') parts.push(root.children[i]);
          }
          partCount = parts.length;
          parts.forEach(p => {
            let mCnt = 0;
            for (let j = 0; j < p.children.length; j++) {
              if (p.children[j].tagName === 'measure') mCnt++;
            }
            if (mCnt > measureCount) measureCount = mCnt;
          });
        }
      } catch (_) {}
    }

    const fnTitle = deriveTitleFromFilename(filename);
    if (!title || /^untitled$/i.test(title)) {
      title = fnTitle;
    }
    return {
      title: title || fnTitle || '未命名樂譜',
      partCount,
      measureCount,
      keyName,
      inferredTags: inferTagsFromFilename(filename, partCount)
    };
  }

  function normalizeTags(tags, fallbackTags) {
    const arr = Array.isArray(tags) ? tags : (Array.isArray(fallbackTags) ? fallbackTags : []);
    return Array.from(new Set(arr.map(t => String(t || '').trim()).filter(Boolean)));
  }

  function normalizeRecord(raw) {
    if (!raw) return null;
    const xmlText = raw.xmlText || raw.xml || '';
    const fn = String(raw.fileName || raw.filename || (raw.title ? raw.title + '.musicxml' : 'score.musicxml')).trim();
    const partCount = typeof raw.partCount === 'number'
      ? raw.partCount
      : (typeof raw.partsCount === 'number' ? raw.partsCount : 0);
    const measureCount = typeof raw.measureCount === 'number'
      ? raw.measureCount
      : (typeof raw.numMeasures === 'number' ? raw.numMeasures : 0);
    const ts = raw.updatedAt || raw.savedAt || Date.now();
    const tags = normalizeTags(raw.tags, inferTagsFromFilename(fn, partCount || undefined));
    const sizeBytes = typeof raw.sizeBytes === 'number' ? raw.sizeBytes : calcByteSize(xmlText);

    return Object.assign({}, raw, {
      id: String(raw.id || generateId()),
      title: (raw.title && String(raw.title).trim()) ? String(raw.title).trim() : deriveTitleFromFilename(fn),
      filename: fn,
      fileName: fn,
      xmlText,
      partCount,
      partsCount: partCount,
      measureCount,
      numMeasures: measureCount,
      keyName: raw.keyName || '',
      tags,
      sourceApp: raw.sourceApp || 'score-reading',
      updatedAt: ts,
      savedAt: ts,
      sizeBytes
    });
  }

  function stripXml(record) {
    if (!record) return null;
    const copy = Object.assign({}, record);
    delete copy.xmlText;
    delete copy.xml;
    return copy;
  }

  // =========================================================================
  // 5. Core CRUD Operations
  // =========================================================================
  async function listScores(options) {
    const opts = options || {};
    const includeXml = !!opts.includeXml;
    try {
      const db = await openDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_SCORES, 'readonly');
        const req = tx.objectStore(STORE_SCORES).getAll();
        req.onsuccess = function () {
          const rows = (Array.isArray(req.result) ? req.result : []).map(normalizeRecord).filter(Boolean);
          rows.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
          resolve(includeXml ? rows : rows.map(stripXml));
        };
        req.onerror = function (ev) {
          reject(ev.target.error || new Error('讀取曲庫清單失敗'));
        };
      });
    } catch (_) {
      const rows = Array.from(memFallback.values()).map(normalizeRecord).filter(Boolean);
      rows.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      return includeXml ? rows : rows.map(stripXml);
    }
  }

  async function getScore(id) {
    if (!id) return null;
    const key = String(id);
    try {
      const db = await openDB();
      const row = await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_SCORES, 'readonly');
        const req = tx.objectStore(STORE_SCORES).get(key);
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function (ev) { reject(ev.target.error || new Error('讀取樂譜失敗')); };
      });
      return row ? normalizeRecord(row) : (memFallback.has(key) ? normalizeRecord(memFallback.get(key)) : null);
    } catch (_) {
      return memFallback.has(key) ? normalizeRecord(memFallback.get(key)) : null;
    }
  }

  async function saveNewScore(payload) {
    if (!payload || typeof payload.xmlText !== 'string' || !payload.xmlText.trim()) {
      throw new Error('儲存失敗：缺少有效的 MusicXML 內容（xmlText）。');
    }
    const fn = String(payload.fileName || payload.filename || 'score.musicxml').trim();
    const meta = inspectXmlMeta(payload.xmlText, fn);
    const now = Date.now();
    const partCount = typeof payload.partCount === 'number'
      ? payload.partCount
      : (typeof payload.partsCount === 'number' ? payload.partsCount : meta.partCount);
    const measureCount = typeof payload.measureCount === 'number'
      ? payload.measureCount
      : (typeof payload.numMeasures === 'number' ? payload.numMeasures : meta.measureCount);

    const record = normalizeRecord({
      id: (payload.id && String(payload.id).trim()) ? String(payload.id).trim() : generateId(),
      filename: fn,
      fileName: fn,
      title: (payload.title && String(payload.title).trim()) ? String(payload.title).trim() : meta.title,
      xmlText: payload.xmlText,
      partCount,
      partsCount: partCount,
      measureCount,
      numMeasures: measureCount,
      keyName: payload.keyName || meta.keyName || '',
      tags: normalizeTags(payload.tags, meta.inferredTags),
      sourceApp: payload.sourceApp || 'workbench',
      updatedAt: typeof payload.updatedAt === 'number' ? payload.updatedAt : (typeof payload.savedAt === 'number' ? payload.savedAt : now),
      savedAt: typeof payload.savedAt === 'number' ? payload.savedAt : now,
      sizeBytes: typeof payload.sizeBytes === 'number' ? payload.sizeBytes : calcByteSize(payload.xmlText)
    });

    memFallback.set(record.id, record);
    try {
      const db = await openDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_SCORES, 'readwrite');
        tx.objectStore(STORE_SCORES).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = ev => reject(ev.target.error || new Error('寫入新曲目失敗'));
      });
    } catch (err) {
      console.warn('[ScoreVault] IndexedDB write failed, kept in memory:', err);
    }

    if (!payload.silent) {
      broadcastChange('create', record.id, record.title, record.sourceApp);
    }
    return record;
  }

  async function updateScore(id, partialPayload) {
    if (!id) throw new Error('更新失敗：缺少樂譜 ID。');
    const existing = await getScore(id);
    if (!existing) {
      throw new Error('更新失敗：曲庫中找不到指定 ID（' + id + '），可能已被刪除。');
    }
    const patch = partialPayload || {};
    const nextXml = typeof patch.xmlText === 'string' ? patch.xmlText : existing.xmlText;
    const rawFn = patch.fileName || patch.filename;
    const nextFilename = (typeof rawFn === 'string' && rawFn.trim()) ? rawFn.trim() : existing.filename;

    let partCount = existing.partCount;
    let measureCount = existing.measureCount;
    let keyName = existing.keyName || '';
    let fallbackTitle = existing.title;
    let inferredTags = existing.tags;

    if (typeof patch.xmlText === 'string') {
      const meta = inspectXmlMeta(nextXml, nextFilename);
      partCount = typeof patch.partCount === 'number'
        ? patch.partCount
        : (typeof patch.partsCount === 'number' ? patch.partsCount : meta.partCount);
      measureCount = typeof patch.measureCount === 'number'
        ? patch.measureCount
        : (typeof patch.numMeasures === 'number' ? patch.numMeasures : meta.measureCount);
      keyName = patch.keyName || meta.keyName || keyName;
      fallbackTitle = meta.title;
      inferredTags = Array.from(new Set((existing.tags || []).concat(meta.inferredTags)));
    } else {
      if (typeof patch.partCount === 'number') partCount = patch.partCount;
      else if (typeof patch.partsCount === 'number') partCount = patch.partsCount;
      if (typeof patch.measureCount === 'number') measureCount = patch.measureCount;
      else if (typeof patch.numMeasures === 'number') measureCount = patch.numMeasures;
      if (patch.keyName) keyName = patch.keyName;
    }

    const mergedTags = Array.isArray(patch.tags)
      ? normalizeTags(patch.tags, [])
      : (Array.isArray(patch.addTags)
          ? normalizeTags((existing.tags || []).concat(patch.addTags), [])
          : normalizeTags(inferredTags, []));

    const now = Date.now();
    const updated = normalizeRecord({
      id: existing.id,
      filename: nextFilename,
      fileName: nextFilename,
      title: (typeof patch.title === 'string' && patch.title.trim()) ? patch.title.trim() : fallbackTitle,
      xmlText: nextXml,
      partCount,
      partsCount: partCount,
      measureCount,
      numMeasures: measureCount,
      keyName,
      tags: mergedTags,
      sourceApp: patch.sourceApp || existing.sourceApp || 'workbench',
      updatedAt: now,
      savedAt: now,
      sizeBytes: calcByteSize(nextXml)
    });

    memFallback.set(updated.id, updated);
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_SCORES, 'readwrite');
      tx.objectStore(STORE_SCORES).put(updated);
      tx.oncomplete = () => resolve();
      tx.onerror = ev => reject(ev.target.error || new Error('更新樂譜失敗'));
    });

    const isRenameOnly = typeof patch.xmlText !== 'string' && (patch.filename || patch.fileName || patch.title);
    if (!patch.silent) {
      broadcastChange(isRenameOnly ? 'rename' : 'update', updated.id, updated.title, updated.sourceApp);
    }
    return updated;
  }

  // Upsert helper used by score-reading (practice-ui.js)
  async function save(payload) {
    if (!payload) throw new Error('缺少樂譜資料');
    if (payload.id) {
      const existing = await getScore(payload.id);
      if (existing) {
        return await updateScore(payload.id, payload);
      }
    }
    return await saveNewScore(payload);
  }

  async function deleteScore(id, fromApp) {
    if (!id) return false;
    const key = String(id);
    const existing = await getScore(key);
    memFallback.delete(key);
    try {
      const db = await openDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction([STORE_SCORES, STORE_PREFS], 'readwrite');
        tx.objectStore(STORE_SCORES).delete(key);
        tx.objectStore(STORE_PREFS).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = ev => reject(ev.target.error || new Error('刪除樂譜失敗'));
      });
    } catch (_) {}

    broadcastChange('delete', key, existing ? existing.title : '', fromApp || 'unknown');
    return true;
  }

  async function getPracticePrefs(scoreId) {
    if (!scoreId) return null;
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PREFS, 'readonly');
      const req = tx.objectStore(STORE_PREFS).get(String(scoreId));
      req.onsuccess = function () { resolve(req.result || null); };
      req.onerror = function (ev) { reject(ev.target.error || new Error('讀取練琴設定失敗')); };
    });
  }

  async function savePracticePrefs(scoreId, prefs) {
    if (!scoreId) throw new Error('缺少 scoreId，無法儲存練琴設定。');
    const db = await openDB();
    const record = Object.assign({}, prefs || {}, {
      scoreId: String(scoreId),
      updatedAt: Date.now()
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PREFS, 'readwrite');
      tx.objectStore(STORE_PREFS).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = ev => reject(ev.target.error || new Error('儲存練琴設定失敗'));
    });
    return record;
  }

  async function getStorageUsage() {
    const items = await listScores({ includeXml: false });
    const totalBytes = items.reduce((sum, it) => sum + (it.sizeBytes || 0), 0);
    const totalMB = Math.round((totalBytes / (1024 * 1024)) * 100) / 100;
    return { count: items.length, totalBytes, totalMB };
  }

  function onChange(callback) {
    if (typeof callback !== 'function') return function () {};
    getBroadcastChannel();
    listeners.add(callback);
    return function unsubscribe() {
      listeners.delete(callback);
    };
  }

  // =========================================================================
  // 6. Cross-App Navigation Helpers (?openId=<id>)
  // =========================================================================
  function openInApp(targetApp, scoreId) {
    const isWorkbench = targetApp === 'workbench' || targetApp === 'musicxml-workbench';
    const relPath = isWorkbench ? '../musicxml-workbench/' : '../score-reading/';
    const winName = isWorkbench ? 'dishan_score_workbench' : 'dishan_score_reading';
    const query = scoreId ? ('?openId=' + encodeURIComponent(String(scoreId))) : '';
    const url = relPath + query;
    const win = global.open(url, winName);
    if (win && typeof win.focus === 'function') {
      try { win.focus(); } catch (_) {}
    }
    return win;
  }

  function consumeOpenIdFromUrl() {
    try {
      const params = new URLSearchParams(global.location.search);
      const openId = params.get('openId');
      if (!openId) return null;
      params.delete('openId');
      const nextSearch = params.toString();
      const nextUrl = global.location.pathname + (nextSearch ? '?' + nextSearch : '') + (global.location.hash || '');
      if (global.history && typeof global.history.replaceState === 'function') {
        global.history.replaceState(null, '', nextUrl);
      }
      return openId;
    } catch (_) {
      return null;
    }
  }

  getBroadcastChannel();

  global.ScoreVault = {
    DB_NAME,
    DB_VERSION,
    CHANNEL_NAME,

    // Canonical methods
    listScores,
    getScore,
    saveNewScore,
    updateScore,
    deleteScore,

    // Unified aliases for score-reading & workbench
    list: listScores,
    get: getScore,
    save,
    saveNew: saveNewScore,
    update: updateScore,
    remove: deleteScore,

    // Prefs, stats, sync, navigation & MXL helper
    getPracticePrefs,
    savePracticePrefs,
    getStorageUsage,
    onChange,
    openInApp,
    consumeOpenIdFromUrl,
    extractXmlFromMxl,
    inspectXmlMeta,
    inferTagsFromFilename
  };
})(window);
