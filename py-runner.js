(function(global) {
  'use strict';

  const PYODIDE_INDEX_URL = 'https://cdn.jsdelivr.net/pyodide/v0.26.4/full/';
  const PYODIDE_SCRIPT_URL = PYODIDE_INDEX_URL + 'pyodide.js';

  // Built-in Python helper library loaded into an isolated base namespace
  const PY_PRELUDE = `
import xml.etree.ElementTree as ET
import json, re, copy

STEP_SEMI = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}
SEMI_TO_SHARP = [('C',0),('C',1),('D',0),('D',1),('E',0),('F',0),('F',1),('G',0),('G',1),('A',0),('A',1),('B',0)]

def parse_pitch_str(pstr):
    m = re.match(r'^([A-Ga-g])(#{1,2}|b{1,2}|[n=]?)(-?\\d+)$', pstr.strip())
    if not m:
        raise ValueError(f"無效音高格式: {pstr}（範例: F#5, Bb3, C4）")
    step = m.group(1).upper()
    acc = m.group(2)
    octv = int(m.group(3))
    alter = 0
    if acc == '#': alter = 1
    elif acc == '##': alter = 2
    elif acc == 'b': alter = -1
    elif acc == 'bb': alter = -2
    return step, alter, octv

def get_measure_number_str(m_el, fallback_idx=0):
    num = m_el.get('number')
    if num is not None and str(num).strip() != '':
        return str(num).strip()
    return str(fallback_idx + 1)

def parse_measure_int(num_str, fallback_idx=0):
    m = re.match(r'^(-?\\d+)', str(num_str or '').strip())
    if m:
        return int(m.group(1))
    return fallback_idx + 1

def get_part(root, part_id='P1'):
    p = root.find(f"part[@id='{part_id}']")
    if p is None:
        raise ValueError(f"找不到聲部 {part_id}")
    return p

def get_measure(root, part_id, measure_num):
    part = get_part(root, part_id)
    target_str = str(measure_num).strip()
    measures = part.findall('measure')
    # 1. Exact string match on <measure number="..."> (preserves "0", "12a", etc.)
    for idx, m in enumerate(measures):
        if get_measure_number_str(m, idx) == target_str:
            return m
    # 2. Integer match on parsed leading measure number (preserving 0!)
    try:
        target_int = int(target_str)
        for idx, m in enumerate(measures):
            if parse_measure_int(get_measure_number_str(m, idx), idx) == target_int:
                return m
    except ValueError:
        pass
    raise ValueError(f"找不到 {part_id} 第 {measure_num} 小節")

def iter_part_notes(root, part_id):
    part = get_part(root, part_id)
    divs = 1
    for m_idx, m in enumerate(part.findall('measure')):
        d_el = m.find('.//divisions')
        if d_el is not None:
            divs = int(d_el.text)
        m_num_str = get_measure_number_str(m, m_idx)
        m_num_int = parse_measure_int(m_num_str, m_idx)
        cursor = 0
        last_note_start = 0
        for el in m:
            if el.tag == 'note':
                if el.find('grace') is not None:
                    continue
                is_chord = el.find('chord') is not None
                dur = int(el.findtext('duration') or 0)
                start = last_note_start if is_chord else cursor
                beat = 1.0 + (start / divs)
                dur_beats = dur / divs
                yield (m_num_int, m, round(beat, 4), el, dur_beats, divs)
                if not is_chord:
                    last_note_start = start
                    cursor = start + dur
            elif el.tag == 'backup':
                dur = int(el.findtext('duration') or 0)
                cursor = max(0, cursor - dur)
            elif el.tag == 'forward':
                dur = int(el.findtext('duration') or 0)
                cursor += dur

def find_note_at_beat(root, part_id, measure_num, beat, tol=0.06, voice=None, chord_index=0):
    target_m = get_measure(root, part_id, measure_num)
    target_voice = str(voice) if voice is not None else None
    matches = []
    for m_num, m_el, b, n_el, dur_b, divs in iter_part_notes(root, part_id):
        if m_el is not target_m:
            continue
        if abs(b - float(beat)) <= tol:
            n_voice = (n_el.findtext('voice') or '1').strip()
            if target_voice is not None and n_voice != target_voice:
                continue
            matches.append(n_el)
    if 0 <= int(chord_index) < len(matches):
        return target_m, matches[int(chord_index)]
    v_msg = f" voice={voice}" if voice is not None else ""
    c_msg = f" chord_index={chord_index}" if chord_index else ""
    raise ValueError(f"找不到 {part_id} m.{measure_num} 第 {beat} 拍{v_msg}{c_msg} 的音符（該拍點共找到 {len(matches)} 顆符合條件的音）")

def ensure_child(parent, tag):
    c = parent.find(tag)
    if c is None:
        c = ET.SubElement(parent, tag)
    return c

def set_note_pitch(n_el, pitch_str):
    rest = n_el.find('rest')
    if rest is not None:
        n_el.remove(rest)
    step, alter, octv = parse_pitch_str(pitch_str)
    p = n_el.find('pitch')
    if p is None:
        p = ET.Element('pitch')
        # Bug 4(a) Fix: In MusicXML XSD, <pitch> MUST come AFTER <grace>, <cue>, and <chord>
        insert_idx = 0
        for idx, child in enumerate(list(n_el)):
            if child.tag in ('grace', 'cue', 'chord'):
                insert_idx = idx + 1
            else:
                break
        n_el.insert(insert_idx, p)
    p.clear()
    ET.SubElement(p, 'step').text = step
    if alter != 0:
        ET.SubElement(p, 'alter').text = str(alter)
    ET.SubElement(p, 'octave').text = str(octv)
    acc_el = n_el.find('accidental')
    if acc_el is not None:
        n_el.remove(acc_el)

def add_bow(n_el, direction):
    notations = ensure_child(n_el, 'notations')
    tech = ensure_child(notations, 'technical')
    for old in list(tech):
        if old.tag in ('up-bow', 'down-bow'):
            tech.remove(old)
    tag = 'up-bow' if direction.lower().startswith('u') else 'down-bow'
    ET.SubElement(tech, tag)

def add_fingering(n_el, finger_text, string_num=None):
    notations = ensure_child(n_el, 'notations')
    tech = ensure_child(notations, 'technical')
    f = ensure_child(tech, 'fingering')
    f.text = str(finger_text)
    if string_num is not None:
        s = ensure_child(tech, 'string')
        s.text = str(string_num)

def add_articulation(n_el, artic_tag):
    notations = ensure_child(n_el, 'notations')
    art = ensure_child(notations, 'articulations')
    if art.find(artic_tag) is None:
        ET.SubElement(art, artic_tag)

def insert_direction_before_note(m_el, n_el, direction_el):
    children = list(m_el)
    idx = children.index(n_el)
    m_el.insert(idx, direction_el)

def add_dynamic(m_el, n_el, dyn_name):
    d = ET.Element('direction', {'placement': 'below'})
    dt = ET.SubElement(d, 'direction-type')
    dy = ET.SubElement(dt, 'dynamics')
    ET.SubElement(dy, dyn_name.lower())
    insert_direction_before_note(m_el, n_el, d)

def add_words(m_el, n_el, text, placement='below', italic=True):
    d = ET.Element('direction', {'placement': placement})
    dt = ET.SubElement(d, 'direction-type')
    attrs = {'font-style': 'italic'} if italic else {}
    w = ET.SubElement(dt, 'words', attrs)
    w.text = str(text)
    insert_direction_before_note(m_el, n_el, d)

def apply_patch_list(root, patch_list):
    applied = 0
    for item in patch_list:
        op = item.get('op', '').lower()
        pid = item.get('part', 'P1')
        m_num = item.get('measure')
        beat = item.get('beat', 1.0)
        voice = item.get('voice', None)
        chord_index = item.get('chord_index', 0)

        if op == 'set_pitch':
            _, n_el = find_note_at_beat(root, pid, m_num, beat, voice=voice, chord_index=chord_index)
            set_note_pitch(n_el, item['pitch'])
            applied += 1
        elif op == 'bow':
            _, n_el = find_note_at_beat(root, pid, m_num, beat, voice=voice, chord_index=chord_index)
            add_bow(n_el, item['value'])
            applied += 1
        elif op == 'fingering':
            _, n_el = find_note_at_beat(root, pid, m_num, beat, voice=voice, chord_index=chord_index)
            add_fingering(n_el, item['value'], item.get('string'))
            applied += 1
        elif op == 'fingering_seq':
            vals = item.get('values', [])
            part_el = get_part(root, pid)
            all_ms = part_el.findall('measure')
            target_m = get_measure(root, pid, m_num)
            target_idx = all_ms.index(target_m)
            m_pos_map = {m: i for i, m in enumerate(all_ms)}
            target_v = str(voice) if voice is not None else None
            notes_after = []
            for (mn, m_el, b, n_el, _, _) in iter_part_notes(root, pid):
                pos = m_pos_map.get(m_el, -1)
                if pos > target_idx or (pos == target_idx and b >= float(beat) - 0.05):
                    if n_el.find('rest') is None and n_el.find('chord') is None:
                        if target_v is not None and (n_el.findtext('voice') or '1').strip() != target_v:
                            continue
                        notes_after.append(n_el)
            for n_el, val in zip(notes_after, vals):
                if val not in (None, ''):
                    add_fingering(n_el, val)
            applied += 1
        elif op == 'articulation':
            _, n_el = find_note_at_beat(root, pid, m_num, beat, voice=voice, chord_index=chord_index)
            add_articulation(n_el, item['value'])
            applied += 1
        elif op == 'dynamic':
            m_el, n_el = find_note_at_beat(root, pid, m_num, beat, voice=voice, chord_index=chord_index)
            add_dynamic(m_el, n_el, item['value'])
            applied += 1
        elif op == 'words':
            m_el, n_el = find_note_at_beat(root, pid, m_num, beat, voice=voice, chord_index=chord_index)
            add_words(m_el, n_el, item['text'], item.get('placement', 'below'))
            applied += 1
        elif op == 'slur':
            to_m = item.get('to_measure', m_num)
            _, n_start = find_note_at_beat(root, pid, m_num, item.get('from_beat', beat), voice=voice, chord_index=chord_index)
            _, n_stop = find_note_at_beat(root, pid, to_m, item.get('to_beat', beat), voice=voice, chord_index=chord_index)
            ET.SubElement(ensure_child(n_start, 'notations'), 'slur', {'type': 'start', 'number': '1'})
            ET.SubElement(ensure_child(n_stop, 'notations'), 'slur', {'type': 'stop', 'number': '1'})
            applied += 1
        elif op == 'copy_dynamics':
            src_pid = item.get('from_part', 'P1')
            dst_pids = item.get('to_parts', [])
            m_range = item.get('measures', [0, 9999])
            m0, m1 = int(m_range[0]), int(m_range[1])
            src_part = get_part(root, src_pid)
            src_by_num = {get_measure_number_str(m, i): (parse_measure_int(get_measure_number_str(m, i), i), m) for i, m in enumerate(src_part.findall('measure'))}
            for dst_pid in dst_pids:
                dst_part = get_part(root, dst_pid)
                for i, dm in enumerate(dst_part.findall('measure')):
                    m_str = get_measure_number_str(dm, i)
                    if m_str in src_by_num:
                        m_int, sm = src_by_num[m_str]
                        if m0 <= m_int <= m1:
                            for d in sm.findall('direction'):
                                if d.find('.//dynamics') is not None:
                                    first_n = dm.find('note')
                                    if first_n is not None:
                                        insert_direction_before_note(dm, first_n, copy.deepcopy(d))
            applied += 1
        else:
            print(f"[略過未知指令] {op}")
    return applied
`;

  let pyodideInstance = null;
  let loadingPromise = null;

  function loadScriptOnce(url) {
    return new Promise((resolve, reject) => {
      if (global.loadPyodide) {
        resolve();
        return;
      }
      const s = document.createElement('script');
      s.src = url;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('無法載入 Pyodide CDN，請確認網路連線。'));
      document.head.appendChild(s);
    });
  }

  async function ensurePyodide(onStatus) {
    if (pyodideInstance) return pyodideInstance;
    if (loadingPromise) return loadingPromise;

    loadingPromise = (async () => {
      if (onStatus) onStatus('正在載入瀏覽器 Python 執行引擎（Pyodide，首次約需 5–10 秒）...');
      await loadScriptOnce(PYODIDE_SCRIPT_URL);
      const py = await global.loadPyodide({ indexURL: PYODIDE_INDEX_URL });
      pyodideInstance = py;
      if (onStatus) onStatus('Python 引擎已就緒（隔離沙盒模式）');
      return py;
    })().catch(err => {
      loadingPromise = null;
      throw err;
    });

    return loadingPromise;
  }

  async function runUserScript(xmlText, userCode, onStatus) {
    const py = await ensurePyodide(onStatus);
    const logs = [];
    py.setStdout({ batched: msg => logs.push(msg) });
    py.setStderr({ batched: msg => logs.push('[STDERR] ' + msg) });

    // Bug 5 Fix: Pass inputs and execute inside a fresh isolated exec_ns every single run
    py.globals.set('_PRELUDE_CODE', PY_PRELUDE);
    py.globals.set('_RUN_XML_TEXT', xmlText);
    py.globals.set('_RUN_USER_CODE', userCode);

    const isolatedDriver = `
def _run_isolated_workbench_script(prelude_code, xml_text, user_code):
    base_ns = {'__builtins__': __builtins__}
    exec(prelude_code, base_ns)
    exec_ns = dict(base_ns)
    exec_ns['XML_TEXT'] = xml_text
    exec_ns['root'] = exec_ns['ET'].fromstring(xml_text)
    exec_ns['OUTPUT_XML'] = None

    exec(user_code, exec_ns)

    out_xml = exec_ns.get('OUTPUT_XML')
    if out_xml is None:
        out_root = exec_ns['root']
        try:
            exec_ns['ET'].indent(out_root, space="  ")
        except Exception:
            pass
        out_xml = '<?xml version="1.0" encoding="UTF-8"?>\\n' + exec_ns['ET'].tostring(out_root, encoding='unicode')
    return str(out_xml)

_LAST_ISOLATED_RESULT = _run_isolated_workbench_script(_PRELUDE_CODE, _RUN_XML_TEXT, _RUN_USER_CODE)
`;

    await py.runPythonAsync(isolatedDriver);
    const outXml = py.globals.get('_LAST_ISOLATED_RESULT');
    return {
      outputXml: String(outXml),
      logs: logs.join('\n')
    };
  }

  global.PyScoreRunner = {
    ensurePyodide,
    runUserScript,
    isLoaded: () => !!pyodideInstance
  };
})(window);
