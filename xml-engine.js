(function(global) {
  'use strict';

  const STEP_SEMI = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

  // Melodic GM MIDI channels (strictly skip Channel 10 reserved for Percussion)
  const MELODIC_CHANNELS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16];

  // Strict MusicXML 4.0 XSD child ordering for <attributes>
  const ATTR_ORDER = [
    'footnote', 'level', 'divisions', 'key', 'time', 'staves',
    'part-symbol', 'instruments', 'clef', 'staff-details',
    'transpose', 'directive', 'measure-style'
  ];

  // Instrument pitch ranges (MIDI) for soft range auditing
  const INSTRUMENT_RANGES = [
    { match: /violin|vln|小提/i, min: 55, max: 100 },
    { match: /viola|vla|中提/i, min: 48, max: 91 },
    { match: /cello|violoncello|vc|大提/i, min: 36, max: 84 },
    { match: /bass|contrabass|cb|低音提|倍大提/i, min: 28, max: 72 },
    { match: /flute|長笛/i, min: 60, max: 96 },
    { match: /clarinet|單簧管/i, min: 50, max: 94 }
  ];

  // =========================================================================
  // Core XML & Filename Helpers
  // =========================================================================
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

  // Unified measure number helpers (preserving pickup measure number="0")
  function getMeasureNumberStr(mEl, fallbackIdx) {
    const attr = mEl.getAttribute('number');
    if (attr !== null && attr.trim() !== '') return attr.trim();
    return String(fallbackIdx + 1);
  }

  function parseMeasureNumberInt(numStr, fallbackIdx) {
    const m = String(numStr || '').trim().match(/^-?\d+/);
    if (m) return parseInt(m[0], 10);
    return (typeof fallbackIdx === 'number') ? (fallbackIdx + 1) : 1;
  }

  // Requirement 2: Smart Filename Base Extraction & Sanitization
  function sanitizeFilename(rawName, requiredExt) {
    let clean = String(rawName || '').trim()
      .replace(/[\\/:*?"<>|\r\n]+/g, '_')
      .replace(/\s+/g, ' ')
      .replace(/^[\s._-]+|[\s._-]+$/g, '');
    if (!clean) clean = 'score';

    if (requiredExt === '.musicxml') {
      if (!/\.(musicxml|xml)$/i.test(clean)) {
        clean += '.musicxml';
      }
    } else if (requiredExt === '.zip') {
      if (!/\.zip$/i.test(clean)) {
        clean += '.zip';
      }
    } else if (requiredExt && !clean.toLowerCase().endsWith(requiredExt.toLowerCase())) {
      clean += requiredExt;
    }
    return clean;
  }

  const TRAILING_SUFFIX_PATTERNS = [
    // Workflow / version / slice tags
    /(?:[_\-\s－—]+(?:Full[_\-\s]?Score|Full|Lite|edited|fixed|slice|part|parts|score|m\d+[_\-]\d+|P\d+|v\d+(?:\.\d+)*))$/i,
    /(?:[_\-\s－—]+(?:弦樂五部總譜|弦樂總譜|弦樂四重奏總譜|全總譜|總譜|全部分部譜|分部譜|分譜|簡化版|互動樂譜|修正版|定稿))$/i,
    // Parenthesized trailing tags like (Lite), (Violin 1), （分譜）
    /(?:\s*[（(]\s*(?:Lite|Full\s*Score|edited|Violin\s*[123I]*|Vln\.?\s*[123I]*|Viola|Vla\.?|Cello|Violoncello|Vc\.?|Contrabass|Bass|Cb\.?|分譜|總譜|簡化版)\s*[）)])$/i,
    // English instrument names
    /(?:[_\-\s－—]+(?:Violin|Vln\.?)\s*(?:[1234]|I{1,3}|IV)?)$/i,
    /(?:[_\-\s－—]+(?:Viola|Vla\.?|Violoncello|Cello|Vc\.?|Contrabass|Double[_\-\s]?Bass|Bass|Cb\.?|Flute|Oboe|Clarinet|Bassoon|Horn|Trumpet|Trombone|Tuba|Piano|Harp|Timpani|Strings)\s*(?:[1234]|I{1,3})?)$/i,
    // Chinese instrument / part names
    /(?:[_\-\s－—]+(?:第一小提琴|第二小提琴|第三小提琴|小提琴\s*[123一二三]?|一提|二提|三提|中提琴|中提|大提琴|大提|低音提琴|倍大提琴|低提|鋼琴|長笛|雙簧管|單簧管|低音管|法國號|小號|長號))$/i
  ];

  function deriveScoreBaseName(filename) {
    if (!filename) return 'score';
    // Strip path & extension
    let base = String(filename).replace(/^.*[\\/]/, '').trim();
    base = base.replace(/\.(musicxml|xml|mxl)$/i, '').trim();
    if (!base) return 'score';

    // Iteratively peel off trailing instrument/workflow suffixes without emptying the string
    let changed = true;
    let guard = 0;
    while (changed && guard < 10) {
      changed = false;
      guard++;
      for (let i = 0; i < TRAILING_SUFFIX_PATTERNS.length; i++) {
        const next = base.replace(TRAILING_SUFFIX_PATTERNS[i], '').replace(/[_\-\s－—]+$/, '').trim();
        if (next && next !== base) {
          base = next;
          changed = true;
          break;
        }
      }
    }
    return base || 'score';
  }

  function getScoreInfo(doc) {
    const root = doc.documentElement;
    const title = textOf(root, 'work > work-title') || textOf(root, 'movement-title') || '未命名樂譜';
    const composer = textOf(root, 'identification > creator[type="composer"]') || '';
    const partList = root.querySelector('part-list');
    const scoreParts = partList ? Array.from(partList.querySelectorAll('score-part')) : [];
    const partEls = getDirectChildren(root, 'part');

    let minMeasureNum = Infinity;
    let maxMeasureNum = -Infinity;
    let hasPickup = false;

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

      measures.forEach((mEl, mIdx) => {
        const mStr = getMeasureNumberStr(mEl, mIdx);
        const mInt = parseMeasureNumberInt(mStr, mIdx);
        if (mInt < minMeasureNum) minMeasureNum = mInt;
        if (mInt > maxMeasureNum) maxMeasureNum = mInt;
        if (mStr === '0' || mEl.getAttribute('implicit') === 'yes') hasPickup = true;
      });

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
    if (!isFinite(minMeasureNum)) minMeasureNum = 1;
    if (!isFinite(maxMeasureNum)) maxMeasureNum = Math.max(1, maxMeasures);

    return {
      title,
      composer,
      parts,
      maxMeasures,
      minMeasureNum,
      maxMeasureNum,
      hasPickup
    };
  }

  function pitchToName(step, alter, octave) {
    const acc = alter === 1 ? '#' : (alter === 2 ? '##' : (alter === -1 ? 'b' : (alter === -2 ? 'bb' : '')));
    return step + acc + octave;
  }

  function pitchKeyFromNote(nEl) {
    const pEl = nEl.querySelector('pitch');
    if (!pEl) return null;
    const step = textOf(pEl, 'step');
    const alter = parseInt(textOf(pEl, 'alter') || '0', 10);
    const oct = parseInt(textOf(pEl, 'octave') || '4', 10);
    return `${step}:${alter}:${oct}`;
  }

  function noteToMidi(nEl, transposeOct, transposeChro) {
    const pEl = nEl.querySelector('pitch');
    if (!pEl) return null;
    const step = textOf(pEl, 'step');
    const alter = parseInt(textOf(pEl, 'alter') || '0', 10);
    const oct = parseInt(textOf(pEl, 'octave') || '4', 10);
    return (oct + 1 + (transposeOct || 0)) * 12 + (STEP_SEMI[step] || 0) + alter + (transposeChro || 0);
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

  function sortAttributesChildren(attrEl) {
    const children = Array.from(attrEl.children);
    children.sort((a, b) => {
      const ia = ATTR_ORDER.indexOf(a.tagName);
      const ib = ATTR_ORDER.indexOf(b.tagName);
      const oa = ia === -1 ? 999 : ia;
      const ob = ib === -1 ? 999 : ib;
      return oa - ob;
    });
    children.forEach(c => attrEl.appendChild(c));
  }

  // =========================================================================
  // 1. Automated Score Audit (V1.1: Pickup m.0 + <forward> + Per-Voice Leap)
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
      const isContrabass = /contrabass|double bass|\bcb\b|低音提|倍大提/i.test(pInfo.name);
      if (isContrabass && pInfo.transposeOct === 0) {
        issues.push({
          severity: 'warn',
          part: pInfo.name,
          measure: String(info.minMeasureNum),
          type: '低音提琴移調缺漏',
          detail: '未偵測到 <transpose><octave-change>-1</octave-change>，播放器可能會高八度發聲。'
        });
      }

      const measures = getDirectChildren(partEl, 'measure');
      let divisions = 1;
      let timeBeats = 4;
      let timeBeatType = 4;
      // Bug 3 Fix: Track previous MIDI per voice independently
      const prevMidiByVoice = {};

      measures.forEach((mEl, mIdx) => {
        // Bug 2 Fix: Always use actual XML measure number (preserving "0")
        const mNum = getMeasureNumberStr(mEl, mIdx);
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
        const hasPickupAttr = mEl.getAttribute('implicit') === 'yes' || mNum === '0';

        // Bug 3 Fix: Cursor-based tracking handling <note>, <chord>, <backup>, <forward>
        let cursor = 0;
        let lastNoteStart = 0;
        let lastActiveVoice = null;
        const voiceMaxEnd = {};

        for (let i = 0; i < mEl.children.length; i++) {
          const el = mEl.children[i];
          if (el.tagName === 'note') {
            if (el.querySelector('grace')) continue;
            const isChord = !!el.querySelector('chord');
            const voice = textOf(el, 'voice') || '1';
            const dur = parseInt(textOf(el, 'duration') || '0', 10);
            const start = isChord ? lastNoteStart : cursor;
            const end = start + dur;

            voiceMaxEnd[voice] = Math.max(voiceMaxEnd[voice] || 0, end);
            if (!isChord) {
              lastNoteStart = start;
              cursor = end;
              lastActiveVoice = voice;
            }

            const pitchEl = el.querySelector('pitch');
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
                  detail: `v${voice} 音符 ${pitchToName(step, alter, octave)} (MIDI ${soundingMidi}) 超出 ${pInfo.name} 常見範圍，疑似譜號或八度誤判。`
                });
              }

              const prevV = prevMidiByVoice[voice];
              if (!isChord && prevV !== undefined && Math.abs(soundingMidi - prevV) >= 19) {
                issues.push({
                  severity: 'info',
                  part: pInfo.name,
                  measure: mNum,
                  type: '異常大跳',
                  detail: `v${voice} 與前音相差 ${Math.abs(soundingMidi - prevV)} 半音（至 ${pitchToName(step, alter, octave)}），建議核對原譜八度。`
                });
              }
              if (!isChord) prevMidiByVoice[voice] = soundingMidi;
            }
          } else if (el.tagName === 'backup') {
            const dur = parseInt(textOf(el, 'duration') || '0', 10);
            cursor = Math.max(0, cursor - dur);
            lastActiveVoice = null;
          } else if (el.tagName === 'forward') {
            const dur = parseInt(textOf(el, 'duration') || '0', 10);
            const fVoice = textOf(el, 'voice');
            cursor += dur;
            if (fVoice) {
              voiceMaxEnd[fVoice] = Math.max(voiceMaxEnd[fVoice] || 0, cursor);
            } else if (lastActiveVoice) {
              voiceMaxEnd[lastActiveVoice] = Math.max(voiceMaxEnd[lastActiveVoice] || 0, cursor);
            }
          }
        }

        // Verify each voice's end position against time signature
        Object.keys(voiceMaxEnd).forEach(v => {
          const actualQuarterBeats = voiceMaxEnd[v] / divisions;
          if (Math.abs(actualQuarterBeats - expectedQuarterBeats) > 0.02) {
            const isEdgePickup = (mIdx === 0 || mIdx === measures.length - 1) && actualQuarterBeats < expectedQuarterBeats;
            if (!hasPickupAttr && !isEdgePickup) {
              issues.push({
                severity: 'err',
                part: pInfo.name,
                measure: mNum,
                type: '小節拍數異常',
                detail: `聲部 v${v} 結尾位於 ${actualQuarterBeats.toFixed(2)} 拍，應為 ${expectedQuarterBeats.toFixed(2)} 拍（${timeBeats}/${timeBeatType}）。`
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
  // 2. Compact AI Text Summary Exporter (V1.1: Pickup m.0 + <forward> + Voice)
  // =========================================================================
  function exportChunkSummary(doc, startM, endM, selectedPartIds) {
    const info = getScoreInfo(doc);
    const partEls = getDirectChildren(doc.documentElement, 'part');
    const lines = [];
    lines.push(`=== 樂譜文字索引摘要｜${info.title}（m.${startM}–${endM}）===`);
    lines.push(`格式說明：m.小節: [動態/文字] @拍點:音高/時值(標記) | 拍點以四分音符=1拍計算（含弱起小節 m.0 與多聲部 forward）`);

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
        const mNumStr = getMeasureNumberStr(mEl, mIdx);
        const mNumInt = parseMeasureNumberInt(mNumStr, mIdx);
        if (mNumInt < startM || mNumInt > endM) return;

        let cursor = 0;
        let lastNoteStart = 0;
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
            const voice = textOf(el, 'voice') || '1';
            const dur = parseInt(textOf(el, 'duration') || '0', 10);
            const durBeats = dur / divisions;
            const durLbl = beatsToLabel(durBeats);
            const start = isChord ? lastNoteStart : cursor;
            const beat = 1.0 + start / divisions;
            const beatStr = Math.abs(beat - Math.round(beat)) < 1e-4 ? String(Math.round(beat)) : beat.toFixed(2).replace(/0+$/, '');
            const vTag = voice !== '1' ? `v${voice}:` : '';

            if (el.querySelector('rest')) {
              tokens.push(`@${beatStr}:${vTag}R/${durLbl}`);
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
              const prefix = isChord ? '+' : `@${beatStr}:${vTag}`;
              tokens.push(`${prefix}${pitchToName(step, alter, oct)}/${durLbl}${fStr}`);
            }
            if (!isChord) {
              lastNoteStart = start;
              cursor = start + dur;
            }
          } else if (el.tagName === 'backup') {
            const dur = parseInt(textOf(el, 'duration') || '0', 10);
            cursor = Math.max(0, cursor - dur);
            tokens.push('[backup]');
          } else if (el.tagName === 'forward') {
            const dur = parseInt(textOf(el, 'duration') || '0', 10);
            cursor += dur;
            tokens.push(`[forward+${beatsToLabel(dur / divisions)}]`);
          }
        }
        lines.push(`m.${mNumStr}: ` + tokens.join(' '));
      });
    });

    return lines.join('\n');
  }

  // =========================================================================
  // 3. Merge Multiple Part Files (V1.1: Instrument ID Map + Skip Ch.10)
  // =========================================================================
  function mergePartFiles(entries, options) {
    if (!entries || entries.length === 0) {
      throw new Error('請至少加入 1 份分部譜 .musicxml 檔案。');
    }
    const masterIdx = Math.max(0, Math.min(entries.length - 1, options.masterIndex || 0));
    const masterDoc = parseMusicXML(entries[masterIdx].xmlText);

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

    entries.forEach((entry) => {
      const srcDoc = parseMusicXML(entry.xmlText);
      const srcRoot = srcDoc.documentElement;
      const srcParts = getDirectChildren(srcRoot, 'part');
      if (srcParts.length === 0) {
        warnings.push(`${entry.filename} 未包含任何 <part> 聲部，已略過。`);
        return;
      }

      const partIdxToUse = entry.partIndex || 0;
      const srcPart = srcParts[partIdxToUse] || srcParts[0];
      const oldPartId = srcPart.getAttribute('id');
      const seqIdx = partsToAppend.length;
      const newPartId = 'P' + (seqIdx + 1);

      const mCount = getDirectChildren(srcPart, 'measure').length;
      if (expectedMeasures === null) expectedMeasures = mCount;
      else if (mCount !== expectedMeasures) {
        warnings.push(`小節數差異：${entry.name} 為 ${mCount} 小節（基準為 ${expectedMeasures} 小節）。`);
      }

      // Bug 1(a) Fix: Build unified oldInstId -> newInstId mapping for this part
      const instIdMap = new Map();
      let instSeq = 0;
      function mapInstId(oldInstId) {
        const key = (oldInstId || '').trim();
        if (!key) {
          instSeq++;
          return `${newPartId}-I${instSeq}`;
        }
        if (!instIdMap.has(key)) {
          instSeq++;
          instIdMap.set(key, `${newPartId}-I${instSeq}`);
        }
        return instIdMap.get(key);
      }

      const srcSp = srcRoot.querySelector(`part-list > score-part[id="${oldPartId}"]`);
      let newSp;
      if (srcSp) {
        newSp = outDoc.importNode(srcSp, true);
        newSp.setAttribute('id', newPartId);

        // First register IDs from score-instrument, then update midi-device & midi-instrument consistently
        newSp.querySelectorAll('score-instrument').forEach(node => {
          node.setAttribute('id', mapInstId(node.getAttribute('id')));
        });
        newSp.querySelectorAll('midi-device, midi-instrument').forEach(node => {
          const mapped = mapInstId(node.getAttribute('id'));
          node.setAttribute('id', mapped);
        });

        // Bug 1(b) Fix: Assign MIDI channel skipping Channel 10 (GM Percussion)
        const assignedChannel = MELODIC_CHANNELS[seqIdx % MELODIC_CHANNELS.length];
        newSp.querySelectorAll('midi-instrument > midi-channel').forEach(ch => {
          ch.textContent = String(assignedChannel);
        });
      } else {
        newSp = outDoc.createElement('score-part');
        newSp.setAttribute('id', newPartId);
      }

      let pn = newSp.querySelector('part-name');
      if (!pn) { pn = outDoc.createElement('part-name'); newSp.appendChild(pn); }
      pn.textContent = entry.name || `Part ${seqIdx + 1}`;

      let pa = newSp.querySelector('part-abbreviation');
      if (!pa) { pa = outDoc.createElement('part-abbreviation'); newSp.appendChild(pa); }
      pa.textContent = entry.abbr || pn.textContent.slice(0, 6);

      partList.appendChild(newSp);

      // Import part measures & synchronize internal <instrument id="..."> references
      const newPart = outDoc.importNode(srcPart, true);
      newPart.setAttribute('id', newPartId);
      newPart.querySelectorAll('instrument[id]').forEach(instEl => {
        const oldRef = instEl.getAttribute('id');
        if (oldRef) {
          instEl.setAttribute('id', mapInstId(oldRef));
        }
      });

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
  // 4. Split Full Score into Independent Part MusicXML Files (V1.1: Custom Names)
  // =========================================================================
  function splitFullScore(doc, selectedPartIds, copyGlobalDirections, options) {
    const info = getScoreInfo(doc);
    const srcRoot = doc.documentElement;
    const partEls = getDirectChildren(srcRoot, 'part');
    const masterPart = partEls[0];
    const masterMeasures = masterPart ? getDirectChildren(masterPart, 'measure') : [];
    const opts = options || {};
    const prefix = (opts.prefix && opts.prefix.trim()) ? opts.prefix.trim() : deriveScoreBaseName(info.title);
    const customNamesByPartId = opts.customNamesByPartId || {};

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

      if (copyGlobalDirections && idx > 0) {
        const newMeasures = getDirectChildren(newPart, 'measure');
        newMeasures.forEach((mEl, mIdx) => {
          const mMaster = masterMeasures[mIdx];
          if (!mMaster) return;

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
      const rawFilename = customNamesByPartId[pInfo.id] || `${prefix}_${pInfo.name}.musicxml`;
      results.push({
        partId: pInfo.id,
        partName: pInfo.name,
        filename: sanitizeFilename(rawFilename, '.musicxml'),
        xmlText: serializeMusicXML(outDoc)
      });
    });

    return results;
  }

  // =========================================================================
  // 5. Extract Specific Measure Slice (V1.1: m.0 + XSD <attributes> + Multi-Voice/Chord Tie Cleanup)
  // =========================================================================
  function cleanDanglingSliceBoundaryTies(firstMeasure, lastMeasure) {
    // Clean unpaired tie-stop in firstMeasure (all voices & chord notes)
    if (firstMeasure) {
      const startedInFirst = new Set(); // "voice|pitchKey"
      for (let i = 0; i < firstMeasure.children.length; i++) {
        const el = firstMeasure.children[i];
        if (el.tagName !== 'note' || el.querySelector('grace')) continue;
        const v = textOf(el, 'voice') || '1';
        const pk = pitchKeyFromNote(el);
        if (!pk) continue;
        const key = v + '|' + pk;
        const hasStop = !!el.querySelector('tie[type="stop"]') || !!el.querySelector('notations > tied[type="stop"]');
        if (hasStop && !startedInFirst.has(key)) {
          el.querySelectorAll('tie[type="stop"], notations > tied[type="stop"]').forEach(t => t.remove());
        }
        if (el.querySelector('tie[type="start"]') || el.querySelector('notations > tied[type="start"]')) {
          startedInFirst.add(key);
        } else if (hasStop && startedInFirst.has(key)) {
          startedInFirst.delete(key);
        }
      }
    }

    // Clean unpaired tie-start in lastMeasure (all voices & chord notes)
    if (lastMeasure) {
      // Track active open tie-start notes in lastMeasure; any still open at end of bar are dangling!
      const openStarts = new Map(); // "voice|pitchKey" -> [noteEl, ...]
      for (let i = 0; i < lastMeasure.children.length; i++) {
        const el = lastMeasure.children[i];
        if (el.tagName !== 'note' || el.querySelector('grace')) continue;
        const v = textOf(el, 'voice') || '1';
        const pk = pitchKeyFromNote(el);
        if (!pk) continue;
        const key = v + '|' + pk;

        if (el.querySelector('tie[type="stop"]') || el.querySelector('notations > tied[type="stop"]')) {
          openStarts.delete(key);
        }
        if (el.querySelector('tie[type="start"]') || el.querySelector('notations > tied[type="start"]')) {
          if (!openStarts.has(key)) openStarts.set(key, []);
          openStarts.get(key).push(el);
        }
      }
      openStarts.forEach(noteList => {
        noteList.forEach(nEl => {
          nEl.querySelectorAll('tie[type="start"], notations > tied[type="start"]').forEach(t => t.remove());
        });
      });
    }
  }

  function extractMeasureSlice(doc, startM, endM, selectedPartIds, renumberFrom1, customFilename) {
    const info = getScoreInfo(doc);
    const srcRoot = doc.documentElement;
    const partEls = getDirectChildren(srcRoot, 'part');

    if (startM > endM) throw new Error('起始小節不可大於結束小節。');

    const outDoc = document.implementation.createDocument(null, 'score-partwise', null);
    const outRoot = outDoc.documentElement;
    outRoot.setAttribute('version', srcRoot.getAttribute('version') || '4.0');

    ['work', 'movement-number', 'movement-title', 'identification', 'defaults'].forEach(tag => {
      getDirectChildren(srcRoot, tag).forEach(el => {
        outRoot.appendChild(outDoc.importNode(el, true));
      });
    });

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
    let actualMeasureCount = 0;

    keptParts.forEach(({ partEl, pInfo }, newIdx) => {
      const newId = 'P' + (newIdx + 1);
      const srcSp = srcRoot.querySelector(`part-list > score-part[id="${pInfo.id}"]`);
      const spClone = srcSp ? outDoc.importNode(srcSp, true) : outDoc.createElement('score-part');
      spClone.setAttribute('id', newId);
      partList.appendChild(spClone);

      const srcMeasures = getDirectChildren(partEl, 'measure');
      // Bug 2 Fix: Locate indices by actual XML measure number (supporting number="0")
      const matchedIndices = [];
      srcMeasures.forEach((m, i) => {
        const mInt = parseMeasureNumberInt(getMeasureNumberStr(m, i), i);
        if (mInt >= startM && mInt <= endM) matchedIndices.push(i);
      });
      if (matchedIndices.length === 0) {
        throw new Error(`在聲部 ${pInfo.name} 中找不到 m.${startM}–${endM} 區間的小節。`);
      }

      const sIdx = matchedIndices[0];
      const eIdx = matchedIndices[matchedIndices.length - 1];
      actualMeasureCount = Math.max(actualMeasureCount, matchedIndices.length);

      // Trace all active attributes & tempo up to sIdx
      let lastDiv = null, lastKey = null, lastTime = null, lastStaves = null, lastClefs = [], lastTranspose = null, lastTempo = null;
      for (let i = 0; i <= sIdx && i < srcMeasures.length; i++) {
        const m = srcMeasures[i];
        const a = m.querySelector('attributes');
        if (a) {
          if (a.querySelector('divisions')) lastDiv = a.querySelector('divisions');
          if (a.querySelector('key')) lastKey = a.querySelector('key');
          if (a.querySelector('time')) lastTime = a.querySelector('time');
          if (a.querySelector('staves')) lastStaves = a.querySelector('staves');
          const clefs = getDirectChildren(a, 'clef');
          if (clefs.length > 0) lastClefs = clefs;
          if (a.querySelector('transpose')) lastTranspose = a.querySelector('transpose');
        }
        const sTempo = m.querySelector('sound[tempo]');
        if (sTempo) lastTempo = sTempo.getAttribute('tempo');
      }

      const newPart = outDoc.createElement('part');
      newPart.setAttribute('id', newId);

      const firstIsPickup = getMeasureNumberStr(srcMeasures[sIdx], sIdx) === '0' || srcMeasures[sIdx].getAttribute('implicit') === 'yes';
      const clonedMeasures = [];

      matchedIndices.forEach((origIdx, slicePos) => {
        const mClone = outDoc.importNode(srcMeasures[origIdx], true);
        if (renumberFrom1) {
          const newNum = firstIsPickup ? slicePos : (slicePos + 1);
          mClone.setAttribute('number', String(newNum));
        }

        // Bug 4(b) Fix: Inject inherited attributes & enforce strict MusicXML XSD order
        if (slicePos === 0) {
          let attr = mClone.querySelector('attributes');
          if (!attr) {
            attr = outDoc.createElement('attributes');
            mClone.insertBefore(attr, mClone.firstChild);
          }
          if (!attr.querySelector('divisions') && lastDiv) attr.appendChild(outDoc.importNode(lastDiv, true));
          if (!attr.querySelector('key') && lastKey) attr.appendChild(outDoc.importNode(lastKey, true));
          if (!attr.querySelector('time') && lastTime) attr.appendChild(outDoc.importNode(lastTime, true));
          if (!attr.querySelector('staves') && lastStaves) attr.appendChild(outDoc.importNode(lastStaves, true));
          if (getDirectChildren(attr, 'clef').length === 0 && lastClefs.length > 0) {
            lastClefs.forEach(c => attr.appendChild(outDoc.importNode(c, true)));
          }
          if (!attr.querySelector('transpose') && lastTranspose) attr.appendChild(outDoc.importNode(lastTranspose, true));
          sortAttributesChildren(attr);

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
        }

        if (slicePos === matchedIndices.length - 1) {
          if (!mClone.querySelector('barline[location="right"]')) {
            const bl = outDoc.createElement('barline');
            bl.setAttribute('location', 'right');
            const bs = outDoc.createElement('bar-style');
            bs.textContent = 'light-heavy';
            bl.appendChild(bs);
            mClone.appendChild(bl);
          }
        }

        clonedMeasures.push(mClone);
        newPart.appendChild(mClone);
      });

      // Bug 4(c) Fix: Multi-voice & chord-aware dangling tie cleanup on slice boundaries
      cleanDanglingSliceBoundaryTies(clonedMeasures[0], clonedMeasures[clonedMeasures.length - 1]);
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

    const defaultBase = deriveScoreBaseName(info.title);
    const outFilename = sanitizeFilename(customFilename || `${defaultBase}_m${startM}-${endM}`, '.musicxml');
    return {
      filename: outFilename,
      xmlText: serializeMusicXML(outDoc),
      measureCount: actualMeasureCount,
      partCount: outParts.length
    };
  }

  // =========================================================================
  // 6. Requirement 3: Amateur Orchestra "Lite" Simplification Engine
  // =========================================================================
  function decomposeDuration(durDivs, divisions) {
    // Decompose any integer duration (in divisions) into valid MusicXML note type + dots
    const candidates = [
      { mult: 4.0,   type: 'whole',   dots: 0 },
      { mult: 3.0,   type: 'half',    dots: 1 },
      { mult: 2.0,   type: 'half',    dots: 0 },
      { mult: 1.5,   type: 'quarter', dots: 1 },
      { mult: 1.0,   type: 'quarter', dots: 0 },
      { mult: 0.75,  type: 'eighth',  dots: 1 },
      { mult: 0.5,   type: 'eighth',  dots: 0 },
      { mult: 0.375, type: '16th',    dots: 1 },
      { mult: 0.25,  type: '16th',    dots: 0 },
      { mult: 0.125, type: '32nd',    dots: 0 }
    ];

    const pieces = [];
    let rem = Math.round(durDivs);
    let safety = 0;
    while (rem > 0 && safety < 12) {
      safety++;
      let matched = null;
      for (let i = 0; i < candidates.length; i++) {
        const dVal = candidates[i].mult * divisions;
        if (Math.abs(dVal - Math.round(dVal)) < 1e-4) {
          const dInt = Math.round(dVal);
          if (dInt > 0 && dInt <= rem) {
            matched = { dur: dInt, type: candidates[i].type, dots: candidates[i].dots };
            break;
          }
        }
      }
      if (!matched) {
        // Fallback for unusual divisions: emit remaining duration as closest standard type
        const q = rem / divisions;
        let t = 'quarter';
        if (q >= 3.5) t = 'whole';
        else if (q >= 1.75) t = 'half';
        else if (q >= 0.85) t = 'quarter';
        else if (q >= 0.4) t = 'eighth';
        else t = '16th';
        pieces.push({ dur: rem, type: t, dots: 0 });
        rem = 0;
      } else {
        pieces.push(matched);
        rem -= matched.dur;
      }
    }
    return pieces;
  }

  function buildSimplifiedNoteEl(doc, templateNoteEl, durInfo, voiceStr, isChord, tieStart, tieStop) {
    const n = doc.createElement('note');
    if (isChord) {
      n.appendChild(doc.createElement('chord'));
    }

    if (!templateNoteEl || templateNoteEl.querySelector('rest')) {
      n.appendChild(doc.createElement('rest'));
    } else {
      const srcPitch = templateNoteEl.querySelector('pitch');
      if (srcPitch) {
        n.appendChild(doc.importNode(srcPitch, true));
      } else {
        n.appendChild(doc.createElement('rest'));
      }
    }

    const durEl = doc.createElement('duration');
    durEl.textContent = String(durInfo.dur);
    n.appendChild(durEl);

    if (tieStop) {
      const t = doc.createElement('tie');
      t.setAttribute('type', 'stop');
      n.appendChild(t);
    }
    if (tieStart) {
      const t = doc.createElement('tie');
      t.setAttribute('type', 'start');
      n.appendChild(t);
    }

    // Preserve instrument ref if present
    if (templateNoteEl) {
      const inst = templateNoteEl.querySelector('instrument');
      if (inst) n.appendChild(doc.importNode(inst, true));
    }

    const vEl = doc.createElement('voice');
    vEl.textContent = voiceStr;
    n.appendChild(vEl);

    const typeEl = doc.createElement('type');
    typeEl.textContent = durInfo.type;
    n.appendChild(typeEl);

    for (let d = 0; d < durInfo.dots; d++) {
      n.appendChild(doc.createElement('dot'));
    }

    // Preserve staff if present (multi-staff instruments)
    if (templateNoteEl) {
      const staffEl = templateNoteEl.querySelector('staff');
      if (staffEl) n.appendChild(doc.importNode(staffEl, true));
    }

    // Build clean <notations> preserving valid bowings / fingerings / articulations & new internal ties only
    const notations = doc.createElement('notations');
    let hasNotations = false;
    if (tieStop) {
      const td = doc.createElement('tied');
      td.setAttribute('type', 'stop');
      notations.appendChild(td);
      hasNotations = true;
    }
    if (tieStart) {
      const td = doc.createElement('tied');
      td.setAttribute('type', 'start');
      notations.appendChild(td);
      hasNotations = true;
    }
    if (templateNoteEl && !tieStop) {
      const srcTech = templateNoteEl.querySelector('notations > technical');
      if (srcTech) {
        notations.appendChild(doc.importNode(srcTech, true));
        hasNotations = true;
      }
      const srcArt = templateNoteEl.querySelector('notations > articulations');
      if (srcArt) {
        notations.appendChild(doc.importNode(srcArt, true));
        hasNotations = true;
      }
      const srcFerm = templateNoteEl.querySelector('notations > fermata');
      if (srcFerm) {
        notations.appendChild(doc.importNode(srcFerm, true));
        hasNotations = true;
      }
    }
    if (hasNotations) n.appendChild(notations);

    return n;
  }

  function cleanPartUnpairedTiesAndSlurs(partEl) {
    const measures = getDirectChildren(partEl, 'measure');
    // Pass 1: Remove any unpaired tie-stop & track open tie-start across the entire part
    const openTies = new Map(); // "voice|pitchKey" -> [noteEl, ...]
    const openSlurs = new Map(); // "voice|slurNum" -> [slurEl, ...]

    measures.forEach(mEl => {
      for (let i = 0; i < mEl.children.length; i++) {
        const el = mEl.children[i];
        if (el.tagName !== 'note' || el.querySelector('grace')) continue;
        const v = textOf(el, 'voice') || '1';
        const pk = pitchKeyFromNote(el);

        if (pk) {
          const tKey = v + '|' + pk;
          const hasStop = !!el.querySelector('tie[type="stop"]') || !!el.querySelector('notations > tied[type="stop"]');
          if (hasStop) {
            if (openTies.has(tKey)) {
              openTies.delete(tKey);
            } else {
              el.querySelectorAll('tie[type="stop"], notations > tied[type="stop"]').forEach(t => t.remove());
            }
          }
          if (el.querySelector('tie[type="start"]') || el.querySelector('notations > tied[type="start"]')) {
            if (!openTies.has(tKey)) openTies.set(tKey, []);
            openTies.get(tKey).push(el);
          }
        }

        // Check slurs
        el.querySelectorAll('notations > slur').forEach(slEl => {
          const stype = slEl.getAttribute('type');
          const snum = slEl.getAttribute('number') || '1';
          const sKey = v + '|' + snum;
          if (stype === 'start') {
            if (!openSlurs.has(sKey)) openSlurs.set(sKey, []);
            openSlurs.get(sKey).push(slEl);
          } else if (stype === 'stop') {
            if (openSlurs.has(sKey) && openSlurs.get(sKey).length > 0) {
              openSlurs.get(sKey).pop();
            } else {
              slEl.remove();
            }
          }
        });
      }
    });

    // Any remaining unclosed tie-starts or slur-starts are dangling -> remove cleanly
    openTies.forEach(list => {
      list.forEach(nEl => {
        nEl.querySelectorAll('tie[type="start"], notations > tied[type="start"]').forEach(t => t.remove());
      });
    });
    openSlurs.forEach(list => {
      list.forEach(slEl => slEl.remove());
    });
  }

  function generateLiteScore(doc, options) {
    const opts = Object.assign({
      gridMode: 'beat',        // 'beat' (1.0) | 'half_beat' (0.5) | 'half_bar' (2.0)
      onlyFastBeats: true,
      chordMode: 'top',        // 'top' | 'keep'
      restStartMode: 'keep_rest', // 'keep_rest' | 'first_note'
      selectedPartIds: null,
      startM: -999,
      endM: 999999,
      appendLiteTitle: true,
      customFilename: ''
    }, options || {});

    const targetQuarterBeats = opts.gridMode === 'half_beat' ? 0.5 : (opts.gridMode === 'half_bar' ? 2.0 : 1.0);

    // Clone the entire document safely
    const outDoc = parseMusicXML(serializeMusicXML(doc));
    const origAudit = auditScore(doc);
    const info = origAudit.info;
    const outRoot = outDoc.documentElement;

    if (opts.appendLiteTitle) {
      let workEl = outRoot.querySelector('work');
      if (!workEl) { workEl = outDoc.createElement('work'); outRoot.insertBefore(workEl, outRoot.firstChild); }
      let wt = workEl.querySelector('work-title');
      if (!wt) { wt = outDoc.createElement('work-title'); workEl.appendChild(wt); }
      const curT = (wt.textContent || info.title || '').trim();
      if (!/\(Lite\)/i.test(curT)) {
        wt.textContent = curT + ' (Lite)';
      }
    }

    const partEls = getDirectChildren(outRoot, 'part');

    partEls.forEach((partEl, pIdx) => {
      const pInfo = info.parts[pIdx];
      if (opts.selectedPartIds && opts.selectedPartIds.length > 0 && !opts.selectedPartIds.includes(pInfo.id)) {
        return;
      }

      const measures = getDirectChildren(partEl, 'measure');
      let divisions = 1;
      let divScale = 1;
      let timeBeats = 4;
      let timeBeatType = 4;

      // Check if we need to scale divisions (e.g. divisions=1 with half_beat=0.5)
      let needsScale = false;
      measures.forEach(mEl => {
        const dStr = textOf(mEl, 'attributes > divisions');
        if (dStr) {
          const dVal = parseInt(dStr, 10);
          if (Math.abs(dVal * targetQuarterBeats - Math.round(dVal * targetQuarterBeats)) > 1e-4) {
            needsScale = true;
          }
        }
      });
      if (needsScale) {
        divScale = 4;
        measures.forEach(mEl => {
          const dEl = mEl.querySelector('attributes > divisions');
          if (dEl) dEl.textContent = String(parseInt(dEl.textContent, 10) * divScale);
          mEl.querySelectorAll('note > duration, backup > duration, forward > duration').forEach(durEl => {
            durEl.textContent = String(parseInt(durEl.textContent, 10) * divScale);
          });
        });
      }

      let partWasModified = false;

      measures.forEach((mEl, mIdx) => {
        const attr = mEl.querySelector('attributes');
        if (attr) {
          const dStr = textOf(attr, 'divisions');
          if (dStr) divisions = parseInt(dStr, 10);
          const tb = textOf(attr, 'time > beats');
          const tbt = textOf(attr, 'time > beat-type');
          if (tb && tbt) {
            timeBeats = parseInt(tb, 10);
            timeBeatType = parseInt(tbt, 10);
          }
        }

        const mNumStr = getMeasureNumberStr(mEl, mIdx);
        const mNumInt = parseMeasureNumberInt(mNumStr, mIdx);
        if (mNumInt < opts.startM || mNumInt > opts.endM) return;

        const targetGridDivs = Math.max(1, Math.round(divisions * targetQuarterBeats));
        const expectedBarDivs = Math.round(divisions * timeBeats * (4 / timeBeatType));

        // Parse measure elements with exact cursor tracking
        const leadingMeta = []; // print, attributes, barline[left]
        const trailingMeta = []; // barline[right]
        const timedDirections = []; // { cursor, el }
        const voiceEvents = new Map(); // voice -> [{ start, end, dur, isRest, notes: [el,...] }]
        const voiceOrder = [];

        let cursor = 0;
        let lastNoteStart = 0;
        let lastEventByVoice = {};

        for (let i = 0; i < mEl.children.length; i++) {
          const el = mEl.children[i];
          const tag = el.tagName;
          if (tag === 'print' || tag === 'attributes') {
            leadingMeta.push(el);
          } else if (tag === 'barline') {
            if ((el.getAttribute('location') || 'right') === 'left') leadingMeta.push(el);
            else trailingMeta.push(el);
          } else if (tag === 'direction' || tag === 'sound' || tag === 'harmony') {
            timedDirections.push({ cursor, el });
          } else if (tag === 'backup') {
            const dur = parseInt(textOf(el, 'duration') || '0', 10);
            cursor = Math.max(0, cursor - dur);
          } else if (tag === 'forward') {
            const dur = parseInt(textOf(el, 'duration') || '0', 10);
            const fVoice = textOf(el, 'voice');
            if (fVoice) {
              if (!voiceEvents.has(fVoice)) { voiceEvents.set(fVoice, []); voiceOrder.push(fVoice); }
              voiceEvents.get(fVoice).push({ start: cursor, end: cursor + dur, dur, isRest: true, isForward: true, notes: [] });
            }
            cursor += dur;
          } else if (tag === 'note') {
            if (el.querySelector('grace')) continue;
            const isChord = !!el.querySelector('chord');
            const voice = textOf(el, 'voice') || '1';
            const dur = parseInt(textOf(el, 'duration') || '0', 10);
            const isRest = !!el.querySelector('rest');

            if (!voiceEvents.has(voice)) {
              voiceEvents.set(voice, []);
              voiceOrder.push(voice);
            }

            if (isChord && lastEventByVoice[voice]) {
              lastEventByVoice[voice].notes.push(el);
            } else {
              const ev = { start: cursor, end: cursor + dur, dur, isRest, isForward: false, notes: [el] };
              voiceEvents.get(voice).push(ev);
              lastEventByVoice[voice] = ev;
              lastNoteStart = cursor;
              cursor += dur;
            }
          }
        }

        if (voiceOrder.length === 0) return;

        // Decide per voice whether simplification is triggered
        let anyVoiceChanged = false;
        const rewrittenVoices = new Map();

        voiceOrder.forEach(voice => {
          const evs = voiceEvents.get(voice);
          // Sort chord notes inside each event by MIDI descending (index 0 = highest melody note)
          evs.forEach(ev => {
            if (!ev.isRest && ev.notes.length > 1) {
              ev.notes.sort((a, b) => (noteToMidi(b, pInfo.transposeOct, pInfo.transposeChro) || 0) - (noteToMidi(a, pInfo.transposeOct, pInfo.transposeChro) || 0));
            }
          });

          const hasFastNote = evs.some(ev => !ev.isRest && ev.dur < targetGridDivs);
          const hasChordToReduce = (opts.chordMode === 'top') && evs.some(ev => !ev.isRest && ev.notes.length > 1);

          // If onlyFastBeats is enabled AND this voice has no fast notes (and no chord to reduce), leave untouched
          if (opts.onlyFastBeats && !hasFastNote && !hasChordToReduce) {
            rewrittenVoices.set(voice, null); // null => preserve original voice events
            return;
          }

          // Determine actual measure span for this voice (respect pickup measures!)
          const voiceEnd = evs.reduce((mx, ev) => Math.max(mx, ev.end), 0);
          const voiceStart = evs.reduce((mn, ev) => Math.min(mn, ev.start), Infinity);
          const isPickup = mNumStr === '0' || mEl.getAttribute('implicit') === 'yes' || (mIdx === 0 && voiceEnd < expectedBarDivs);
          const spanEnd = isPickup ? voiceEnd : Math.min(expectedBarDivs, Math.max(voiceEnd, expectedBarDivs));

          const newSegments = []; // { start, end, isRest, anchorNotes: [el,...] }

          // If secondary voice starts after 0 (via <forward>), emit leading forward
          let t = (voiceStart > 0 && isFinite(voiceStart)) ? voiceStart : 0;
          if (t > 0) {
            newSegments.push({ start: 0, end: t, isForward: true, isRest: true, anchorNotes: [] });
          }

          while (t < spanEnd) {
            // Find event attacking at t, or sustaining across t
            const exactEv = evs.find(ev => !ev.isForward && ev.start === t);
            const sustainEv = exactEv || evs.find(ev => !ev.isForward && ev.start < t && ev.end > t);

            // Check if exactEv is a clean long note / rest >= targetGridDivs that lands cleanly on a grid boundary or end of bar
            if (exactEv && exactEv.dur >= targetGridDivs && (exactEv.end % targetGridDivs === 0 || exactEv.end === spanEnd)) {
              const keepNotes = exactEv.isRest
                ? [exactEv.notes[0]]
                : (opts.chordMode === 'top' ? [exactEv.notes[0]] : exactEv.notes.slice());
              newSegments.push({
                start: t,
                end: exactEv.end,
                isRest: exactEv.isRest,
                isForward: false,
                anchorNotes: keepNotes
              });
              t = exactEv.end;
              continue;
            }

            // Otherwise, quantize onto the next target grid slot [t, slotEnd)
            const nextGridBoundary = (Math.floor(t / targetGridDivs) + 1) * targetGridDivs;
            const slotEnd = Math.min(spanEnd, nextGridBoundary);

            // If onlyFastBeats is enabled, check whether this slot actually contains any fast note (< targetGridDivs)
            const slotEvents = evs.filter(ev => !ev.isForward && ev.start < slotEnd && ev.end > t);
            const slotHasFast = slotEvents.some(ev => !ev.isRest && ev.dur < targetGridDivs);

            if (opts.onlyFastBeats && !slotHasFast && exactEv && exactEv.end <= slotEnd) {
              // No fast notes in this slot -> preserve exact event
              const keepNotes = exactEv.isRest
                ? [exactEv.notes[0]]
                : (opts.chordMode === 'top' ? [exactEv.notes[0]] : exactEv.notes.slice());
              newSegments.push({
                start: t,
                end: exactEv.end,
                isRest: exactEv.isRest,
                isForward: false,
                anchorNotes: keepNotes
              });
              t = exactEv.end;
              continue;
            }

            // Pick anchor note for slot [t, slotEnd)
            let chosenEv = sustainEv;
            if (!chosenEv || chosenEv.isRest) {
              if (opts.restStartMode === 'first_note') {
                const firstReal = evs.find(ev => !ev.isForward && !ev.isRest && ev.start >= t && ev.start < slotEnd);
                if (firstReal) chosenEv = firstReal;
              }
            }

            if (!chosenEv || chosenEv.isRest) {
              newSegments.push({
                start: t,
                end: slotEnd,
                isRest: true,
                isForward: false,
                anchorNotes: []
              });
            } else {
              const keepNotes = (opts.chordMode === 'top') ? [chosenEv.notes[0]] : chosenEv.notes.slice();
              newSegments.push({
                start: t,
                end: slotEnd,
                isRest: false,
                isForward: false,
                anchorNotes: keepNotes
              });
            }

            t = slotEnd;
          }

          anyVoiceChanged = true;
          rewrittenVoices.set(voice, newSegments);
        });

        if (!anyVoiceChanged) return;
        partWasModified = true;

        // Rebuild the <measure> DOM cleanly: leadingMeta -> interleaved directions + voices -> trailingMeta
        while (mEl.firstChild) mEl.removeChild(mEl.firstChild);
        leadingMeta.forEach(el => mEl.appendChild(el));

        // Sort directions by cursor so they stay aligned with the simplified notes
        timedDirections.sort((a, b) => a.cursor - b.cursor);
        let dirIdx = 0;

        voiceOrder.forEach((voice, vPos) => {
          if (vPos > 0) {
            // Backup to start of measure before writing secondary voice
            const prevSegs = rewrittenVoices.get(voiceOrder[vPos - 1]);
            const prevEnd = prevSegs
              ? prevSegs.reduce((mx, s) => Math.max(mx, s.end), 0)
              : voiceEvents.get(voiceOrder[vPos - 1]).reduce((mx, e) => Math.max(mx, e.end), 0);
            if (prevEnd > 0) {
              const bk = outDoc.createElement('backup');
              const bd = outDoc.createElement('duration');
              bd.textContent = String(prevEnd);
              bk.appendChild(bd);
              mEl.appendChild(bk);
            }
          }

          const segs = rewrittenVoices.get(voice);
          if (segs === null) {
            // Preserve original voice events untouched
            const origEvs = voiceEvents.get(voice);
            origEvs.forEach(ev => {
              if (vPos === 0) {
                while (dirIdx < timedDirections.length && timedDirections[dirIdx].cursor <= ev.start) {
                  mEl.appendChild(timedDirections[dirIdx++].el);
                }
              }
              if (ev.isForward) {
                const fw = outDoc.createElement('forward');
                const fd = outDoc.createElement('duration');
                fd.textContent = String(ev.dur);
                const fv = outDoc.createElement('voice');
                fv.textContent = voice;
                fw.appendChild(fd);
                fw.appendChild(fv);
                mEl.appendChild(fw);
              } else {
                ev.notes.forEach(nEl => mEl.appendChild(nEl));
              }
            });
          } else {
            segs.forEach(seg => {
              if (vPos === 0) {
                while (dirIdx < timedDirections.length && timedDirections[dirIdx].cursor <= seg.start) {
                  mEl.appendChild(timedDirections[dirIdx++].el);
                }
              }
              if (seg.isForward) {
                const fw = outDoc.createElement('forward');
                const fd = outDoc.createElement('duration');
                fd.textContent = String(seg.end - seg.start);
                const fv = outDoc.createElement('voice');
                fv.textContent = voice;
                fw.appendChild(fd);
                fw.appendChild(fv);
                mEl.appendChild(fw);
              } else {
                const pieces = decomposeDuration(seg.end - seg.start, divisions);
                pieces.forEach((piece, pPos) => {
                  const tieStop = pPos > 0;
                  const tieStart = pPos < pieces.length - 1;
                  if (seg.isRest || seg.anchorNotes.length === 0) {
                    mEl.appendChild(buildSimplifiedNoteEl(outDoc, null, piece, voice, false, false, false));
                  } else {
                    seg.anchorNotes.forEach((anchorEl, cIdx) => {
                      mEl.appendChild(buildSimplifiedNoteEl(outDoc, anchorEl, piece, voice, cIdx > 0, tieStart, tieStop));
                    });
                  }
                });
              }
            });
          }
        });

        // Flush any remaining directions & trailing barlines
        while (dirIdx < timedDirections.length) {
          mEl.appendChild(timedDirections[dirIdx++].el);
        }
        trailingMeta.forEach(el => mEl.appendChild(el));
      });

      if (partWasModified) {
        cleanPartUnpairedTiesAndSlurs(partEl);
      }
    });

    // Mandatory post-audit
    const liteAudit = auditScore(outDoc);
    const origNotes = origAudit.totalNotes;
    const liteNotes = liteAudit.totalNotes;
    const reductionPct = origNotes > 0 ? Math.round(((origNotes - liteNotes) / origNotes) * 1000) / 10 : 0;

    // Preview comparison (up to first 8 measures of chosen range)
    const prevStart = Math.max(info.minMeasureNum, opts.startM);
    const prevEnd = Math.min(info.maxMeasureNum, Math.min(opts.endM, prevStart + 7));
    const previewOrig = exportChunkSummary(doc, prevStart, prevEnd, opts.selectedPartIds);
    const previewLite = exportChunkSummary(outDoc, prevStart, prevEnd, opts.selectedPartIds);

    const outFilename = sanitizeFilename(opts.customFilename || `${deriveScoreBaseName(info.title)}_Lite`, '.musicxml');
    return {
      filename: outFilename,
      xmlText: serializeMusicXML(outDoc),
      origNotes,
      liteNotes,
      reductionPct,
      audit: liteAudit,
      previewOrig,
      previewLite
    };
  }

  // =========================================================================
  // 7. Zero-Dependency Pure JS Uncompressed ZIP Builder (Store Method)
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
    const enc = new TextEncoder();
    const localChunks = [];
    const centralChunks = [];
    let offset = 0;

    files.forEach(file => {
      const nameBytes = enc.encode(file.name);
      const dataBytes = enc.encode(file.content);
      const crc = crc32(dataBytes);
      const size = dataBytes.length;

      const lfh = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(lfh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint16(10, 0, true);
      lv.setUint16(12, 0, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      lfh.set(nameBytes, 30);

      localChunks.push(lfh, dataBytes);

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
    sanitizeFilename,
    deriveScoreBaseName,
    getMeasureNumberStr,
    parseMeasureNumberInt,
    getScoreInfo,
    auditScore,
    exportChunkSummary,
    mergePartFiles,
    splitFullScore,
    extractMeasureSlice,
    generateLiteScore,
    buildZipBlob,
    triggerDownload
  };
})(window);
