(function(global) {
  'use strict';

  const STEP_SEMI = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

  // Instrument pitch ranges (MIDI) for soft range auditing
  const INSTRUMENT_RANGES = [
    { match: /violin|vln/i, min: 55, max: 100 },
    { match: /viola|vla/i, min: 48, max: 91 },
    { match: /cello|violoncello|vc/i, min: 36, max: 84 },
    { match: /bass|contrabass|cb/i, min: 28, max: 72 },
    { match: /flute/i, min: 60, max: 96 },
    { match: /clarinet/i, min: 50, max: 94 }
  ];

  function parseMusicXML(xmlText) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, 'application/xml');
    const parseErr = doc.querySelector('parsererror');
    if (parseErr) {
      throw new Error('XML 語法解析失敗：' + parseErr.textContent.slice(0, 180));
    }
    const root = doc.documentElement;
    if (!root || root.tagName !== 'score-partwise') {
      throw new Error('不支援的格式：目前僅支援 MusicXML score-partwise（MuseScore 預設匯出格式）。');
    }
    return doc;
  }

  function serializeMusicXML(doc) {
    const serializer = new XMLSerializer();
    let xml = serializer.serializeToString(doc);
    if (!xml.startsWith('<?xml')) {
      xml = '<?xml version="1.0" encoding="UTF-8"?>\n' + xml;
    }
    return xml;
  }

  function textOf(parent, selector) {
    if (!parent) return '';
    const el = parent.querySelector(selector);
    return el ? (el.textContent || '').trim() : '';
  }

  function getDirectChildren(el, tagName) {
    const out = [];
    for (let i = 0; i < el.children.length; i++) {
      if (el.children[i].tagName === tagName) out.push(el.children[i]);
    }
    return out;
  }

  function getScoreInfo(doc) {
    const root = doc.documentElement;
    const title = textOf(root, 'work > work-title') || textOf(root, 'movement-title') || '未命名樂譜';
    const composer = textOf(root, 'identification > creator[type="composer"]') || '';
    const partList = root.querySelector('part-list');
    const scoreParts = partList ? Array.from(partList.querySelectorAll('score-part')) : [];
    const partEls = getDirectChildren(root, 'part');

    const parts = partEls.map((partEl, idx) => {
      const id = partEl.getAttribute('id') || ('P' + (idx + 1));
      const sp = scoreParts.find(s => s.getAttribute('id') === id);
      const name = textOf(sp, 'part-name') || ('Part ' + (idx + 1));
      const abbr = textOf(sp, 'part-abbreviation') || name.slice(0, 6);
      const measures = getDirectChildren(partEl, 'measure');
      const clefSign = textOf(partEl, 'attributes > clef > sign') || 'G';
      const clefLine = textOf(partEl, 'attributes > clef > line') || '2';
      const transposeOct = textOf(partEl, 'attributes > transpose > octave-change');
      const transposeChro = textOf(partEl, 'attributes > transpose > chromatic');
      return {
        id,
        name,
        abbr,
        measureCount: measures.length,
        clef: clefSign + clefLine,
        transposeOct: transposeOct ? parseInt(transposeOct, 10) : 0,
        transposeChro: transposeChro ? parseInt(transposeChro, 10) : 0
      };
    });

    const maxMeasures = parts.reduce((acc, p) => Math.max(acc, p.measureCount), 0);
    return { title, composer, parts, maxMeasures };
  }

  function pitchToName(step, alter, octave) {
    const acc = alter === 1 ? '#' : (alter === 2 ? '##' : (alter === -1 ? 'b' : (alter === -2 ? 'bb' : '')));
    return step + acc + octave;
  }

  function beatsToLabel(beats) {
    const rounded = Math.round(beats * 12) / 12;
    if (Math.abs(rounded - 4) < 0.01) return '1';
    if (Math.abs(rounded - 3) < 0.01) return '2.';
    if (Math.abs(rounded - 2) < 0.01) return '2';
    if (Math.abs(rounded - 1.5) < 0.01) return '4.';
    if (Math.abs(rounded - 1) < 0.01) return '4';
    if (Math.abs(rounded - 0.75) < 0.01) return '8.';
    if (Math.abs(rounded - 0.5) < 0.01) return '8';
    if (Math.abs(rounded - 0.25) < 0.01) return '16';
    if (Math.abs(rounded - 1 / 3) < 0.02) return '8t';
    if (Math.abs(rounded - 2 / 3) < 0.02) return '4t';
    return rounded.toFixed(2) + 'b';
  }

  // =========================================================================
  // 1. Automated Score Audit (Beats, Range, Leaps, Alignment, Repeats)
  // =========================================================================
  function auditScore(doc) {
    const info = getScoreInfo(doc);
    const issues = [];
    const partEls = getDirectChildren(doc.documentElement, 'part');
    let totalNotes = 0;
    let repeatCount = 0;
    let endingCount = 0;

    // Cross-part measure count check
    const counts = new Set(info.parts.map(p => p.measureCount));
    if (counts.size > 1) {
      issues.push({
        severity: 'err',
        part: '全總譜',
        measure: '-',
        type: '小節數不一致',
        detail: info.parts.map(p => `${p.name}: ${p.measureCount}小節`).join(' / ')
      });
    }

    partEls.forEach((partEl, pIdx) => {
      const pInfo = info.parts[pIdx];
      const rangeRule = INSTRUMENT_RANGES.find(r => r.match.test(pInfo.name));
      const isContrabass = /contrabass|double bass|\bcb\b/i.test(pInfo.name);
      if (isContrabass && pInfo.transposeOct === 0) {
        issues.push({
          severity: 'warn',
          part: pInfo.name,
          measure: '1',
          type: '低音提琴移調缺漏',
          detail: '未偵測到 <transpose><octave-change>-1</octave-change>，播放器可能會高八度發聲。'
        });
      }

      const measures = getDirectChildren(partEl, 'measure');
      let divisions = 1;
      let timeBeats = 4;
      let timeBeatType = 4;
      let prevMidi = null;

      measures.forEach((mEl, mIdx) => {
        const mNum = mEl.getAttribute('number') || String(mIdx + 1);
        const attr = mEl.querySelector('attributes');
        if (attr) {
          const d = textOf(attr, 'divisions');
          if (d) divisions = parseInt(d, 10);
          const tb = textOf(attr, 'time > beats');
          const tbt = textOf(attr, 'time > beat-type');
          if (tb && tbt) {
            timeBeats = parseInt(tb, 10);
            timeBeatType = parseInt(tbt, 10);
          }
        }

        if (pIdx === 0) {
          if (mEl.querySelector('barline > repeat')) repeatCount++;
          if (mEl.querySelector('barline > ending')) endingCount++;
        }

        const expectedQuarterBeats = timeBeats * (4 / timeBeatType);
        const voiceDurs = {};
        let hasPickupAttr = mEl.getAttribute('implicit') === 'yes';

        getDirectChildren(mEl, 'note').forEach(nEl => {
          if (nEl.querySelector('grace')) return;
          const isChord = !!nEl.querySelector('chord');
          const voice = textOf(nEl, 'voice') || '1';
          const dur = parseInt(textOf(nEl, 'duration') || '0', 10);
          if (!isChord) {
            voiceDurs[voice] = (voiceDurs[voice] || 0) + dur;
          }

          const pitchEl = nEl.querySelector('pitch');
          if (pitchEl) {
            totalNotes++;
            const step = textOf(pitchEl, 'step');
            const alter = parseInt(textOf(pitchEl, 'alter') || '0', 10);
            const octave = parseInt(textOf(pitchEl, 'octave') || '4', 10);
            const soundingMidi = (octave + 1 + pInfo.transposeOct) * 12 + (STEP_SEMI[step] || 0) + alter + pInfo.transposeChro;

            if (rangeRule && (soundingMidi < rangeRule.min || soundingMidi > rangeRule.max)) {
              issues.push({
                severity: 'warn',
                part: pInfo.name,
                measure: mNum,
                type: '超出常見音域',
                detail: `音符 ${pitchToName(step, alter, octave)} (MIDI ${soundingMidi}) 超出 ${pInfo.name} 常見範圍，疑似譜號或八度誤判。`
              });
            }
            if (!isChord && prevMidi !== null && Math.abs(soundingMidi - prevMidi) >= 19) {
              issues.push({
                severity: 'info',
                part: pInfo.name,
                measure: mNum,
                type: '異常大跳',
                detail: `與前音相差 ${Math.abs(soundingMidi - prevMidi)} 半音（至 ${pitchToName(step, alter, octave)}），建議核對原譜八度。`
              });
            }
            if (!isChord) prevMidi = soundingMidi;
          }
        });

        // Verify primary voice duration against time signature
        Object.keys(voiceDurs).forEach(v => {
          const actualQuarterBeats = voiceDurs[v] / divisions;
          if (Math.abs(actualQuarterBeats - expectedQuarterBeats) > 0.02) {
            // Allow pickup bar on measure 1 or final incomplete bar
            const isEdgePickup = (mIdx === 0 || mIdx === measures.length - 1) && actualQuarterBeats < expectedQuarterBeats;
            if (!hasPickupAttr && !isEdgePickup) {
              issues.push({
                severity: 'err',
                part: pInfo.name,
                measure: mNum,
                type: '小節拍數異常',
                detail: `聲部 v${v} 實際 ${actualQuarterBeats.toFixed(2)} 拍，應為 ${expectedQuarterBeats.toFixed(2)} 拍（${timeBeats}/${timeBeatType}）。`
              });
            }
          }
        });
      });
    });

    return {
      info,
      totalNotes,
      repeatCount,
      endingCount,
      issues
    };
  }

  // =========================================================================
  // 2. Compact AI Text Summary Exporter (for 8-16 measure Gemini proofreading)
  // =========================================================================
  function exportChunkSummary(doc, startM, endM, selectedPartIds) {
    const info = getScoreInfo(doc);
    const partEls = getDirectChildren(doc.documentElement, 'part');
    const lines = [];
    lines.push(`=== 樂譜文字索引摘要｜${info.title}（m.${startM}–${endM}）===`);
    lines.push(`格式說明：m.小節: [動態/文字] 音高/時值(標記) | 拍點以四分音符=1拍計算`);

    partEls.forEach((partEl, pIdx) => {
      const pInfo = info.parts[pIdx];
      if (selectedPartIds && selectedPartIds.length > 0 && !selectedPartIds.includes(pInfo.id)) return;
      lines.push('');
      lines.push(`--- [${pInfo.id}] ${pInfo.name} (Clef: ${pInfo.clef}) ---`);

      const measures = getDirectChildren(partEl, 'measure');
      let divisions = 1;

      measures.forEach((mEl, mIdx) => {
        const d = textOf(mEl, 'attributes > divisions');
        if (d) divisions = parseInt(d, 10);
        const mNum1 = mIdx + 1;
        if (mNum1 < startM || mNum1 > endM) return;

        let beat = 1.0;
        const tokens = [];
        for (let i = 0; i < mEl.children.length; i++) {
          const el = mEl.children[i];
          if (el.tagName === 'direction') {
            const dyns = Array.from(el.querySelectorAll('dynamics > *')).map(x => x.tagName);
            const words = Array.from(el.querySelectorAll('direction-type > words')).map(x => (x.textContent || '').trim()).filter(Boolean);
            const wedges = Array.from(el.querySelectorAll('wedge')).map(x => 'wedge:' + x.getAttribute('type'));
            const dirTags = dyns.concat(words, wedges);
            if (dirTags.length) tokens.push(`[${dirTags.join(', ')}]`);
          } else if (el.tagName === 'note') {
            if (el.querySelector('grace')) continue;
            const isChord = !!el.querySelector('chord');
            const dur = parseInt(textOf(el, 'duration') || '0', 10);
            const durBeats = dur / divisions;
            const durLbl = beatsToLabel(durBeats);
            const beatStr = Number.isInteger(beat) ? String(beat) : beat.toFixed(2).replace(/0+$/, '');

            if (el.querySelector('rest')) {
              tokens.push(`@${beatStr}:R/${durLbl}`);
            } else {
              const pEl = el.querySelector('pitch');
              const step = textOf(pEl, 'step');
              const alter = parseInt(textOf(pEl, 'alter') || '0', 10);
              const oct = parseInt(textOf(pEl, 'octave') || '4', 10);
              const flags = [];
              if (el.querySelector('tie[type="start"]')) flags.push('tie+');
              if (el.querySelector('tie[type="stop"]')) flags.push('tie-');
              if (el.querySelector('notations > technical > up-bow')) flags.push('V');
              if (el.querySelector('notations > technical > down-bow')) flags.push('Π');
              const fing = textOf(el, 'notations > technical > fingering');
              if (fing) flags.push('f:' + fing);
              const artics = Array.from(el.querySelectorAll('notations > articulations > *')).map(x => x.tagName);
              artics.forEach(a => flags.push(a));
              const trem = textOf(el, 'notations > ornaments > tremolo');
              if (trem) flags.push('trem' + trem);
              const slurs = Array.from(el.querySelectorAll('notations > slur')).map(s => 'slur:' + s.getAttribute('type'));
              slurs.forEach(s => flags.push(s));

              const fStr = flags.length ? `(${flags.join(',')})` : '';
              const prefix = isChord ? '+' : `@${beatStr}:`;
              tokens.push(`${prefix}${pitchToName(step, alter, oct)}/${durLbl}${fStr}`);
            }
            if (!isChord) beat += durBeats;
          } else if (el.tagName === 'backup') {
            const dur = parseInt(textOf(el, 'duration') || '0', 10);
            beat -= dur / divisions;
            tokens.push('[backup]');
          }
        }
        lines.push(`m.${mNum1}: ` + tokens.join(' '));
      });
    });

    return lines.join('\n');
  }

  // =========================================================================
  // 3. Merge Multiple Part MusicXML Files into a Single Full Score
  // =========================================================================
  function mergePartFiles(entries, options) {
    if (!entries || entries.length === 0) {
      throw new Error('請至少加入 1 份分部譜 .musicxml 檔案。');
    }
    const masterIdx = Math.max(0, Math.min(entries.length - 1, options.masterIndex || 0));
    const masterDoc = parseMusicXML(entries[masterIdx].xmlText);

    // Clone master document skeleton (keep work, identification, defaults, credit)
    const outDoc = document.implementation.createDocument(null, 'score-partwise', null);
    const outRoot = outDoc.documentElement;
    outRoot.setAttribute('version', masterDoc.documentElement.getAttribute('version') || '4.0');

    ['work', 'movement-number', 'movement-title', 'identification', 'defaults', 'credit'].forEach(tag => {
      getDirectChildren(masterDoc.documentElement, tag).forEach(el => {
        outRoot.appendChild(outDoc.importNode(el, true));
      });
    });

    if (options.title && options.title.trim()) {
      let workEl = outRoot.querySelector('work');
      if (!workEl) {
        workEl = outDoc.createElement('work');
        outRoot.insertBefore(workEl, outRoot.firstChild);
      }
      let wt = workEl.querySelector('work-title');
      if (!wt) {
        wt = outDoc.createElement('work-title');
        workEl.appendChild(wt);
      }
      wt.textContent = options.title.trim();
    }

    const partList = outDoc.createElement('part-list');
    if (options.useBracket) {
      const pgStart = outDoc.createElement('part-group');
      pgStart.setAttribute('type', 'start');
      pgStart.setAttribute('number', '1');
      const sym = outDoc.createElement('group-symbol');
      sym.textContent = 'bracket';
      const bar = outDoc.createElement('group-barline');
      bar.textContent = 'yes';
      pgStart.appendChild(sym);
      pgStart.appendChild(bar);
      partList.appendChild(pgStart);
    }

    const partsToAppend = [];
    const warnings = [];
    let expectedMeasures = null;

    entries.forEach((entry, idx) => {
      const srcDoc = parseMusicXML(entry.xmlText);
      const srcRoot = srcDoc.documentElement;
      const srcParts = getDirectChildren(srcRoot, 'part');
      if (srcParts.length === 0) {
        warnings.push(`${entry.filename} 未包含任何 <part> 聲部，已略過。`);
        return;
      }

      // Take first part of each uploaded part file (or all if user dropped a multi-part file)
      const partIdxToUse = entry.partIndex || 0;
      const srcPart = srcParts[partIdxToUse] || srcParts[0];
      const oldId = srcPart.getAttribute('id');
      const newId = 'P' + (partsToAppend.length + 1);

      const mCount = getDirectChildren(srcPart, 'measure').length;
      if (expectedMeasures === null) expectedMeasures = mCount;
      else if (mCount !== expectedMeasures) {
        warnings.push(`小節數差異：${entry.name} 為 ${mCount} 小節（基準為 ${expectedMeasures} 小節）。`);
      }

      // Build score-part entry
      const srcSp = srcRoot.querySelector(`part-list > score-part[id="${oldId}"]`);
      let newSp;
      if (srcSp) {
        newSp = outDoc.importNode(srcSp, true);
        newSp.setAttribute('id', newId);
        // Update instrument & midi-instrument IDs to avoid collisions
        newSp.querySelectorAll('score-instrument, midi-device, midi-instrument').forEach((node, nIdx) => {
          node.setAttribute('id', `${newId}-I${nIdx + 1}`);
        });
        const ch = newSp.querySelector('midi-channel');
        if (ch) ch.textContent = String((partsToAppend.length % 15) + 1);
      } else {
        newSp = outDoc.createElement('score-part');
        newSp.setAttribute('id', newId);
      }

      let pn = newSp.querySelector('part-name');
      if (!pn) { pn = outDoc.createElement('part-name'); newSp.appendChild(pn); }
      pn.textContent = entry.name || `Part ${partsToAppend.length + 1}`;

      let pa = newSp.querySelector('part-abbreviation');
      if (!pa) { pa = outDoc.createElement('part-abbreviation'); newSp.appendChild(pa); }
      pa.textContent = entry.abbr || pn.textContent.slice(0, 6);

      partList.appendChild(newSp);

      // Import part measures
      const newPart = outDoc.importNode(srcPart, true);
      newPart.setAttribute('id', newId);
      partsToAppend.push(newPart);
    });

    if (options.useBracket) {
      const pgStop = outDoc.createElement('part-group');
      pgStop.setAttribute('type', 'stop');
      pgStop.setAttribute('number', '1');
      partList.appendChild(pgStop);
    }

    outRoot.appendChild(partList);
    partsToAppend.forEach(p => outRoot.appendChild(p));

    return {
      xmlText: serializeMusicXML(outDoc),
      partCount: partsToAppend.length,
      measureCount: expectedMeasures || 0,
      warnings
    };
  }

  // =========================================================================
  // 4. Split Full Score into Independent Part MusicXML Files
  // =========================================================================
  function splitFullScore(doc, selectedPartIds, copyGlobalDirections) {
    const info = getScoreInfo(doc);
    const srcRoot = doc.documentElement;
    const partEls = getDirectChildren(srcRoot, 'part');
    const masterPart = partEls[0];
    const masterMeasures = masterPart ? getDirectChildren(masterPart, 'measure') : [];

    const results = [];

    partEls.forEach((partEl, idx) => {
      const pInfo = info.parts[idx];
      if (selectedPartIds && selectedPartIds.length > 0 && !selectedPartIds.includes(pInfo.id)) return;

      const outDoc = document.implementation.createDocument(null, 'score-partwise', null);
      const outRoot = outDoc.documentElement;
      outRoot.setAttribute('version', srcRoot.getAttribute('version') || '4.0');

      ['work', 'movement-number', 'movement-title', 'identification', 'defaults', 'credit'].forEach(tag => {
        getDirectChildren(srcRoot, tag).forEach(el => {
          outRoot.appendChild(outDoc.importNode(el, true));
        });
      });

      const partList = outDoc.createElement('part-list');
      const srcSp = srcRoot.querySelector(`part-list > score-part[id="${pInfo.id}"]`);
      if (srcSp) {
        const spClone = outDoc.importNode(srcSp, true);
        spClone.setAttribute('id', 'P1');
        partList.appendChild(spClone);
      } else {
        const sp = outDoc.createElement('score-part');
        sp.setAttribute('id', 'P1');
        const pn = outDoc.createElement('part-name');
        pn.textContent = pInfo.name;
        sp.appendChild(pn);
        partList.appendChild(sp);
      }
      outRoot.appendChild(partList);

      const newPart = outDoc.importNode(partEl, true);
      newPart.setAttribute('id', 'P1');

      // Copy global tempo / rehearsal / repeat barlines from Part 1 if missing in lower parts
      if (copyGlobalDirections && idx > 0) {
        const newMeasures = getDirectChildren(newPart, 'measure');
        newMeasures.forEach((mEl, mIdx) => {
          const mMaster = masterMeasures[mIdx];
          if (!mMaster) return;

          // Copy rehearsal & tempo directions from master
          getDirectChildren(mMaster, 'direction').forEach(dir => {
            const hasReh = !!dir.querySelector('rehearsal');
            const hasTempo = !!dir.querySelector('sound[tempo]');
            if (hasReh && !mEl.querySelector('rehearsal')) {
              const firstNote = mEl.querySelector('note');
              mEl.insertBefore(outDoc.importNode(dir, true), firstNote || null);
            } else if (hasTempo && !mEl.querySelector('sound[tempo]')) {
              const firstNote = mEl.querySelector('note');
              mEl.insertBefore(outDoc.importNode(dir, true), firstNote || null);
            }
          });

          // Copy repeat/ending barlines if missing
          getDirectChildren(mMaster, 'barline').forEach(bl => {
            if (bl.querySelector('repeat, ending')) {
              const loc = bl.getAttribute('location') || 'right';
              const exists = Array.from(getDirectChildren(mEl, 'barline')).some(
                x => (x.getAttribute('location') || 'right') === loc && x.querySelector('repeat, ending')
              );
              if (!exists) {
                if (loc === 'left') mEl.insertBefore(outDoc.importNode(bl, true), mEl.firstChild);
                else mEl.appendChild(outDoc.importNode(bl, true));
              }
            }
          });
        });
      }

      outRoot.appendChild(newPart);
      const safeName = (info.title + '_' + pInfo.name).replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_');
      results.push({
        partId: pInfo.id,
        partName: pInfo.name,
        filename: `${safeName}.musicxml`,
        xmlText: serializeMusicXML(outDoc)
      });
    });

    return results;
  }

  // =========================================================================
  // 5. Extract Specific Measure Range into a Standalone Valid MusicXML File
  // =========================================================================
  function extractMeasureSlice(doc, startM, endM, selectedPartIds, renumberFrom1) {
    const info = getScoreInfo(doc);
    const srcRoot = doc.documentElement;
    const partEls = getDirectChildren(srcRoot, 'part');

    const sIdx = Math.max(0, startM - 1);
    const eIdx = Math.min(info.maxMeasures - 1, endM - 1);
    if (sIdx > eIdx) throw new Error('起始小節不可大於結束小節。');

    const outDoc = document.implementation.createDocument(null, 'score-partwise', null);
    const outRoot = outDoc.documentElement;
    outRoot.setAttribute('version', srcRoot.getAttribute('version') || '4.0');

    ['work', 'movement-number', 'movement-title', 'identification', 'defaults'].forEach(tag => {
      getDirectChildren(srcRoot, tag).forEach(el => {
        outRoot.appendChild(outDoc.importNode(el, true));
      });
    });

    // Annotate title with measure range
    let workEl = outRoot.querySelector('work');
    if (!workEl) { workEl = outDoc.createElement('work'); outRoot.insertBefore(workEl, outRoot.firstChild); }
    let wt = workEl.querySelector('work-title');
    if (!wt) { wt = outDoc.createElement('work-title'); workEl.appendChild(wt); }
    wt.textContent = `${info.title} (m.${startM}-${endM})`;

    const partList = outDoc.createElement('part-list');
    const keptParts = [];

    partEls.forEach((partEl, idx) => {
      const pInfo = info.parts[idx];
      if (selectedPartIds && selectedPartIds.length > 0 && !selectedPartIds.includes(pInfo.id)) return;
      keptParts.push({ partEl, pInfo });
    });

    if (keptParts.length === 0) throw new Error('請至少勾選一個聲部。');

    if (keptParts.length > 1) {
      const pgStart = outDoc.createElement('part-group');
      pgStart.setAttribute('type', 'start');
      pgStart.setAttribute('number', '1');
      const sym = outDoc.createElement('group-symbol');
      sym.textContent = 'bracket';
      pgStart.appendChild(sym);
      partList.appendChild(pgStart);
    }

    const outParts = [];
    keptParts.forEach(({ partEl, pInfo }, newIdx) => {
      const newId = 'P' + (newIdx + 1);
      const srcSp = srcRoot.querySelector(`part-list > score-part[id="${pInfo.id}"]`);
      const spClone = srcSp ? outDoc.importNode(srcSp, true) : outDoc.createElement('score-part');
      spClone.setAttribute('id', newId);
      partList.appendChild(spClone);

      // Trace active attributes & tempo up to sIdx
      const srcMeasures = getDirectChildren(partEl, 'measure');
      let lastDiv = null, lastKey = null, lastTime = null, lastClef = null, lastTranspose = null, lastTempo = null;
      for (let i = 0; i <= sIdx && i < srcMeasures.length; i++) {
        const m = srcMeasures[i];
        const a = m.querySelector('attributes');
        if (a) {
          if (a.querySelector('divisions')) lastDiv = a.querySelector('divisions');
          if (a.querySelector('key')) lastKey = a.querySelector('key');
          if (a.querySelector('time')) lastTime = a.querySelector('time');
          if (a.querySelector('clef')) lastClef = a.querySelector('clef');
          if (a.querySelector('transpose')) lastTranspose = a.querySelector('transpose');
        }
        const sTempo = m.querySelector('sound[tempo]');
        if (sTempo) lastTempo = sTempo.getAttribute('tempo');
      }

      const newPart = outDoc.createElement('part');
      newPart.setAttribute('id', newId);

      for (let i = sIdx; i <= eIdx && i < srcMeasures.length; i++) {
        const mClone = outDoc.importNode(srcMeasures[i], true);
        if (renumberFrom1) {
          mClone.setAttribute('number', String(i - sIdx + 1));
        }

        // Inject inherited attributes into the first sliced measure
        if (i === sIdx) {
          let attr = mClone.querySelector('attributes');
          if (!attr) {
            attr = outDoc.createElement('attributes');
            mClone.insertBefore(attr, mClone.firstChild);
          }
          if (!attr.querySelector('divisions') && lastDiv) attr.appendChild(outDoc.importNode(lastDiv, true));
          if (!attr.querySelector('key') && lastKey) attr.appendChild(outDoc.importNode(lastKey, true));
          if (!attr.querySelector('time') && lastTime) attr.appendChild(outDoc.importNode(lastTime, true));
          if (!attr.querySelector('clef') && lastClef) attr.appendChild(outDoc.importNode(lastClef, true));
          if (!attr.querySelector('transpose') && lastTranspose) attr.appendChild(outDoc.importNode(lastTranspose, true));

          if (newIdx === 0 && lastTempo && !mClone.querySelector('sound[tempo]')) {
            const dir = outDoc.createElement('direction');
            dir.setAttribute('placement', 'above');
            const dt = outDoc.createElement('direction-type');
            const w = outDoc.createElement('words');
            w.textContent = `m.${startM} (♩=${lastTempo})`;
            dt.appendChild(w);
            const snd = outDoc.createElement('sound');
            snd.setAttribute('tempo', lastTempo);
            dir.appendChild(dt);
            dir.appendChild(snd);
            const firstNote = mClone.querySelector('note');
            mClone.insertBefore(dir, firstNote || null);
          }

          // Clean dangling tie-stop on the very first note of slice
          const firstNote = mClone.querySelector('note');
          if (firstNote) {
            firstNote.querySelectorAll('tie[type="stop"], notations > tied[type="stop"]').forEach(t => t.remove());
          }
        }

        // Clean dangling tie-start on the very last note of slice & add final barline
        if (i === eIdx) {
          const notes = getDirectChildren(mClone, 'note');
          if (notes.length > 0) {
            const lastNote = notes[notes.length - 1];
            lastNote.querySelectorAll('tie[type="start"], notations > tied[type="start"]').forEach(t => t.remove());
          }
          if (!mClone.querySelector('barline[location="right"]')) {
            const bl = outDoc.createElement('barline');
            bl.setAttribute('location', 'right');
            const bs = outDoc.createElement('bar-style');
            bs.textContent = 'light-heavy';
            bl.appendChild(bs);
            mClone.appendChild(bl);
          }
        }

        newPart.appendChild(mClone);
      }

      outParts.push(newPart);
    });

    if (keptParts.length > 1) {
      const pgStop = outDoc.createElement('part-group');
      pgStop.setAttribute('type', 'stop');
      pgStop.setAttribute('number', '1');
      partList.appendChild(pgStop);
    }

    outRoot.appendChild(partList);
    outParts.forEach(p => outRoot.appendChild(p));

    const safeBase = info.title.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_');
    return {
      filename: `${safeBase}_m${startM}-${endM}.musicxml`,
      xmlText: serializeMusicXML(outDoc),
      measureCount: eIdx - sIdx + 1,
      partCount: outParts.length
    };
  }

  // =========================================================================
  // 6. Zero-Dependency Pure JS Uncompressed ZIP Builder (Store Method)
  // =========================================================================
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function buildZipBlob(files) {
    // files: [{ name: string, content: string }]
    const enc = new TextEncoder();
    const localChunks = [];
    const centralChunks = [];
    let offset = 0;

    files.forEach(file => {
      const nameBytes = enc.encode(file.name);
      const dataBytes = enc.encode(file.content);
      const crc = crc32(dataBytes);
      const size = dataBytes.length;

      // Local File Header (30 bytes + name)
      const lfh = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(lfh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
      lv.setUint16(8, 0, true);      // Store (no compression)
      lv.setUint16(10, 0, true);
      lv.setUint16(12, 0, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      lfh.set(nameBytes, 30);

      localChunks.push(lfh, dataBytes);

      // Central Directory File Header (46 bytes + name)
      const cdfh = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(cdfh.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, 0, true);
      cv.setUint16(14, 0, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      cdfh.set(nameBytes, 46);

      centralChunks.push(cdfh);
      offset += lfh.length + dataBytes.length;
    });

    const cdSize = centralChunks.reduce((s, c) => s + c.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return new Blob([...localChunks, ...centralChunks, eocd], { type: 'application/zip' });
  }

  function triggerDownload(filename, contentOrBlob, mime) {
    const blob = contentOrBlob instanceof Blob
      ? contentOrBlob
      : new Blob([contentOrBlob], { type: mime || 'application/xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 200);
  }

  global.MusicXmlEngine = {
    parseMusicXML,
    serializeMusicXML,
    getScoreInfo,
    auditScore,
    exportChunkSummary,
    mergePartFiles,
    splitFullScore,
    extractMeasureSlice,
    buildZipBlob,
    triggerDownload
  };
})(window);
