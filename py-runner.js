(function(global) {
  'use strict';

  const PYODIDE_INDEX_URL = 'https://cdn.jsdelivr.net/pyodide/v0.26.4/full/';
  const PYODIDE_SCRIPT_URL = PYODIDE_INDEX_URL + 'pyodide.js';

  // Built-in Python helper library automatically injected before user scripts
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

def get_part(root, part_id='P1'):
    p = root.find(f"part[@id='{part_id}']")
    if p is None:
        raise ValueError(f"找不到聲部 {part_id}")
    return p

def get_measure(root, part_id, measure_num):
    part = get_part(root, part_id)
    measures = part.findall('measure')
    for m in measures:
        if m.get('number') == str(measure_num):
            return m
    idx = int(measure_num) - 1
    if 0 <= idx < len(measures):
        return measures[idx]
    raise ValueError(f"找不到 {part_id} 第 {measure_num} 小節")

def iter_part_notes(root, part_id):
    part = get_part(root, part_id)
    divs = 1
    for m_idx, m in enumerate(part.findall('measure')):
        d_el = m.find('.//divisions')
        if d_el is not None:
            divs = int(d_el.text)
        beat = 1.0
        for el in m:
            if el.tag == 'note':
                if el.find('grace') is not None:
                    continue
                is_chord = el.find('chord') is not None
                dur = int(el.findtext('duration') or 0)
                dur_beats = dur / divs
                yield (m_idx + 1, m, round(beat, 4), el, dur_beats, divs)
                if not is_chord:
                    beat += dur_beats
            elif el.tag == 'backup':
                dur = int(el.findtext('duration') or 0)
                beat -= dur / divs

def find_note_at_beat(root, part_id, measure_num, beat, tol=0.06):
    for m_num, m_el, b, n_el, dur_b, divs in iter_part_notes(root, part_id):
        if m_num == int(measure_num) and abs(b - float(beat)) <= tol:
            return m_el, n_el
    raise ValueError(f"找不到 {part_id} m.{measure_num} 第 {beat} 拍的音符")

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
        n_el.insert(0, p)
    p.clear()
    ET.SubElement(p, 'step').text = step
    if alter != 0:
        ET.SubElement(p, 'alter').text = str(alter)
    ET.SubElement(p, 'octave').text = str(octv)
    # Remove stale accidental text so MuseScore re-evaluates cleanly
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

        if op == 'set_pitch':
            _, n_el = find_note_at_beat(root, pid, m_num, beat)
            set_note_pitch(n_el, item['pitch'])
            applied += 1
        elif op == 'bow':
            _, n_el = find_note_at_beat(root, pid, m_num, beat)
            add_bow(n_el, item['value'])
            applied += 1
        elif op == 'fingering':
            _, n_el = find_note_at_beat(root, pid, m_num, beat)
            add_fingering(n_el, item['value'], item.get('string'))
            applied += 1
        elif op == 'fingering_seq':
            vals = item.get('values', [])
            notes_after = [
                n_el for (mn, _, b, n_el, _, _) in iter_part_notes(root, pid)
                if (mn > int(m_num) or (mn == int(m_num) and b >= float(beat) - 0.05))
                and n_el.find('rest') is None and n_el.find('chord') is None
            ]
            for n_el, val in zip(notes_after, vals):
                if val not in (None, ''):
                    add_fingering(n_el, val)
            applied += 1
        elif op == 'articulation':
            _, n_el = find_note_at_beat(root, pid, m_num, beat)
            add_articulation(n_el, item['value'])
            applied += 1
        elif op == 'dynamic':
            m_el, n_el = find_note_at_beat(root, pid, m_num, beat)
            add_dynamic(m_el, n_el, item['value'])
            applied += 1
        elif op == 'words':
            m_el, n_el = find_note_at_beat(root, pid, m_num, beat)
            add_words(m_el, n_el, item['text'], item.get('placement', 'below'))
            applied += 1
        elif op == 'slur':
            to_m = item.get('to_measure', m_num)
            _, n_start = find_note_at_beat(root, pid, m_num, item.get('from_beat', beat))
            _, n_stop = find_note_at_beat(root, pid, to_m, item.get('to_beat', beat))
            ET.SubElement(ensure_child(n_start, 'notations'), 'slur', {'type': 'start', 'number': '1'})
            ET.SubElement(ensure_child(n_stop, 'notations'), 'slur', {'type': 'stop', 'number': '1'})
            applied += 1
        elif op == 'copy_dynamics':
            src_pid = item.get('from_part', 'P1')
            dst_pids = item.get('to_parts', [])
            m_range = item.get('measures', [1, 999])
            m0, m1 = int(m_range[0]), int(m_range[1])
            src_part = get_part(root, src_pid)
            for dst_pid in dst_pids:
                dst_part = get_part(root, dst_pid)
                src_ms = src_part.findall('measure')
                dst_ms = dst_part.findall('measure')
                for idx in range(max(0, m0 - 1), min(len(src_ms), len(dst_ms), m1)):
                    for d in src_ms[idx].findall('direction'):
                        if d.find('.//dynamics') is not None:
                            first_n = dst_ms[idx].find('note')
                            if first_n is not None:
                                insert_direction_before_note(dst_ms[idx], first_n, copy.deepcopy(d))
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
      if (onStatus) onStatus('Python 引擎已就緒（離線快取生效）');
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

    py.globals.set('XML_TEXT', xmlText);
    py.globals.set('_USER_CODE', userCode);

    const runnerWrapper = PY_PRELUDE + `
root = ET.fromstring(XML_TEXT)
OUTPUT_XML = None

exec(_USER_CODE, globals())

if OUTPUT_XML is None:
    try:
        ET.indent(root, space="  ")
    except Exception:
        pass
    OUTPUT_XML = '<?xml version="1.0" encoding="UTF-8"?>\\n' + ET.tostring(root, encoding='unicode')
`;

    await py.runPythonAsync(runnerWrapper);
    const outXml = py.globals.get('OUTPUT_XML');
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
