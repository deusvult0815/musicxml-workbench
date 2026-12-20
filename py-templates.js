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
      desc: '移除弓法、指法、強弱與漸強弱括號上的 default-x/default-y，拖進 MuseScore 立刻自動排整齊。',
      code: `# 清除容易造成碰撞重疊的手動座標，讓 MuseScore Studio 自動重新排版
TARGET_TAGS = {'dynamics', 'wedge', 'words', 'fingering', 'up-bow', 'down-bow', 'tenuto', 'accent', 'staccato'}
removed = 0

for el in root.iter():
    if el.tag in TARGET_TAGS:
        for attr in ('default-x', 'default-y', 'relative-x', 'relative-y'):
            if attr in el.attrib:
                del el.attrib[attr]
                removed += 1

print(f"已清除 {removed} 個定位座標屬性，匯入 MuseScore 將自動避讓排版。")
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
      id: 'inspect_stats',
      name: '6. 進階統計掃描（檢查所有文字表情、弓法、指法與震音分佈）',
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
