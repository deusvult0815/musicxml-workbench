(function(global) {
  'use strict';

  global.PY_TEMPLATES = [
    {
      id: 'patch_json',
      name: '1. 套用 Gemini 產出的 Patch JSON（音高／弓法／指法／表情／多聲部和弦）',
      desc: '支援弱起小節 measure: 0、選填 voice 與 chord_index，直接把 Gemini 產出的 JSON 陣列貼進 PATCHES 即可無損修改。',
      code: `# 把 Gemini 產出的修正指令陣列貼在 PATCHES 裡，按下執行即可無損寫入
# 支援指令 op: set_pitch / bow / fingering / fingering_seq / articulation / dynamic / words / slur / copy_dynamics
# 選填定位欄位: "voice": "2", "chord_index": 1（支援雙音和弦與弱起小節 measure: 0）
PATCHES = [
    # 範例（取消註解即可測試）：
    # {"part": "P1", "measure": 0, "beat": 1.0, "op": "bow", "value": "up"},
    # {"part": "P1", "measure": 2, "beat": 1.0, "chord_index": 1, "op": "set_pitch", "pitch": "D5"},
    # {"part": "P1", "measure": 6, "beat": 1.0, "op": "fingering_seq", "values": ["2", "1", "2", "3"]},
    # {"part": "P1", "measure": 6, "beat": 1.0, "op": "words", "text": "espressivo", "placement": "below"},
]

count = apply_patch_list(root, PATCHES)
print(f"已完成套用 {count} 筆修正指令！")
`
    },
    {
      id: 'clean_layout_coords',
      name: '2. 清除寫死座標（交給 MuseScore 自動避讓排版）',
      desc: '移除弓法、指法、強弱與漸強弱括號上的 default-x/default-y，以及殘留換行與固定小節寬度，拖進 MuseScore 立刻自動排整齊。',
      code: `# 清除容易造成碰撞重疊的手動座標，讓 MuseScore Studio 自動重新排版
TARGET_TAGS = {'dynamics', 'wedge', 'words', 'fingering', 'up-bow', 'down-bow', 'tenuto', 'accent', 'staccato'}
removed = 0

for el in root.iter():
    if el.tag in TARGET_TAGS:
        for attr in ('default-x', 'default-y', 'relative-x', 'relative-y'):
            if attr in el.attrib:
                del el.attrib[attr]
                removed += 1

# 順便清理 OMR 殘留的強制換行與固定小節 width
layout_cleaned = 0
for m in root.findall('.//measure'):
    if 'width' in m.attrib:
        del m.attrib['width']
        layout_cleaned += 1
    for pr in list(m.findall('print')):
        if pr.get('new-system') == 'yes':
            m.remove(pr)
            layout_cleaned += 1

print(f"已清除 {removed} 個定位座標屬性、{layout_cleaned} 處固定換行/寬度，匯入 MuseScore 將自動避讓排版。")
`
    },
    {
      id: 'fix_contrabass_transpose',
      name: '3. 自動補齊低音提琴（Contrabass）低八度移調標籤',
      desc: '掃描所有名為 Contrabass / Double Bass / Cb 的聲部，若缺 <transpose><octave-change>-1</octave-change> 自動補上。',
      code: `# 自動檢查低音提琴聲部並補齊低八度發聲標籤
fixed = []
for sp in root.findall('.//score-part'):
    pid = sp.get('id')
    name = (sp.findtext('part-name') or '').lower()
    if any(k in name for k in ('contrabass', 'double bass', 'cb', '低音提', '倍大提')):
        part = get_part(root, pid)
        m1 = part.find('measure')
        attr = ensure_child(m1, 'attributes')
        tr = attr.find('transpose')
        if tr is None:
            tr = ET.SubElement(attr, 'transpose')
            ET.SubElement(tr, 'chromatic').text = '0'
            ET.SubElement(tr, 'octave-change').text = '-1'
            fixed.append(f"{pid} ({sp.findtext('part-name')})")
        else:
            oc = ensure_child(tr, 'octave-change')
            oc.text = '-1'
            fixed.append(f"{pid} (已更新 octave-change=-1)")

if fixed:
    print("已修正移調標籤：", ", ".join(fixed))
else:
    print("未偵測到需要補齊移調標籤的低音提琴聲部。")
`
    },
    {
      id: 'sync_bow_dyn',
      name: '4. 跨聲部批次同步「強弱記號」（支援弱起 m.0，例如 P1 → P2, P3）',
      desc: '將來源聲部指定小節範圍的 dynamics 複製到其他聲部，自動依真實小節號對齊，免逐部重貼。',
      code: `# 設定來源與目標聲部、以及小節範圍（支援弱起小節 0）
SRC_PART = "P1"
DST_PARTS = ["P2", "P3"]
START_M, END_M = 0, 20

src_part = get_part(root, SRC_PART)
src_map = {
    get_measure_number_str(m, i): (parse_measure_int(get_measure_number_str(m, i), i), m)
    for i, m in enumerate(src_part.findall('measure'))
}
copied = 0

for dst_pid in DST_PARTS:
    for i, dm in enumerate(get_part(root, dst_pid).findall('measure')):
        m_str = get_measure_number_str(dm, i)
        if m_str not in src_map:
            continue
        m_int, sm = src_map[m_str]
        if not (START_M <= m_int <= END_M):
            continue
        for d in sm.findall('direction'):
            if d.find('.//dynamics') is not None:
                tag_names = [x.tag for x in d.findall('.//dynamics/*')]
                existing = [x.tag for x in dm.findall('.//dynamics/*')]
                if not any(t in existing for t in tag_names):
                    first_n = dm.find('note')
                    if first_n is not None:
                        insert_direction_before_note(dm, first_n, copy.deepcopy(d))
                        copied += 1

print(f"已從 {SRC_PART} 同步 {copied} 筆強弱記號至 {', '.join(DST_PARTS)}（m.{START_M}–{END_M}）。")
`
    },
    {
      id: 'transpose_part',
      name: '5. 指定聲部區間移高／移低八度（修復 OMR 譜號誤判）',
      desc: 'OMR 常把高把位或中音譜號誤判差一整個八度，可直接將指定聲部的某段小節整體移 ±1 八度（支援 m.0）。',
      code: `# 將指定聲部的某小節區間整體移動八度（+1 = 升八度，-1 = 降八度）
TARGET_PART = "P1"
START_M, END_M = 1, 4
OCTAVE_SHIFT = 0  # 請改為 +1 或 -1 後執行

if OCTAVE_SHIFT == 0:
    print("請先將 OCTAVE_SHIFT 改為 1 或 -1 再執行。")
else:
    moved = 0
    for mn, m_el, beat, n_el, dur_b, divs in iter_part_notes(root, TARGET_PART):
        if START_M <= mn <= END_M:
            oct_el = n_el.find('pitch/octave')
            if oct_el is not None:
                oct_el.text = str(int(oct_el.text) + OCTAVE_SHIFT)
                moved += 1
    print(f"已將 {TARGET_PART} m.{START_M}–{END_M} 共 {moved} 顆音符移動 {OCTAVE_SHIFT:+d} 個八度。")
`
    },
    {
      id: 'fix_omr_common',
      name: '6. OMR 一鍵大掃除（修亂碼、誤存歌詞之表情、異常方形延長、120 BPM 慢板校正）',
      desc: '自動修正 OMR 常見四種硬傷：表情字亂碼（如 più）、被誤存進 <lyric> 的 dim./cresc./rit.、異常 square fermata，以及標著 Adagio/Andante 卻卡在 120 BPM 的預設速度。',
      code: `# OMR 常見四大硬傷一鍵清理
EXPR_WORDS = {'dim.', 'cresc.', 'rit.', 'rall.', 'a tempo', 'pizz.', 'arco', 'dolce', 'espressivo', 'cantabile'}
logs = []

# 1. 修正被誤存成 <lyric> 的表情文字（如 dim. / cresc. / rit.）
for part in root.findall('part'):
    pid = part.get('id', '?')
    for m in part.findall('measure'):
        mnum = m.get('number', '?')
        for idx, el in enumerate(list(m)):
            if el.tag != 'note':
                continue
            for lyr in list(el.findall('lyric')):
                txt = (lyr.findtext('text') or '').strip()
                if txt.lower() in EXPR_WORDS:
                    el.remove(lyr)
                    add_words(m, el, txt, placement='below', italic=True)
                    logs.append(f"[{pid} m.{mnum}] 歌詞標籤 '{txt}' -> 標準表情 <direction><words>")

# 2. 修正表情文字常見編碼亂碼（如 più）
for w in root.findall('.//direction/direction-type/words'):
    if w.text and re.search(r'pi.{1,3}\\s+cantabile', w.text, re.I) and 'più cantabile' not in w.text:
        old = w.text
        w.text = re.sub(r'pi.{1,3}\\s+cantabile', 'più cantabile', w.text, flags=re.I)
        logs.append(f"[文字亂碼] '{old}' -> '{w.text}'")

# 3. 移除異常方形延長記號 (square fermata)
for part in root.findall('part'):
    pid = part.get('id', '?')
    for m in part.findall('measure'):
        mnum = m.get('number', '?')
        for notat in m.findall('.//notations'):
            for ferm in list(notat.findall('fermata')):
                if (ferm.text or '').strip().lower() == 'square':
                    notat.remove(ferm)
                    logs.append(f"[{pid} m.{mnum}] 已移除異常 square fermata")

# 4. 校正誤卡在預設 120 BPM 的慢板 / 行板
for d in root.findall('.//direction'):
    snd = d.find('sound')
    if snd is None or not snd.get('tempo'):
        continue
    try:
        bpm = float(snd.get('tempo'))
    except ValueError:
        continue
    if abs(bpm - 120.0) < 0.5:
        wtxt = ' '.join((w.text or '') for w in d.findall('.//words')).lower()
        if any(k in wtxt for k in ('adagio', 'largo', 'lento')):
            snd.set('tempo', '56')
            logs.append(f"[速度校正] 偵測到慢板 '{wtxt.strip()}'，已由 120 調整為 56 BPM")
        elif 'andante' in wtxt:
            snd.set('tempo', '72')
            logs.append(f"[速度校正] 偵測到行板 '{wtxt.strip()}'，已由 120 調整為 72 BPM")

if logs:
    print(f"已完成 {len(logs)} 處 OMR 清理：")
    for line in logs:
        print(" ", line)
else:
    print("未偵測到上述 OMR 常見異常。")
`
    },
    {
      id: 'cap_pitch_range',
      name: '7. 音域天花板自動降八度（新手 Lite 必備：例如一提上限 C6）',
      desc: '針對指定聲部（預設 P1）設定最高音上限（預設 C6），凡超過上限的音符自動降一個八度，避免新手撞上高把位密集加線。',
      code: `# 音域天花板保護：超過指定最高音自動降八度（預設 P1 上限 C6）
TARGET_PART = "P1"
MAX_PITCH = "C6"       # 可改為 A5 / B5 / C6 / D6 等
START_M, END_M = 0, 9999

max_step, max_alter, max_oct = parse_pitch_str(MAX_PITCH)
max_midi = (max_oct + 1) * 12 + STEP_SEMI[max_step] + max_alter

shifted = 0
for mn, m_el, beat, n_el, dur_b, divs in iter_part_notes(root, TARGET_PART):
    if not (START_M <= mn <= END_M):
        continue
    p_el = n_el.find('pitch')
    if p_el is None:
        continue
    step = p_el.findtext('step')
    alter = int(p_el.findtext('alter') or 0)
    octv = int(p_el.findtext('octave') or 4)
    midi = (octv + 1) * 12 + STEP_SEMI[step] + alter
    while midi > max_midi and octv > 1:
        octv -= 1
        midi -= 12
        p_el.find('octave').text = str(octv)
        shifted += 1

print(f"已檢查 {TARGET_PART}（上限 {MAX_PITCH}），共將 {shifted} 顆超高把位音符自動降八度。")
`
    },
    {
      id: 'auto_8va_8vb',
      name: '8. 總譜自動標註 8va / 8vb 八度記號（超過 3 條加線自動加標）',
      desc: '掃描所有聲部連續 2 音以上（或極端單音 4 加線以上）超出譜表 3 條加線的樂段，自動補上標準 <octave-shift>（絕不改動實際 <pitch> 發聲）。',
      code: `# 自動為總譜過高／過低連續音群補上標準 8va / 8vb 八度記號（保留真實 <pitch> 不走音）
STEP_DIATONIC = {'C': 0, 'D': 1, 'E': 2, 'F': 3, 'G': 4, 'A': 5, 'B': 6}
STAFF_BOUNDS = {'G': (30, 38), 'C': (24, 32), 'F': (18, 26)}  # (bottom, top) diatonic pos
MIN_RUN_NOTES = 2  # 連續 2 音以上超 3 加線即標註（單音達 4 加線以上也會標註）

def dpos(step, octv):
    return octv * 7 + STEP_DIATONIC[step]

added_spans = 0
for part in root.findall('part'):
    pid = part.get('id', '?')
    clef = 'G'
    for m in part.findall('measure'):
        mnum = m.get('number', '?')
        cs = m.findtext('./attributes/clef/sign')
        if cs:
            clef = cs
        if m.find('.//octave-shift') is not None:
            continue  # 該小節已有八度記號則跳過，避免重複

        lo_b, hi_b = STAFF_BOUNDS.get(clef, (30, 38))
        children = list(m)
        runs = []  # list of (mode, [note_el, ...])
        cur_mode, cur_notes = None, []

        for el in children:
            if el.tag == 'note' and el.find('grace') is None and el.find('chord') is None:
                p = el.find('pitch')
                mode = None
                extreme = False
                if p is not None:
                    pos = dpos(p.findtext('step'), int(p.findtext('octave')))
                    if pos >= hi_b + 6:
                        mode = '8va'
                        extreme = (pos >= hi_b + 8)
                    elif pos <= lo_b - 6:
                        mode = '8vb'
                        extreme = (pos <= lo_b - 8)
                if mode and mode == cur_mode:
                    cur_notes.append((el, extreme))
                else:
                    if cur_mode and (len(cur_notes) >= MIN_RUN_NOTES or any(ex for _, ex in cur_notes)):
                        runs.append((cur_mode, [n for n, _ in cur_notes]))
                    cur_mode = mode
                    cur_notes = [(el, extreme)] if mode else []
            elif el.tag == 'note' and el.find('rest') is not None:
                if cur_mode and (len(cur_notes) >= MIN_RUN_NOTES or any(ex for _, ex in cur_notes)):
                    runs.append((cur_mode, [n for n, _ in cur_notes]))
                cur_mode, cur_notes = None, []

        if cur_mode and (len(cur_notes) >= MIN_RUN_NOTES or any(ex for _, ex in cur_notes)):
            runs.append((cur_mode, [n for n, _ in cur_notes]))

        for mode, nlist in runs:
            # 8va = type="down" (above); 8vb = type="up" (below)
            d_start = ET.Element('direction', {'placement': 'above' if mode == '8va' else 'below'})
            dt1 = ET.SubElement(d_start, 'direction-type')
            ET.SubElement(dt1, 'octave-shift', {'type': 'down' if mode == '8va' else 'up', 'size': '8', 'number': '1'})
            d_stop = ET.Element('direction', {'placement': 'above' if mode == '8va' else 'below'})
            dt2 = ET.SubElement(d_stop, 'direction-type')
            ET.SubElement(dt2, 'octave-shift', {'type': 'stop', 'size': '8', 'number': '1'})

            idx_start = list(m).index(nlist[0])
            m.insert(idx_start, d_start)
            idx_end = list(m).index(nlist[-1])
            m.insert(idx_end + 1, d_stop)
            added_spans += 1
            print(f"[{pid} m.{mnum}] 已加入 {mode}（涵蓋 {len(nlist)} 音）")

if added_spans == 0:
    print("全曲未偵測到需要額外補標 8va / 8vb 的連續加線音群。")
else:
    print(f"總計補上 {added_spans} 處 8va/8vb 八度記號（底層音高完全未更動）。")
`
    },
    {
      id: 'cautionary_accidentals',
      name: '9. 跨小節自動補上括號防呆升降記號（Cautionary Accidentals）',
      desc: '若前一木小節出現臨時升降記號，而下一小節同一音名回到調號內音高，自動補上括號防呆記號 (<accidental cautionary="yes" parentheses="yes">)，練團視譜零失誤。',
      code: `# 跨小節防呆提醒：前一小節有臨時記號、下一小節回到調號內音高時，自動補括號防呆記號
SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B']
FLAT_ORDER = ['B', 'E', 'A', 'D', 'G', 'C', 'F']
ALTER_TO_ACC = {0: 'natural', 1: 'sharp', -1: 'flat', 2: 'double-sharp', -2: 'flat-flat'}

def key_alter_map(fifths):
    m = {s: 0 for s in 'CDEFGAB'}
    if fifths > 0:
        for i in range(min(7, fifths)): m[SHARP_ORDER[i]] = 1
    elif fifths < 0:
        for i in range(min(7, -fifths)): m[FLAT_ORDER[i]] = -1
    return m

added = 0
for part in root.findall('part'):
    fifths = 0
    kmap = key_alter_map(0)
    prev_bar_altered = set()  # (step, octave) altered away from key sig in previous bar

    for m in part.findall('measure'):
        kf = m.findtext('./attributes/key/fifths')
        if kf is not None:
            fifths = int(kf)
            kmap = key_alter_map(fifths)
            prev_bar_altered = set()

        cur_bar_altered = set()
        reminded_this_bar = set()

        for n in m.findall('note'):
            p = n.find('pitch')
            if p is None or n.find('tie[@type="stop"]') is not None:
                continue
            step = p.findtext('step')
            octv = int(p.findtext('octave') or 4)
            alter = int(p.findtext('alter') or 0)
            key = (step, octv)

            if alter != kmap[step]:
                cur_bar_altered.add(key)
            elif key in prev_bar_altered and key not in reminded_this_bar and key not in cur_bar_altered:
                if n.find('accidental') is None:
                    acc_el = ET.Element('accidental', {'cautionary': 'yes', 'parentheses': 'yes'})
                    acc_el.text = ALTER_TO_ACC.get(alter, 'natural')
                    # 插入在 <type>/<dot> 之後、符合 MusicXML 順序
                    insert_pos = len(list(n))
                    for idx, ch in enumerate(list(n)):
                        if ch.tag in ('time-modification', 'stem', 'notehead', 'staff', 'beam', 'notations', 'lyric'):
                            insert_pos = idx
                            break
                    n.insert(insert_pos, acc_el)
                    added += 1
                reminded_this_bar.add(key)

        prev_bar_altered = cur_bar_altered

print(f"已完成全譜掃描，共補上 {added} 處跨小節括號防呆升降記號。")
`
    },
    {
      id: 'full_structural_audit',
      name: '10. 完整出廠結構稽核（唯讀：動態時值、成對標籤歸零、排練/速度/pizz./加線盤點）',
      desc: '完整移植 SOP Step 5 稽核腳本：動態追蹤每小節 divisions/拍號/譜號，驗算拍數誤差與 slur/tie/wedge/8va 淨值歸零，並列印全曲標記總覽。',
      code: `# 完整出廠結構稽核（純唯讀，不修改 XML）
STEP_DIATONIC = {'C': 0, 'D': 1, 'E': 2, 'F': 3, 'G': 4, 'A': 5, 'B': 6}
STAFF_BOUNDS = {'G': (30, 38), 'C': (24, 32), 'F': (18, 26)}

part_names = {sp.get('id', '?'): (sp.findtext('part-name') or '').strip() for sp in root.findall('./part-list/score-part')}
parts = root.findall('part')
m_counts = [len(p.findall('measure')) for p in parts]
has_error = len(set(m_counts)) > 1
print(f"聲部數: {len(parts)} | 小節數: {m_counts[0] if m_counts else 0} ({'一致' if not has_error else '不一致!'})")

for p in parts:
    pid = p.get('id', '?')
    divisions, beats, beat_type, clef_sign = 1, 4, 4, 'G'
    bad_durs, rehearsals, tempos, jumps, pizz_bars, oct_spans = [], [], [], [], [], []
    high_bars, low_bars = [], []
    slur_b = tie_b = wedge_b = oct_b = oct_active = 0

    for m in p.findall('measure'):
        mnum = m.get('number', '?')
        attr = m.find('attributes')
        if attr is not None:
            if attr.findtext('divisions'): divisions = int(attr.findtext('divisions'))
            if attr.findtext('./time/beats') and attr.findtext('./time/beat-type'):
                beats = int(attr.findtext('./time/beats'))
                beat_type = int(attr.findtext('./time/beat-type'))
            if attr.findtext('./clef/sign'): clef_sign = attr.findtext('./clef/sign')

        expected_dur = int(round(divisions * beats * (4.0 / beat_type)))
        v1_dur = 0
        m_hi = m_lo = False

        for bl in m.findall('barline'):
            rep = bl.find('repeat')
            if rep is not None: jumps.append(f"m.{mnum}:rep-{rep.get('direction')}")
            end = bl.find('ending')
            if end is not None: jumps.append(f"m.{mnum}:end-{end.get('number')}-{end.get('type')}")

        for ch in m:
            if ch.tag == 'direction':
                snd = ch.find('sound')
                if snd is not None and snd.get('tempo'): tempos.append(f"m.{mnum}={snd.get('tempo')}")
                dt = ch.find('direction-type')
                if dt is not None:
                    reh = dt.find('rehearsal')
                    if reh is not None: rehearsals.append(f"m.{mnum}[{reh.text}]")
                    w = dt.find('wedge')
                    if w is not None:
                        wt = w.get('type')
                        if wt in ('crescendo', 'diminuendo'): wedge_b += 1
                        elif wt == 'stop': wedge_b -= 1
                    os_el = dt.find('octave-shift')
                    if os_el is not None:
                        ost = os_el.get('type')
                        if ost == 'down': oct_b += 1; oct_active = 1; oct_spans.append(f"m.{mnum}:8va")
                        elif ost == 'up': oct_b += 1; oct_active = -1; oct_spans.append(f"m.{mnum}:8vb")
                        elif ost == 'stop': oct_b -= 1; oct_active = 0
                    for wd in dt.findall('words'):
                        txt = (wd.text or '').strip().lower()
                        if 'pizz' in txt: pizz_bars.append(f"m.{mnum}")
                        if txt.startswith(('d.s', 'd.c', 'to coda', 'fine')): jumps.append(f"m.{mnum}:{txt}")
            elif ch.tag == 'note':
                if ch.find('grace') is not None: continue
                if (ch.findtext('voice') or '1') == '1' and ch.find('chord') is None:
                    v1_dur += int(ch.findtext('duration') or 0)
                notat = ch.find('notations')
                if notat is not None:
                    for s in notat.findall('slur'): slur_b += 1 if s.get('type') == 'start' else -1
                    for t in notat.findall('tied'): tie_b += 1 if t.get('type') == 'start' else -1
                pitch = ch.find('pitch')
                if pitch is not None and oct_active == 0:
                    pos = int(pitch.findtext('octave')) * 7 + STEP_DIATONIC[pitch.findtext('step')]
                    lo_b, hi_b = STAFF_BOUNDS.get(clef_sign, (30, 38))
                    if pos >= hi_b + 6: m_hi = True
                    if pos <= lo_b - 6: m_lo = True

        if m_hi: high_bars.append(mnum)
        if m_lo: low_bars.append(mnum)
        if v1_dur != expected_dur and mnum != '0' and m.get('implicit') != 'yes':
            bad_durs.append((mnum, v1_dur, expected_dur))

    if bad_durs or slur_b or tie_b or wedge_b or oct_b:
        has_error = True
    print(f"\\n[{pid}] {part_names.get(pid, '')} (clef={clef_sign})")
    print(f"  拍數誤差: {len(bad_durs)} {bad_durs[:5]} | 未閉合: slur={slur_b}, tie={tie_b}, wedge={wedge_b}, 8v={oct_b}")
    if rehearsals: print(f"  排練記號: {', '.join(rehearsals)}")
    if tempos: print(f"  速度標記: {', '.join(tempos)}")
    if jumps: print(f"  反覆跳轉: {', '.join(jumps)}")
    if pizz_bars: print(f"  撥奏起點: {', '.join(pizz_bars)}")
    if high_bars: print(f"  [建議 8va]: m.{', '.join(high_bars)}")
    if low_bars: print(f"  [建議 8vb]: m.{', '.join(low_bars)}")

print("\\n=== 稽核結果:", "FAIL（請見上方異常）===" if has_error else "PASS（0 結構錯誤）===")
`
    },
    {
      id: 'inspect_stats',
      name: '11. 進階統計掃描（檢查各聲部弓法、指法、強弱、圓滑線與震音覆蓋率）',
      desc: '純唯讀檢查：列出目前總譜各聲部已標註的弓法、指法、強弱、震音與文字記號總覽。',
      code: `# 唯讀深度掃描各聲部標記覆蓋率
for sp in root.findall('.//score-part'):
    pid = sp.get('id')
    name = sp.findtext('part-name')
    part = get_part(root, pid)
    notes = [n for n in part.findall('.//note') if n.find('pitch') is not None]
    up_b = len(part.findall('.//up-bow'))
    dn_b = len(part.findall('.//down-bow'))
    fings = len(part.findall('.//fingering'))
    dyns = len(part.findall('.//dynamics/*'))
    trems = len(part.findall('.//tremolo'))
    slurs = len(part.findall('.//slur[@type="start"]'))
    print(f"[{pid}] {name:14s} | 音符:{len(notes):3d} | 上弓:{up_b:2d} 下弓:{dn_b:2d} | 圓滑線:{slurs:2d} | 指法:{fings:2d} | 強弱:{dyns:2d} | 震音:{trems:2d}")
`
    }
  ];
})(window);
