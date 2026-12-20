(function(global) {
  'use strict';

  const DB_NAME = 'StringScoreVault_v1';
  const DB_VERSION = 1;
  const STORE_SCORES = 'scores';
  const STORE_PREFS = 'practice_prefs';
  const CHANNEL_NAME = 'string_score_vault_sync_v1';
  const STORAGE_PING_KEY = '__string_score_vault_ping_v1__';

  let dbPromise = null;
  let bc = null;
  const listeners = new Set();

  function getBroadcastChannel() {
    if (bc) return bc;
    if (typeof global.BroadcastChannel === 'function') {
      try {
        bc = new global.BroadcastChannel(CHANNEL_NAME);
        bc.onmessage = function(ev) {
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

  // Fallback cross-tab listener via localStorage event
  if (typeof global.addEventListener === 'function') {
    global.addEventListener('storage', function(ev) {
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
    // Also notify in-page listeners
    emitLocalListeners(payload);
  }

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!global.indexedDB) {
        reject(new Error('此瀏覽器不支援 IndexedDB，無法啟用共用曲庫。'));
        return;
      }
      const req = global.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function(ev) {
        const db = ev.target.result;
        if (!db.objectStoreNames.contains(STORE_SCORES)) {
          const scoreStore = db.createObjectStore(STORE_SCORES, { keyPath: 'id' });
          scoreStore.createIndex('by_updatedAt', 'updatedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_PREFS)) {
          db.createObjectStore(STORE_PREFS, { keyPath: 'scoreId' });
        }
      };
      req.onsuccess = function(ev) {
        const db = ev.target.result;
        db.onversionchange = function() {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = function(ev) {
        dbPromise = null;
        reject(ev.target.error || new Error('開啟 StringScoreVault_v1 失敗'));
      };
    });
    return dbPromise;
  }

  function generateId() {
    const rnd = Math.random().toString(36).slice(2, 8);
    return 'sc_' + Date.now() + '_' + rnd;
  }

  function calcByteSize(str) {
    if (!str) return 0;
    try {
      return new TextEncoder().encode(String(str)).length;
    } catch (_) {
      return String(str).length * 2;
    }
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
    let base = String(filename || '').replace(/^.*[\\/]/, '').replace(/\.(musicxml|xml|mxl)$/i, '').trim();
    return base || '未命名樂譜';
  }

  function inspectXmlMeta(xmlText, filename) {
    let title = '';
    let partCount = 0;
    let measureCount = 0;

    if (xmlText && typeof global.DOMParser === 'function') {
      try {
        const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
        if (!doc.querySelector('parsererror') && doc.documentElement) {
          const root = doc.documentElement;
          const wt = root.querySelector('work > work-title') || root.querySelector('movement-title');
          if (wt && wt.textContent && wt.textContent.trim()) {
            title = wt.textContent.trim();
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
      inferredTags: inferTagsFromFilename(filename, partCount)
    };
  }

  function stripXml(record) {
    if (!record) return null;
    const copy = Object.assign({}, record);
    delete copy.xmlText;
    return copy;
  }

  function normalizeTags(tags, fallbackTags) {
    const arr = Array.isArray(tags) ? tags : (Array.isArray(fallbackTags) ? fallbackTags : []);
    return Array.from(new Set(arr.map(t => String(t || '').trim()).filter(Boolean)));
  }

  // =========================================================================
  // Public API
  // =========================================================================
  async function listScores(options) {
    const opts = options || {};
    const includeXml = !!opts.includeXml;
    const db = await openDB();

    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_SCORES, 'readonly');
      const store = tx.objectStore(STORE_SCORES);
      const req = store.getAll();
      req.onsuccess = function() {
        const rows = Array.isArray(req.result) ? req.result : [];
        rows.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        resolve(includeXml ? rows : rows.map(stripXml));
      };
      req.onerror = function(ev) {
        reject(ev.target.error || new Error('讀取曲庫清單失敗'));
      };
    });
  }

  async function getScore(id) {
    if (!id) return null;
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_SCORES, 'readonly');
      const req = tx.objectStore(STORE_SCORES).get(String(id));
      req.onsuccess = function() { resolve(req.result || null); };
      req.onerror = function(ev) { reject(ev.target.error || new Error('讀取樂譜失敗')); };
    });
  }

  async function saveNewScore(payload) {
    if (!payload || typeof payload.xmlText !== 'string' || !payload.xmlText.trim()) {
      throw new Error('儲存失敗：缺少有效的 MusicXML 內容（xmlText）。');
    }
    const db = await openDB();
    const filename = String(payload.filename || 'score.musicxml').trim();
    const meta = inspectXmlMeta(payload.xmlText, filename);
    const now = Date.now();
    const record = {
      id: (payload.id && String(payload.id).trim()) ? String(payload.id).trim() : generateId(),
      filename,
      title: (payload.title && String(payload.title).trim()) ? String(payload.title).trim() : meta.title,
      xmlText: payload.xmlText,
      partCount: typeof payload.partCount === 'number' ? payload.partCount : meta.partCount,
      measureCount: typeof payload.measureCount === 'number' ? payload.measureCount : meta.measureCount,
      tags: normalizeTags(payload.tags, meta.inferredTags),
      sourceApp: payload.sourceApp || 'workbench',
      updatedAt: typeof payload.updatedAt === 'number' ? payload.updatedAt : now,
      sizeBytes: typeof payload.sizeBytes === 'number' ? payload.sizeBytes : calcByteSize(payload.xmlText)
    };

    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_SCORES, 'readwrite');
      tx.objectStore(STORE_SCORES).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = ev => reject(ev.target.error || new Error('寫入新曲目失敗'));
    });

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
    const nextFilename = typeof patch.filename === 'string' && patch.filename.trim()
      ? patch.filename.trim()
      : existing.filename;

    let partCount = existing.partCount;
    let measureCount = existing.measureCount;
    let fallbackTitle = existing.title;
    let inferredTags = existing.tags;

    if (typeof patch.xmlText === 'string') {
      const meta = inspectXmlMeta(nextXml, nextFilename);
      partCount = typeof patch.partCount === 'number' ? patch.partCount : meta.partCount;
      measureCount = typeof patch.measureCount === 'number' ? patch.measureCount : meta.measureCount;
      fallbackTitle = meta.title;
      inferredTags = Array.from(new Set((existing.tags || []).concat(meta.inferredTags)));
    } else {
      if (typeof patch.partCount === 'number') partCount = patch.partCount;
      if (typeof patch.measureCount === 'number') measureCount = patch.measureCount;
    }

    const mergedTags = Array.isArray(patch.tags)
      ? normalizeTags(patch.tags, [])
      : (Array.isArray(patch.addTags)
          ? normalizeTags((existing.tags || []).concat(patch.addTags), [])
          : normalizeTags(inferredTags, []));

    const updated = {
      id: existing.id,
      filename: nextFilename,
      title: (typeof patch.title === 'string' && patch.title.trim()) ? patch.title.trim() : fallbackTitle,
      xmlText: nextXml,
      partCount,
      measureCount,
      tags: mergedTags,
      sourceApp: patch.sourceApp || existing.sourceApp || 'workbench',
      updatedAt: Date.now(),
      sizeBytes: calcByteSize(nextXml)
    };

    const db = await openDB();
    // Strictly touch ONLY STORE_SCORES; STORE_PREFS remains completely untouched
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_SCORES, 'readwrite');
      tx.objectStore(STORE_SCORES).put(updated);
      tx.oncomplete = () => resolve();
      tx.onerror = ev => reject(ev.target.error || new Error('更新樂譜失敗'));
    });

    const isRenameOnly = typeof patch.xmlText !== 'string' && (patch.filename || patch.title);
    if (!patch.silent) {
      broadcastChange(isRenameOnly ? 'rename' : 'update', updated.id, updated.title, updated.sourceApp);
    }
    return updated;
  }

  async function deleteScore(id, fromApp) {
    if (!id) return false;
    const existing = await getScore(id);
    const db = await openDB();
    // Atomically delete both the score and its corresponding practice_prefs
    await new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_SCORES, STORE_PREFS], 'readwrite');
      tx.objectStore(STORE_SCORES).delete(String(id));
      tx.objectStore(STORE_PREFS).delete(String(id));
      tx.oncomplete = () => resolve();
      tx.onerror = ev => reject(ev.target.error || new Error('刪除樂譜失敗'));
    });

    broadcastChange('delete', String(id), existing ? existing.title : '', fromApp || 'unknown');
    return true;
  }

  async function getPracticePrefs(scoreId) {
    if (!scoreId) return null;
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PREFS, 'readonly');
      const req = tx.objectStore(STORE_PREFS).get(String(scoreId));
      req.onsuccess = function() { resolve(req.result || null); };
      req.onerror = function(ev) { reject(ev.target.error || new Error('讀取練琴設定失敗')); };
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
    return {
      count: items.length,
      totalBytes,
      totalMB
    };
  }

  function onChange(callback) {
    if (typeof callback !== 'function') return function() {};
    getBroadcastChannel();
    listeners.add(callback);
    return function unsubscribe() {
      listeners.delete(callback);
    };
  }

  // Initialize channel eagerly so cross-tab messages are never missed
  getBroadcastChannel();

  global.ScoreVault = {
    DB_NAME,
    DB_VERSION,
    CHANNEL_NAME,
    listScores,
    getScore,
    saveNewScore,
    updateScore,
    deleteScore,
    getPracticePrefs,
    savePracticePrefs,
    getStorageUsage,
    onChange,
    inspectXmlMeta,
    inferTagsFromFilename
  };
})(window);
