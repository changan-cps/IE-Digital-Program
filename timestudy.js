/* CPS IE Studio — Time Study
   นำวิดีโอเข้า (ในเครื่อง) → จับเวลาแยก element → บันทึกเฉพาะค่า (ไม่เก็บวิดีโอ)
   โหมดแมนนวลทำงานได้ทันที · ปุ่ม AI ไว้ต่อยอดวิเคราะห์อัตโนมัติ
*/
(() => {
  const U = () => window.CPS.util;
  const D = () => window.CPS.data;
  let editing = null;      // study object being edited
  let videoUrl = null;     // objectURL (not persisted)
  let videoFile = null;    // File object (not persisted) — used for local audio analysis
  let audioCache = null;   // { file, buffer }
  let soundEvents = [];    // [{start,end,db}] tool-sound bursts found locally
  let boundary = null;     // currentTime of the open element start
  let host = null;
  // unsaved work survives back, tab switch and reload: a draft per browser, restored from the list
  const DRAFT = 'cps-ie-ts-draft-v1';
  const snaps = new WeakMap();
  const scopeId = () => { const sc = D().scope || {}; return [sc.workshop, sc.group, sc.team].join('§'); };
  // ร่างที่ยังไม่มีอะไรเลย (แถวว่าง) ไม่นับว่าแก้ไข
  const hasContent = s => !!s && (String(s.station || s.name || s.operator || '').trim() !== '' || (s.elements || []).some(e => String(e.name || '').trim() || U().num(e.sec) > 0));
  const isDirty = () => !!editing && hasContent(editing) && snaps.has(editing) && snaps.get(editing) !== JSON.stringify(editing);
  function saveDraft() { if (!isDirty() || !(editing && (editing.elements || []).length)) return; try { localStorage.setItem(DRAFT, JSON.stringify({ at: Date.now(), scope: scopeId(), s: editing })); } catch (e) {} }
  function readDraft() { try { const d = JSON.parse(localStorage.getItem(DRAFT)); return d && d.s && d.scope === scopeId() && (d.s.elements || []).length ? d : null; } catch (e) { return null; } }
  const dropDraft = () => { try { localStorage.removeItem(DRAFT); } catch (e) {} };
  let tsQuery = '';
  const submittedFor = s => { const k = s ? D().group.key(s) : ''; return k ? D().listStations().find(r => D().group.key(r) === k && r.wf && r.wf.approval && r.wf.approval.submitted) || null : null; };
  function leave() { saveDraft(); cleanupVideo(); editing = null; laps = []; openAiDraft = null; }

  // มิติคะแนนความง่ายในการทำงาน (1 = ยากสุด, 5 = ง่ายสุด) — เกณฑ์ตามตัวอย่างอ้างอิงเท่าที่ระบุไว้
  const DIMS = [
    { k: 't', label: 'หมุนตัว', r: { 3: '180–270°', 4: '90–180°' } },
    { k: 'u', label: 'ยกแขน', r: { 1: 'สูงกว่าศีรษะ', 2: 'ศอกสูงกว่าไหล่', 3: 'ศอกใกล้ไหล่', 4: 'ศอกต่ำกว่าไหล่', 5: 'ระหว่างไหล่–เอว' } },
    { k: 'v', label: 'ก้มหลัง', r: { 1: '90°', 2: '60–90°', 3: '45–60°', 4: '30–45°', 5: '0–30°' } },
    { k: 'w', label: 'ของหนัก', r: { 3: '3–5 กก.', 4: '2–3 กก.' } },
  ];
  const sc = v => { const n = parseInt(v, 10); return n >= 1 && n <= 5 ? n : 0; };
  function rowScore(e) { const a = DIMS.map(d => sc(e[d.k])).filter(Boolean); return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0; }
  function easeSummary(list) {
    const out = { dims: {}, avg: 0, weak: [] };
    const all = [];
    for (const d of DIMS) { const a = (list || []).map(e => sc(e[d.k])).filter(Boolean); out.dims[d.k] = a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0; all.push(...a); }
    out.avg = all.length ? all.reduce((x, y) => x + y, 0) / all.length : 0;
    (list || []).forEach((e, i) => DIMS.forEach(d => { const n = sc(e[d.k]); if (n && n <= 3) out.weak.push({ i: i + 1, name: e.name, dim: d.label, n }); }));
    return out;
  }
  const easeColor = n => n <= 3 ? '#c0392b' : n < 4 ? '#4f6478' : '#15856b';

  function blank() {
    const { uid } = U();
    return { id: uid(), station: '', name: '', operator: '', analyst: '', date: new Date().toISOString().slice(0, 10), elements: [], ergo: { risk: '', notes: '', issues: [] } };
  }

  function render(container) {
    host = container;
    editing ? renderEditor() : renderList();
  }

  // ---------------- list ----------------
  function renderList() {
    window.CPS.route && window.CPS.route();
    const { esc, fmt } = U();
    const can = D().canEdit(); const G = D().group;
    const studies = D().listStudies();
    // จัดกลุ่มรอบจับเวลาตามสถานี (แยกตามพื้นที่ด้วย เผื่อดูรวมหลายทีม)
    const groups = new Map();
    for (const s of studies) { const k = [s.workshop, s.group, s.team, G.key(s)].join('§'); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(s); }
    const areaOf = x => [x.workshop, x.group, x.team].filter(Boolean).join(' / ');
    const glist = [...groups.values()]; if (!can) glist.sort((a, b) => areaOf(a[0]).localeCompare(areaOf(b[0])));
    const fold = !can || glist.length > 6;   // หลายสถานี: พับรอบไว้ใต้แถวสรุป
    const blocks = glist.map(list => {
      const rounds = list.slice().sort((x, y) => (x.updatedAt || 0) - (y.updatedAt || 0));
      const agg = G.aggregate(rounds); const head = rounds[rounds.length - 1];
      const tots = rounds.map(s => U().totals(s.elements).ct), iMax = tots.indexOf(Math.max(...tots));
      const stRec = D().listStations().find(r => G.key(r) === G.key(head)), srcCt = stRec ? D().ctInfo(stRec).src : 'study';
      const maxTag = `<span class="tag tag-max">${srcCt === 'after' ? 'สูงสุด · ใช้เป็น Before ของ Kaizen' : 'สูงสุด · ใช้เป็น CT สถานี'}</span>`;
      const label = (head.station || head.name || 'ไม่มีชื่อ');
      return `<section class="panel ts-group">
        <div class="sb-grouphead">
          <div><span class="sb-model" translate="no">${esc(label)}</span> ${head.station && head.name && !String(head.name).includes(head.station) ? U().ud(head.name) : ''}</div>
          <div class="sb-grouphead-r"><b>${agg.n}</b> รอบ · CT เฉลี่ย <b>${fmt(agg.ctAvg)}</b> วิ · สูงสุด <b>${fmt(agg.ctMax)}</b> · ต่ำสุด <b>${fmt(agg.ctMin)}</b>${can ? ` <button class="mini ghost" data-round="${head.id}">＋ จับรอบใหม่</button>` : ''}</div>
        </div>
        ${fold ? '<details class="ts-rounds"><summary>รอบจับเวลาทั้งหมด</summary>' : ''}<div class="recent">${rounds.map((s, i) => { const t = U().totals(s.elements); return `<div class="recent-row ts-row">
            <span class="tag">รอบ ${i + 1}</span>${i === iMax ? maxTag : ''}
            <small>${s.operator ? U().ud(s.operator) + ' · ' : ''}${esc(U().dateTxt(s.date))}</small>
            <em>${fmt(t.ct)} วิ · VA ${fmt(t.vaPct)}%</em>
            <span class="row-btns"><button data-edit="${s.id}" aria-label="${can ? 'เปิด' : 'ดู'} ${esc(label)} รอบ ${i + 1}">${can ? 'เปิด' : 'ดู'}</button>${can ? (submittedFor(s) ? '<span class="row-lock" title="ล็อก: ใช้กับ OIS ที่ส่งอนุมัติแล้ว" ><span aria-hidden="true">🔒</span> ล็อก</span>' : `<details class="row-more"><summary aria-label="เพิ่มเติม ${esc(label)} รอบ ${i + 1}">⋯</summary><button class="del" data-del="${s.id}" aria-label="ลบ ${esc(label)} รอบ ${i + 1}">ลบ</button></details>`) : ''}</span>
          </div>`; }).join('')}</div>${fold ? '</details>' : ''}
      </section>`;
    });
    function listHtml() {
      if (can) return blocks.join('');
      let out = '', cur = null, buf = [], nSt = 0;
      const flush = () => { if (cur !== null) out += `<details class="ts-area"><summary class="ts-area-h"><span translate="no">${esc(cur || '—')}</span> <small><b>${nSt}</b> สถานี</small></summary>${buf.join('')}</details>`; };
      glist.forEach((list, i) => { const a = areaOf(list[0]); if (a !== cur) { flush(); cur = a; buf = []; nSt = 0; } buf.push(blocks[i]); nSt++; });
      flush(); return out;
    }
    const dr = can ? readDraft() : null;
    host.innerHTML = `
      ${dr ? `<div class="ts-draft" role="status"><span>มีร่าง Time Study ที่ยังไม่ได้บันทึก · ${esc(dr.s.station || dr.s.name || 'ไม่มีชื่อ')} · ${(dr.s.elements || []).length} element · ${U().dateTxt(dr.at, true)}</span><button class="primary" id="ts-draft-go">กู้คืนร่าง</button><button id="ts-draft-drop">ทิ้งร่าง</button></div>` : ''}
      <div class="page-head">
        <div><h1>ศึกษางาน & จับเวลา</h1></div>
        ${can ? `<div class="head-btns">${window.CPS.sheet.configured() ? '<button class="ghost" id="ts-batch-open" type="button">🎬 AI วิเคราะห์หลายคลิป</button>' : ''}<button class="primary" id="ts-new">＋ บันทึกใหม่</button></div>` : ''}
      </div>
      ${can ? batchHtml() + aiDraftsHtml() : ''}
      ${!can ? '<div class="ro-banner">👁️ โหมดวิเคราะห์ (อ่านอย่างเดียว) — รวมข้อมูลหลายทีม</div>' : ''}
      ${studies.length > 3 ? '<label class="list-search"><span class="vh">ค้นหา</span><input type="search" id="ts-q" placeholder="ค้นหาสถานี / ชื่องาน / ผู้ปฏิบัติงาน"></label>' : ''}
      ${!studies.length ? '<div class="blank">ยังไม่มี Time Study ในพื้นที่นี้</div>' : '<p class="hint" style="margin:0 0 12px">รอบจับเวลาที่ใช้รหัสสถานีเดียวกันจะถูกรวมเป็นกลุ่มเดียว และคำนวณค่าเฉลี่ยให้อัตโนมัติ</p>' + listHtml()}`;
    const nb = host.querySelector('#ts-new'); if (nb) nb.onclick = () => { editing = blank(); renderEditor(); scrollTo(0, 0); };
    if (can) wireBatch();
    const dg = host.querySelector('#ts-draft-go'); if (dg) dg.onclick = () => { const d = readDraft(); if (!d) return renderList(); editing = d.s; snaps.set(editing, ''); laps = []; renderEditor(); scrollTo(0, 0); U().toast('กู้คืนร่างแล้ว — วิดีโอไม่ถูกเก็บในร่าง ถ้าจะจับเวลาต่อให้เลือกไฟล์วิดีโอเดิมอีกครั้ง', 7000); };
    const dd = host.querySelector('#ts-draft-drop'); if (dd) dd.onclick = async () => { if (await U().ask('ทิ้งร่าง Time Study นี้? ข้อมูลในร่างจะหายถาวร', [], { ok: 'ทิ้งร่าง', cancel: 'เก็บไว้', danger: true })) { dropDraft(); renderList(); } };
    host.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => { editing = structuredClone(D().listStudies().find(s => s.id === b.dataset.edit)); renderEditor(); scrollTo(0, 0); autoCheck(); });
    host.querySelectorAll('[data-round]').forEach(b => b.onclick = () => { editing = newRound(D().listStudies().find(s => s.id === b.dataset.round)); renderEditor(); scrollTo(0, 0); });
    host.querySelectorAll('[data-del]').forEach(b => b.onclick = () => {
      const s = D().listStudies().find(x => x.id === b.dataset.del); const k = s ? G.key(s) : '';
      const lk = submittedFor(s); if (lk) { U().toast('รอบนี้ใช้กับ OIS ที่ส่งอนุมัติแล้ว — ลบไม่ได้จนกว่าจะถอนการส่งหรือถูกส่งกลับแก้ไข' + ` (${lk.station})`, 6000); return; }
      // ลบรอบสุดท้ายของสถานี: เอาแถวสถานีที่ระบบสร้างจาก Time Study ออกจากสมดุลสถานีด้วย (เลิกทำได้ทั้งคู่)
      const left = k ? G.roundsOf(k).filter(x => x.id !== s.id).length : 1;
      const also = left ? [] : D().listStations().filter(r => G.key(r) === k && Number(r.rounds) > 0).map(r => ['stations', r.id]);
      D().removeUndo('studies', b.dataset.del, also.length ? 'ลบรอบจับเวลาแล้ว · เอาสถานีออกจากสมดุลสถานีด้วย' : 'ลบรอบจับเวลาแล้ว', () => { if (k) G.flow(k, { noCreate: true }); renderList(); }, also);   // ลบ/เลิกทำ ไม่สร้างงานวิเคราะห์ใหม่
    });
    const q = host.querySelector('#ts-q'); if (q) { const run = () => { const v = q.value.trim().toLowerCase(); host.querySelectorAll('.ts-group').forEach(g => { g.hidden = !!v && !g.textContent.toLowerCase().includes(v); const d = g.querySelector('details.ts-rounds'); if (d && v) d.open = !g.hidden; }); host.querySelectorAll('.ts-area').forEach(a => { a.hidden = !!v && !a.querySelector('.ts-group:not([hidden])'); if (v) a.open = !a.hidden; }); }; q.oninput = run; q.value = tsQuery; run(); q.addEventListener('input', () => tsQuery = q.value); }
  }
  // รอบใหม่ของสถานีเดิม: คัดลอกชื่อขั้นตอน ประเภท และคะแนนมาให้ เหลือแค่จับเวลา
  function newRound(prev) {
    const n = blank();
    n.station = prev.station || prev.name || ''; n.name = prev.name || ''; n.operator = prev.operator || ''; n.analyst = prev.analyst || ''; n.model = prev.model || D().modelLabel(D().listStations().find(r => D().group.key(r) === D().group.key(prev))) || ''; n.jph = prev.jph || (D().listStations().find(r => D().group.key(r) === D().group.key(prev)) || {}).jph || '';
    n.elements = (prev.elements || []).map(e => ({ id: U().uid(), name: e.name, sec: '', type: e.type, t: e.t || '', u: e.u || '', v: e.v || '', w: e.w || '', note: '' }));
    return n;
  }

  // ---------------- editor ----------------
  function renderEditor() {
    window.CPS.route && window.CPS.route();
    const { esc } = U();
    const s = editing;
    if (!s.ergo) s.ergo = { risk: '', notes: '', issues: [] };
    if (!snaps.has(s)) snaps.set(s, JSON.stringify(s));
    host.innerHTML = `
      <div class="page-head">
        <div><h1>บันทึก Time Study</h1></div>
        <div class="head-btns"><span id="ts-pin" class="ts-pin" aria-live="polite"></span><button id="ts-back" class="ghost">← กลับ</button><button id="ts-save" class="primary">บันทึกค่า</button></div>
        <nav class="ts-nav" aria-label="ส่วนของหน้านี้">${[['ts-s-info', 'ข้อมูลงาน'], ['ts-s-video', 'วิดีโอ'], ['ts-s-el', 'Element'], ['ts-s-ergo', 'การยศาสตร์'], ['ts-s-swct', 'SWCT'], ['ts-s-hands', 'สองมือ'], ['ts-s-ease', 'ความง่าย']].map(([id, l]) => `<button type="button" data-go="${id}">${l}</button>`).join('')}</nav>
      </div>
      <section class="panel" id="ts-s-info"><div class="panelhead"><h2>ข้อมูลงาน</h2></div>
        <div class="field-grid">
          ${fld('รหัสสถานี (ใช้รวมรอบจับเวลา)', 'station', s.station || '', 'เช่น CA-05A', '', true)}
          ${fld('ชื่องาน / กระบวนการ', 'name', s.name, 'เช่น ประกอบฝาปั๊ม', '', true)}
          ${fld('ผู้ปฏิบัติงาน', 'operator', s.operator)}
          ${(() => { const M = D().MODELS, cur = s.model || '', other = !!cur && !M.includes(cur);
            return `<label class="field"><span>รุ่นรถ (Model)<b class="req" aria-hidden="true"> *</b></span><select id="ts-model" aria-required="true"><option value="">— เลือกรุ่น —</option>${M.map(m => `<option value="${esc(m)}"${m === cur ? ' selected' : ''}>${esc(m)}</option>`).join('')}<option value="__other"${other ? ' selected' : ''}>อื่นๆ (ระบุ)</option></select>
              <input id="ts-model-other" placeholder="ระบุรุ่น เช่น C857 PHEV" value="${other ? esc(cur) : ''}"${other ? '' : ' hidden'} style="margin-top:6px"></label>`; })()}
          ${(() => { const cur = s.jph || (D().listStations().find(r => D().group.key(r) === D().group.key(s)) || {}).jph || '';
            return `<label class="field"><span>Target JPH (คัน/ชม.)<b class="req" aria-hidden="true"> *</b> · TAKT <b id="ts-takt">${U().num(cur) ? U().fmt(3600 / U().num(cur)) + ' วิ' : '—'}</b></span><input id="ts-jph" aria-required="true" type="number" min="1" step="1" inputmode="numeric" list="ts-jph-list" value="${esc(cur)}" placeholder="เช่น 22"><datalist id="ts-jph-list">${D().JPHS().map(j => `<option value="${j}">`).join('')}</datalist></label>`; })()}
          ${fld('วันที่', 'date', s.date, '', 'date', true)}
        </div>
      </section>

      <section class="panel ts-videopanel${videoUrl ? '' : ' no-video'}" id="ts-s-video">
        <div class="panelhead"><h2>วิดีโอ (ในเครื่อง — ไม่ถูกบันทึก)</h2>
          <div class="head-btns"><button id="ts-ai-top" type="button" class="ghost"${videoUrl ? '' : ' hidden'}>🤖 แยก element อัตโนมัติ (AI)</button><label class="filebtn">เลือก/ถ่ายวิดีโอ<input id="ts-file" class="vh" type="file" accept="video/*" capture="environment"></label></div>
        </div>
        <div class="ts-screen"><video id="ts-video" playsinline></video><div id="ts-empty" class="ts-empty">เลือกวิดีโอเพื่อเริ่มจับเวลา<small>หรือกรอก element และเวลาเองในตารางด้านล่าง</small></div></div>
        <div class="ts-transport">
          <button id="ts-back5" type="button">⏪ 5วิ</button>
          <button id="ts-stepb" type="button" aria-label="ย้อน 0.1 วินาที">◀ 0.1</button>
          <button id="ts-play" type="button">▶︎ เล่น</button>
          <button id="ts-stepf" type="button" aria-label="เดินหน้า 0.1 วินาที">0.1 ▶</button>
          <button id="ts-fwd5" type="button">5วิ ⏩</button>
          <label>ความเร็ว <select id="ts-rate"><option value="0.25">0.25x</option><option value="0.5">0.5x</option><option value="1" selected>1x</option><option value="1.5">1.5x</option><option value="2">2x</option></select></label>
          <span id="ts-time" class="ts-clock">0.0 / 0.0 วิ</span>
        </div>
        <div class="ts-capture">
          <button id="ts-mark" class="primary" type="button" ${videoUrl ? '' : 'disabled'}>① มาร์คจุดเริ่ม element</button>
          <button id="ts-lap" class="dark" type="button" disabled>✂ ตัดจบขั้นตอน (Lap)</button>
          <button id="ts-undo" class="ghost" type="button" disabled>↶ ย้อน Lap</button>
          <span id="ts-open" class="muted" aria-live="polite"></span>
          <span class="ts-keys">คีย์ลัด: <kbd>Space</kbd> ตัดจบขั้นตอน (หรือมาร์คเริ่ม) · <kbd>M</kbd> มาร์คจุดเริ่ม · <kbd>P</kbd> เล่น/หยุด · <kbd>Z</kbd> ย้อน Lap · <kbd>←</kbd><kbd>→</kbd> ทีละ 0.1 วิ (<kbd>Shift</kbd> ทีละ 1 วิ)</span>
        </div>
        <p class="hint">วิธีใช้: เล่นวิดีโอ → กด “มาร์คจุดเริ่ม” ตรงจุดเริ่มงาน → พอจบขั้นตอนกด “ตัดจบขั้นตอน” ระบบจะสร้างแถว element พร้อมเวลาให้อัตโนมัติ แล้วเริ่มจับขั้นถัดไปต่อเนื่อง ตั้งชื่อและเลือกประเภทได้ภายหลัง</p>
        <details class="ts-more"><summary>เครื่องมือเพิ่มเติม · แตกเฟรม · หาเสียงเครื่องมือ · AI แยก element</summary>
        <div class="ts-framebar">
          <button id="ts-frames-btn" type="button">🎞 แตกเฟรมจากวิดีโอ</button>
          <label>ทุก <select id="ts-frames-int"><option value="0.5">0.5 วิ</option><option value="1" selected>1 วิ</option><option value="2">2 วิ</option></select></label>
          <small id="ts-frames-msg" class="muted"></small>
        </div>
        <div id="ts-frames" class="ts-frames"></div>
        <div class="sound-strip"><button id="ts-sound" type="button" class="ghost">🔊 หาเสียงเครื่องมือ</button><button id="ts-sound-els" type="button" class="ghost" hidden>สร้าง element จากเสียง</button><label class="sound-opt"><input id="ts-speech" type="checkbox"> ใช้เสียงพูดบรรยายช่วย AI (ส่งเสียงให้ Gemini ถอดความ)</label><small id="ts-sound-msg" class="muted">เสียงเครื่องมือวิเคราะห์ในเครื่อง ไม่ส่งออก</small></div><div id="ts-sound-list" class="sound-list"></div>
        <div class="ai-strip"><button id="ts-ai" type="button" class="ghost">🤖 แยก element อัตโนมัติ (AI)</button><small>AI ร่าง element + เวลา + VA/NNVA/NVA + คะแนน + Ergonomic ให้ แล้วคนตรวจแก้ · เลือก AI (Gemini หรือ Claude) ได้ที่หน้าผู้ดูแล</small></div>
        </details>
      </section>

      <section class="panel" id="ts-s-el"><div class="panelhead"><h2>Element <span id="ts-count">0</span></h2>
        <div class="head-btns">${s.aiDraft ? '<small class="ai-done-note"><span class="ai-tag">AI</span> <span>AI วิดีโอแบ่ง element แล้ว และ AI อ่านชื่อขั้นตอนตรวจประเภทซ้ำให้อัตโนมัติ — กล่องสีฟ้า = ความเห็นต่าง</span></small>' : ''}<button id="ts-aitype" class="ghost" type="button" title="ส่งชื่อขั้นตอน เวลา และก้าวเดิน (ไม่มีภาพ) ให้ AI เสนอประเภท แล้วเลือกรับทีละแถว">🤖 AI เสนอประเภท</button><button id="ts-addrow" class="ghost" type="button">＋ แถว</button></div></div>
        <div id="ts-aitype-bar" class="ai-sug-bar" role="status" hidden></div>
        <div id="ts-table" class="tbl"></div>
        <div id="ts-metrics" class="mini-metrics"></div>
        <div id="ts-bar" class="stack"></div>
        <p class="hint">คะแนนความง่าย: 1 = ยากสุด, 5 = ง่ายสุด · คะแนน ≤ 3 ขึ้นสีแดง = จุดต้องปรับปรุง</p>
      </section>
      <details id="ts-s-ergo" class="panel ts-ergo"><summary class="panelhead"><h2>การยศาสตร์ (Ergonomic)</h2><small class="ts-sum"></small>
        <button id="ts-ergo-ai" type="button" class="ghost">🤖 ให้ AI ประเมิน</button></summary>
        <div class="field-grid">
          <label class="field"><span>ระดับความเสี่ยงรวม</span>
            <select id="ergo-risk">
              <option value="">— ยังไม่ประเมิน —</option>
              <option value="low">ต่ำ</option><option value="medium">ปานกลาง</option><option value="high">สูง</option>
            </select></label>
          <label class="field wide"><span>ปัญหา/จุดเสี่ยงที่พบ (ท่าทาง เอื้อม แรง ความถี่ ฯลฯ)</span>
            <textarea id="ergo-notes" rows="3" placeholder="เช่น ก้มหลังหยิบของซ้ำ ๆ, เอื้อมไกลเกิน 40 ซม., ยกเกิน 5 กก."></textarea></label>
        </div>
        <p class="hint">AI จะช่วยระบุท่าทางเสี่ยง (แนว RULA/REBA) และจับคู่กับ element ที่เกี่ยวข้องให้อัตโนมัติเมื่อเปิดใช้โหมด AI</p>
      </details>

      <section class="panel ts-after" id="ts-s-swct" data-fold="จะแสดงเมื่อมีเวลา element อย่างน้อย 1 แถว"><div class="panelhead"><h2><button type="button" class="ts-tog">ตารางงานมาตรฐาน (SWCT)</button></h2><small class="ts-sum"></small>
        <div class="head-btns"><label class="swct-takt" title="ว่าง = ใช้ TAKT ของสถานี">TAKT <input id="swct-takt" type="number" min="0" step="0.1" inputmode="decimal"> วิ</label><button id="swct-print" type="button" class="ghost">พิมพ์ SWCT</button></div></div>
        <div id="ts-swct" class="swct-wrap"></div>
      </section>
      <section class="panel ts-after" id="ts-s-hands" data-fold="จะแสดงเมื่อมีเวลา element อย่างน้อย 1 แถว"><div class="panelhead"><h2><button type="button" class="ts-tog">แผนภูมิสองมือ (Two-Handed Process Chart)</button></h2><small class="ts-sum"></small>
        <div class="head-btns"><label class="swct-takt">Proposed เทียบกับ <select id="th-cmp"></select></label><button id="th-print" type="button" class="ghost">พิมพ์</button></div></div>
        <div id="th-table" class="tbl"></div><div id="th-chart" class="swct-wrap"></div><div id="th-sum" class="th-sum"></div>
        <p class="hint">○ ทำงาน · ⇨ เคลื่อนย้าย · D รอ/มือว่าง · ▽ ถือค้าง · □ ตรวจสอบ · แถวละ 1 element · AI ร่างให้ แก้ได้ในตารางด้านบน · Proposed = เลือกรอบหลังปรับปรุงของสถานีเดียวกันมาเทียบ</p></section>
      <section class="panel ts-after" id="ts-s-ease" data-fold="จะแสดงเมื่อมีเวลา element อย่างน้อย 1 แถว"><div class="panelhead"><h2><button type="button" class="ts-tog">สรุปคะแนนความง่ายในการทำงาน</button></h2><small class="ts-sum"></small></div><div id="ts-ease"></div></section>`;

    // field bindings
    { const ms = host.querySelector('#ts-model'), mo = host.querySelector('#ts-model-other');
      ms.onchange = () => { const o = ms.value === '__other'; mo.hidden = !o; s.model = o ? mo.value.trim() : ms.value; if (o) mo.focus(); saveDraft(); };
      mo.oninput = () => { s.model = mo.value.trim(); saveDraft(); }; }
    { const ji = host.querySelector('#ts-jph'); ji.oninput = () => { const v = U().num(ji.value); s.jph = v > 0 ? v : ''; host.querySelector('#ts-takt').textContent = v > 0 ? U().fmt(3600 / v) + ' วิ' : '—'; saveDraft(); }; }
    host.querySelectorAll('[data-f]').forEach(inp => inp.oninput = () => { s[inp.dataset.f] = inp.value; if (inp.dataset.f === 'station') renderSwct(); saveDraft(); });
    host.querySelectorAll('#ts-s-info input, #ts-s-info select').forEach(x => x.addEventListener('input', () => { if (host.querySelector('.req-err')) markMissing(missingJob()); }));
    host.querySelector('#ts-back').onclick = async () => {
      { const tt = document.getElementById('toast'); if (tt && !tt.classList.contains('has-action')) tt.classList.remove('show'); }
      if (isDirty() && !(await U().ask('ยังไม่ได้บันทึก Time Study นี้ — ออกโดยไม่บันทึก? (ร่างยังเก็บไว้ในเครื่อง กู้คืนได้จากหน้ารายการ)', [], { ok: 'ออก (เก็บร่างไว้)', cancel: 'อยู่ต่อ' }))) return;
      leave(); renderList();
    };
    host.querySelector('#ts-save').onclick = saveStudy;
    // รายงาน (SWCT / สองมือ / ความง่าย) พับได้ · บนมือถือเริ่มแบบพับเพื่อให้หน้าจับเวลาสั้น
    const narrow = window.matchMedia && window.matchMedia('(max-width:720px)').matches;
    host.querySelectorAll('.ts-after').forEach(sec => {
      if (!(sec.id in tsClosed)) tsClosed[sec.id] = true;   // ผลวิเคราะห์พับไว้ก่อน (มีสรุปบรรทัดเดียวที่หัวข้อ) · งานหลักคือตาราง Element
      const tog = sec.querySelector('.ts-tog'), paint = () => { sec.classList.toggle('ts-closed', !!tsClosed[sec.id]); tog.setAttribute('aria-expanded', String(!tsClosed[sec.id])); };
      tog.onclick = () => { tsClosed[sec.id] = !tsClosed[sec.id]; paint(); };
      paint();
    });
    { const eg = host.querySelector('#ts-s-ergo'); if (eg) eg.addEventListener('toggle', sectionSums); host.querySelector('#ergo-risk')?.addEventListener('change', () => setTimeout(sectionSums, 0)); }
    host.querySelectorAll('.ts-nav [data-go]').forEach(b => b.onclick = () => {
      const sec = host.querySelector('#' + b.dataset.go); if (!sec) return;
      if (sec.tagName === 'DETAILS') sec.open = true;
      if (tsClosed[sec.id]) { tsClosed[sec.id] = false; sec.classList.remove('ts-closed'); const tg = sec.querySelector('.ts-tog'); if (tg) tg.setAttribute('aria-expanded', 'true'); }
      sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    host.querySelector('#ts-file').onchange = onFile;
    const v = host.querySelector('#ts-video');
    host.querySelector('#ts-play').onclick = () => { v.paused ? v.play() : v.pause(); };
    host.querySelector('#ts-back5').onclick = () => { v.currentTime = Math.max(0, v.currentTime - 5); };
    host.querySelector('#ts-fwd5').onclick = () => { v.currentTime = Math.min(v.duration || 0, v.currentTime + 5); };
    host.querySelector('#ts-stepb').onclick = () => step(-0.1);
    host.querySelector('#ts-stepf').onclick = () => step(0.1);
    host.querySelector('#ts-rate').onchange = e => v.playbackRate = parseFloat(e.target.value);
    v.addEventListener('timeupdate', updateClock);
    v.addEventListener('loadedmetadata', updateClock);
    v.addEventListener('play', () => host.querySelector('#ts-play').textContent = '⏸ หยุด');
    v.addEventListener('pause', () => host.querySelector('#ts-play').textContent = '▶︎ เล่น');
    host.querySelector('#ts-frames-btn').onclick = extractFrames;
    const tk = host.querySelector('#swct-takt'); tk.value = editing.takt || ''; tk.placeholder = stationTakt() ? String(stationTakt()) : '';
    tk.oninput = () => { editing.takt = tk.value; renderSwct(); };
    host.querySelector('#swct-print').onclick = printSwct;
    host.querySelector('#th-print').onclick = printHands;
    host.querySelector('#th-cmp').onchange = e => { editing.thCmp = e.target.value; renderHandsChart(); };
    host.querySelector('#ts-sound').onclick = () => findSounds(true);
    host.querySelector('#ts-sound-els').onclick = elementsFromSound;
    if (soundEvents.length) paintSounds();
    host.querySelector('#ts-mark').onclick = markStart;
    host.querySelector('#ts-lap').onclick = lap;
    host.querySelector('#ts-undo').onclick = undoLap;
    host.querySelector('#ts-aitype').onclick = aiTypes;
    host.querySelector('#ts-addrow').onclick = () => { s.elements.push({ id: U().uid(), name: '', sec: '', type: '', note: '' }); renderTable(); };
    host.querySelector('#ts-ai').onclick = aiAnalyze;
    // the AI button lives in the collapsed tools strip; this copy in the video header keeps it in sight once a video is loaded
    host.querySelector('#ts-ai-top').onclick = () => { const m = host.querySelector('.ts-more'); if (m) m.open = true; const b = host.querySelector('#ts-ai'); b.scrollIntoView({ block: 'center', behavior: 'smooth' }); aiAnalyze(); };
    const er = host.querySelector('#ergo-risk'); er.value = s.ergo.risk || ''; er.onchange = () => s.ergo.risk = er.value;
    const en = host.querySelector('#ergo-notes'); en.value = s.ergo.notes || ''; en.oninput = () => s.ergo.notes = en.value;
    host.querySelector('#ts-ergo-ai').onclick = e => { e.preventDefault(); host.querySelector('.ts-ergo').open = true; aiAnalyze(); };
    if (videoUrl) { v.src = videoUrl; host.querySelector('#ts-empty').hidden = true; }
    { const lk = submittedFor(s); if (lk && D().canEdit()) host.querySelector('.page-head').insertAdjacentHTML('afterend', unlockedId === s.id
        ? `<div class="ro-banner ts-lockbar">✎ กำลังแก้รอบที่ใช้กับ OIS ของ <b translate="no">${esc(lk.station)}</b> ที่ส่งอนุมัติแล้ว — การแก้ไม่เปลี่ยน OIS ที่ส่ง (ใช้ค่าตอนส่ง)</div>`
        : `<div class="ro-banner ts-lockbar">🔒 รอบนี้ใช้กับ OIS ของ <b translate="no">${esc(lk.station)}</b> ที่ส่งอนุมัติแล้ว — ดูได้อย่างเดียว · แก้ได้เมื่อถอนการส่งหรือถูกส่งกลับแก้ไข <button type="button" class="ghost" id="ts-unlock">แก้รอบนี้ต่อ</button></div>`);
      const ub = host.querySelector('#ts-unlock'); if (ub) ub.onclick = () => { unlockedId = s.id; renderEditor(); }; }
    renderTable();
  }
  // รอบที่ OIS ส่งแล้วใช้อยู่: อ่านอย่างเดียวจนกว่าจะกด "แก้รอบนี้ต่อ" (ปุ่มดู/เล่นวิดีโอ/พับส่วนยังใช้ได้)
  function applyLock() {
    if (!host || !editing || !submittedFor(editing) || unlockedId === editing.id || !D().canEdit()) return;
    host.querySelectorAll('#tab-timestudy input:not(#ts-file), #tab-timestudy select:not(#ts-rate):not(#th-cmp), #tab-timestudy textarea').forEach(x => { x.disabled = true; });
    host.querySelectorAll('#ts-save, #ts-addrow, #ts-aitype, .ai-take, .ai-take-blank, .r-del, #ts-ai, #ts-ai-top, #ts-ergo-ai, #ts-mark, #ts-lap, #ts-undo, .r-type button, #ts-frames-btn, #ts-sound, #ts-sound-els').forEach(b => { b.disabled = true; });
  }

  function fld(label, key, val, ph, type, req) {
    const { esc } = U();
    return `<label class="field"><span>${esc(label)}${req ? '<b class="req" aria-hidden="true"> *</b>' : ''}</span><input data-f="${key}" ${type ? `type="${type}"` : ''}${req ? ' aria-required="true"' : ''} value="${esc(val)}" placeholder="${esc(ph || '')}"></label>`;
  }
  // ข้อมูลงานที่ต้องกรอกครบก่อนบันทึก (เจ้าของกำหนด): รหัสสถานี ชื่องาน รุ่นรถ Target JPH วันที่
  function missingJob() {
    const e = editing || {}, miss = [];
    const blank = v => !String(v == null ? '' : v).trim();
    const pick = q => host.querySelector(q);
    if (blank(e.station)) miss.push(pick('[data-f="station"]'));
    if (blank(e.name)) miss.push(pick('[data-f="name"]'));
    if (blank(e.model)) { const ms = pick('#ts-model'); miss.push(ms && ms.value === '__other' ? pick('#ts-model-other') : ms); }
    if (!(U().num(e.jph) > 0)) miss.push(pick('#ts-jph'));
    if (blank(e.date)) miss.push(pick('[data-f="date"]'));
    return miss.filter(Boolean);
  }
  function markMissing(list) {
    host.querySelectorAll('.field .field-err.req-err').forEach(x => x.remove());
    host.querySelectorAll('.field [aria-required="true"].bad, #ts-model-other.bad').forEach(x => { x.classList.remove('bad'); x.removeAttribute('aria-invalid'); });
    list.forEach(x => { x.classList.add('bad'); x.setAttribute('aria-invalid', 'true'); const fl = x.closest('.field'); if (fl && !fl.querySelector('.req-err')) fl.insertAdjacentHTML('beforeend', '<small class="field-err req-err">ต้องกรอกช่องนี้</small>'); });
  }

  function onFile(e) {
    const f = e.target.files[0]; if (!f) return;
    cleanupVideo();
    videoUrl = URL.createObjectURL(f); videoFile = f; audioCache = null; soundEvents = [];
    const v = host.querySelector('#ts-video'); v.src = videoUrl;
    host.querySelector('#ts-empty').hidden = true;
    host.querySelector('.ts-videopanel').classList.remove('no-video');
    host.querySelector('#ts-ai-top').hidden = false;
    host.querySelector('#ts-mark').disabled = false;
  }
  function step(d) { const v = host && host.querySelector('#ts-video'); if (!v || !v.src) return; v.pause(); v.currentTime = Math.max(0, Math.min(v.duration || 0, v.currentTime + d)); }
  // keyboard: timing without reaching for the mouse
  document.addEventListener('keydown', e => {
    if (!editing || !host || !host.querySelector('#ts-video') || host.closest('[hidden]') || document.querySelector('dialog[open]')) return;
    const tg = e.target instanceof Element ? e.target : null;
    if ((tg && tg.closest('input, select, textarea, [contenteditable]')) || e.ctrlKey || e.metaKey || e.altKey) return;
    const v = host.querySelector('#ts-video'); if (!v.src) return;
    const k = e.code; // ปุ่มตามตำแหน่งบนคีย์บอร์ด ใช้ได้ทั้งแป้นไทยและอังกฤษ
    if (k === 'Space') { e.preventDefault(); boundary == null ? markStart() : lap(); }
    else if (k === 'KeyM') { e.preventDefault(); markStart(); }
    else if (k === 'KeyP') { e.preventDefault(); v.paused ? v.play() : v.pause(); }
    else if (k === 'KeyZ' || k === 'Backspace') { e.preventDefault(); undoLap(); }
    else if (k === 'ArrowLeft' || k === 'ArrowRight') { e.preventDefault(); step((k === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : 0.1)); }
  });
  function cleanupVideo() { if (videoUrl) { URL.revokeObjectURL(videoUrl); videoUrl = null; } videoFile = null; audioCache = null; soundEvents = []; boundary = null; }

  // แตกเฟรมจากวิดีโอเป็นแถบภาพย่อ (อยู่ในหน้าจอเท่านั้น ไม่ถูกบันทึก) — กดภาพเพื่อข้ามไปเวลานั้น
  let extracting = false;
  async function extractFrames() {
    const v = host.querySelector('#ts-video'); const box = host.querySelector('#ts-frames'); const msg = host.querySelector('#ts-frames-msg');
    if (!v.src || !v.duration) { U().toast('เลือกวิดีโอก่อน'); return; }
    if (extracting) return; extracting = true;
    const step = parseFloat(host.querySelector('#ts-frames-int').value) || 1;
    const MAX = 150; let times = []; for (let t = 0; t < v.duration && times.length < MAX; t += step) times.push(t);
    v.pause(); const back = v.currentTime; box.innerHTML = '';
    const c = document.createElement('canvas'); c.width = 160; c.height = Math.round(160 * (v.videoHeight || 9) / (v.videoWidth || 16));
    const ctx = c.getContext('2d');
    const seek = t => new Promise(res => { const h = () => { v.removeEventListener('seeked', h); res(); }; v.addEventListener('seeked', h); v.currentTime = t; });
    try {
      for (let i = 0; i < times.length; i++) {
        if (!host.contains(box)) break;
        await seek(times[i]); ctx.drawImage(v, 0, 0, c.width, c.height);
        const f = document.createElement('button'); f.type = 'button'; f.className = 'ts-frame';
        f.innerHTML = `<img alt="" src="${c.toDataURL('image/jpeg', 0.6)}"><small>${times[i].toFixed(1)}s</small>`;
        const t = times[i]; f.onclick = () => { v.currentTime = t; box.querySelectorAll('.ts-frame').forEach(x => x.classList.toggle('on', x === f)); };
        box.appendChild(f); msg.textContent = `${i + 1}/${times.length} เฟรม`;
      }
      if (times.length >= MAX) msg.textContent += ` (จำกัด ${MAX} เฟรม — เพิ่มช่วงเวลาเพื่อครอบคลุมทั้งคลิป)`;
    } catch (e) { msg.textContent = 'แตกเฟรมไม่สำเร็จ: ' + e.message; }
    v.currentTime = back; extracting = false;
  }

  // ---- เสียง: ถอดรหัสเสียงจากไฟล์ในเครื่อง ----
  async function decodeAudio() {
    if (!videoFile) throw new Error('เลือกวิดีโอจากเครื่องก่อน');
    if (audioCache && audioCache.file === videoFile) return audioCache.buffer;
    const AC = window.AudioContext || window.webkitAudioContext; const ctx = new AC();
    try {
      const buf = await ctx.decodeAudioData(await videoFile.arrayBuffer());
      audioCache = { file: videoFile, buffer: buf }; return buf;
    } catch (e) { throw new Error('อ่านเสียงจากไฟล์นี้ไม่ได้ (ไฟล์อาจไม่มีเสียง)'); }
    finally { try { ctx.close(); } catch (e) {} }
  }
  // หาช่วงเสียงดังเด่นกว่าเสียงพื้นหลัง (เช่น บล็อกไฟฟ้า เสียงคลิก) — คำนวณในเครื่องทั้งหมด
  function detectBursts(buf) {
    const sr = buf.sampleRate, win = Math.max(1, Math.round(sr * 0.05)), n = Math.floor(buf.length / win);
    const chs = []; for (let c = 0; c < buf.numberOfChannels; c++) chs.push(buf.getChannelData(c));
    const db = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let sum = 0; const o = i * win;
      for (let j = 0; j < win; j++) { let x = 0; for (const ch of chs) x += ch[o + j]; x /= chs.length; sum += x * x; }
      db[i] = 10 * Math.log10(sum / win + 1e-12);
    }
    const sorted = Array.from(db).sort((a, b) => a - b); const pct = q => sorted[Math.min(n - 1, Math.floor(q * n))];
    const floor = pct(0.2);
    // ปรับตามคลิป: เอาเฉพาะช่วงที่ดังติดอันดับ 7% แรก และดังกว่าเสียงพื้นหลังอย่างน้อย 6 dB (โรงงานเสียงดัง + ไมค์มือถือบีบเสียง)
    let thr = Math.max(floor + 6, pct(0.93)), ev = [];
    for (let pass = 0; pass < 6; pass++) {
      ev = []; let st = -1, gap = 0;
      for (let i = 0; i <= n; i++) {
        const loud = i < n && db[i] >= thr;
        if (loud) { if (st < 0) st = i; gap = 0; }
        else if (st >= 0) { gap++; if (gap > 6 || i === n) { const end = i - gap + 1; if ((end - st) * 0.05 >= 0.3) { let pk = -200; for (let k = st; k < end; k++) pk = Math.max(pk, db[k]); ev.push({ start: +(st * 0.05).toFixed(1), end: +(end * 0.05).toFixed(1), db: Math.round(pk - floor) }); } st = -1; gap = 0; } }
      }
      if (ev.length <= 60) break; thr += 3;
    }
    return ev;
  }
  async function findSounds(show) {
    const msg = host.querySelector('#ts-sound-msg');
    try {
      msg.textContent = 'กำลังวิเคราะห์เสียง…';
      const buf = await decodeAudio(); soundEvents = detectBursts(buf);
      msg.textContent = soundEvents.length ? `พบเสียงเครื่องมือ ${soundEvents.length} ช่วง (คำนวณในเครื่อง)` : 'ไม่พบช่วงเสียงดังเด่นชัด';
      if (show) paintSounds();
      return soundEvents;
    } catch (e) { msg.textContent = e.message; soundEvents = []; if (show) paintSounds(); return []; }
  }
  function paintSounds() {
    const box = host.querySelector('#ts-sound-list'); const v = host.querySelector('#ts-video');
    host.querySelector('#ts-sound-els').hidden = !soundEvents.length;
    box.innerHTML = soundEvents.map((e, i) => `<button type="button" class="sound-chip" data-i="${i}">🔊 ${e.start.toFixed(1)}–${e.end.toFixed(1)} วิ</button>`).join('');
    box.querySelectorAll('.sound-chip').forEach(b => b.onclick = () => { v.currentTime = soundEvents[+b.dataset.i].start; });
  }
  // แบ่งคลิปเป็นช่วง "มีเสียงเครื่องมือ" กับ "ช่วงระหว่างนั้น" เป็นร่าง element ให้คนตั้งชื่อต่อ
  async function elementsFromSound() {
    const v = host.querySelector('#ts-video'); if (!soundEvents.length) return;
    if (editing.elements.length && !(await U().ask('แทนที่ element ที่มีอยู่ด้วยช่วงที่แบ่งจากเสียง?', []))) return;
    const out = []; let t = 0, k = 0; const dur = v.duration || soundEvents[soundEvents.length - 1].end;
    const push = (a, b, name, type) => { const sec = Math.round((b - a) * 10) / 10; if (sec >= 0.3) out.push({ id: U().uid(), name, sec, type, note: `${a.toFixed(1)}–${b.toFixed(1)} วิ`, sound: true }); };
    for (const e of soundEvents) { push(t, e.start, '', 'NNVA'); push(e.start, e.end, `ใช้เครื่องมือ ${++k}`, 'VA'); t = e.end; }
    push(t, dur, '', 'NNVA');
    editing.elements = out; renderEditor();
    U().toast('แบ่งช่วงจากเสียงแล้ว — ตั้งชื่อขั้นตอนและตรวจประเภทต่อ' + ` (${out.length})`);
  }
  // แปลงเสียงเป็น WAV 8 kHz โมโน (สำหรับถอดเสียงพูดเท่านั้น)
  async function speechWav(buf, maxSec) {
    const sec = Math.min(buf.duration, maxSec), rate = 8000;
    const off = new OfflineAudioContext(1, Math.ceil(sec * rate), rate);
    const src = off.createBufferSource(); src.buffer = buf; src.connect(off.destination); src.start(0, 0, sec);
    const pcm = (await off.startRendering()).getChannelData(0);
    const ab = new ArrayBuffer(44 + pcm.length * 2), dv = new DataView(ab);
    const w = (o, str) => { for (let i = 0; i < str.length; i++) dv.setUint8(o + i, str.charCodeAt(i)); };
    w(0, 'RIFF'); dv.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVEfmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); w(36, 'data'); dv.setUint32(40, pcm.length * 2, true);
    for (let i = 0; i < pcm.length; i++) { const x = Math.max(-1, Math.min(1, pcm[i])); dv.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true); }
    const bytes = new Uint8Array(ab); let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  // ---- AI วิเคราะห์อัตโนมัติ: ส่งเฟรมภาพไปให้ Gemini ผ่าน Apps Script แล้วเติม element/เวลา/ประเภท/คะแนน/Ergonomic ----
  let aiBusy = false;
  async function grabFrames(v, maxFrames, width) {
    const step = Math.max(1, v.duration / maxFrames); const times = [];
    for (let t = 0; t < v.duration && times.length < maxFrames; t += step) times.push(Math.round(t * 10) / 10);
    const c = document.createElement('canvas'); c.width = width; c.height = Math.round(width * (v.videoHeight || 9) / (v.videoWidth || 16));
    const ctx = c.getContext('2d');
    const seek = t => new Promise(res => { const h = () => { v.removeEventListener('seeked', h); res(); }; v.addEventListener('seeked', h); v.currentTime = t; });
    const out = [];
    for (const t of times) { await seek(t); ctx.drawImage(v, 0, 0, c.width, c.height); out.push({ t, data: c.toDataURL('image/jpeg', 0.6).split(',')[1] }); }
    return out;
  }
  async function aiAnalyze() {
    const v = host.querySelector('#ts-video');
    if (aiBusy) return;
    if (!v.src || !v.duration) { U().toast('เลือกวิดีโอก่อน'); return; }
    if (!window.CPS.sheet.configured()) { U().toast('เครื่องนี้ยังไม่เชื่อมข้อมูลกลาง — ขอลิงก์สำหรับทีมจากผู้ดูแลระบบ'); return; }
    const yes = async m => !!(await U().ask(m, []));
    const useSpeech = !!(host.querySelector('#ts-speech') || {}).checked;
    if (!await yes(useSpeech ? 'ส่งภาพนิ่งจากวิดีโอนี้ (สูงสุด 40 ภาพ) และเสียงพูดในคลิป ไปให้ AI วิเคราะห์ ผ่าน Apps Script ของคุณ?' : 'ส่งภาพนิ่งจากวิดีโอนี้ (สูงสุด 40 ภาพ) ไปให้ AI วิเคราะห์ ผ่าน Apps Script ของคุณ?')) return;
    const vSig = videoFile ? [videoFile.name, videoFile.size, Math.round(v.duration * 10)].join('|') : '';
    if (vSig && editing.aiVideoSig === vSig) { U().toast('AI วิเคราะห์คลิปนี้ในรอบนี้ไปแล้ว — ไม่ส่งซ้ำเพื่อประหยัดเครดิต'); return; }
    if (editing.elements.length && !await yes('แทนที่ element ที่มีอยู่ด้วยผลจาก AI?')) return;
    aiBusy = true; const btn = host.querySelector('#ts-ai'); const label = btn.textContent; btn.disabled = true;
    try {
      // เริ่มถอดเสียงพูดทันที (ส่งให้ AI) ไปพร้อมกับตัดภาพและหาเสียงเครื่องมือในเครื่อง
      const dur = Math.round(v.duration * 10) / 10;
      const speechJob = (useSpeech && videoFile) ? (async () => {
        try {
          const audio = await speechWav(await decodeAudio(), 600);
          const tr = await window.CPS.sheet.call({ action: 'transcribe' }, { audio, mime: 'audio/wav', duration: dur });
          if (tr.ok) return (tr.speech || []).filter(x => x && x.text);
          U().toast('ถอดเสียงพูดไม่สำเร็จ ใช้ภาพและเสียงเครื่องมืออย่างเดียว: ' + (tr.error || ''));
        } catch (e) { U().toast('ถอดเสียงพูดไม่สำเร็จ ใช้ภาพและเสียงเครื่องมืออย่างเดียว: ' + e.message); }
        return [];
      })() : Promise.resolve([]);
      btn.textContent = useSpeech ? 'กำลังเตรียมภาพ + ถอดเสียงพูด…' : 'กำลังเตรียมภาพ…'; v.pause(); const back = v.currentTime;
      const frames = await grabFrames(v, 40, 384); v.currentTime = back;
      btn.textContent = 'กำลังวิเคราะห์เสียง…';
      const sound = videoFile ? (soundEvents.length ? soundEvents : await findSounds(true)) : [];
      if (useSpeech) btn.textContent = 'AI กำลังถอดเสียงพูด…';
      const speech = await speechJob;
      btn.textContent = 'AI กำลังวิเคราะห์ภาพ…';
      const res = await window.CPS.sheet.call({ action: 'ai' }, { frames, duration: dur, hands: true, name: editing.name || '', sound: sound.map(e => [e.start, e.end]), speech: speech.map(x => ({ start: +x.start || 0, end: +x.end || 0, text: String(x.text).slice(0, 200) })) });
      if (!res.ok) throw new Error(res.error || 'AI ตอบกลับผิดปกติ');
      const ok = ['VA', 'NNVA', 'NVA']; const s15 = n => { n = parseInt(n, 10); return n >= 1 && n <= 5 ? String(n) : ''; };
      const els = (res.elements || []).map(e => ({
        id: U().uid(), name: String(e.name || ''), sec: Math.max(0, Math.round((U().num(e.end) - U().num(e.start)) * 10) / 10),
        type: ok.includes(e.type) ? e.type : 'NNVA', waste: okWaste(e.type, e.waste), t: s15(e.t), u: s15(e.u), v: s15(e.v), w: s15(e.w), steps: Math.max(0, Math.round(U().num(e.steps))), note: '', ai: true, _span: [U().num(e.start), U().num(e.end)]
      })).filter(e => e.sec > 0);
      const spans = els.map(e => { const sp = e._span; delete e._span; return sp; });
      if (!els.length) throw new Error('AI ไม่พบ element');
      const hands1 = res.hands ? applyHands(els, (res.elements || []).filter(e => U().num(e.end) - U().num(e.start) > 0)) : 0;
      editing.elements = els; editing.aiDraft = true; editing.aiVideoTyped = true; if (vSig) editing.aiVideoSig = vSig;
      if (res.ergo) { editing.ergo.risk = ['low', 'medium', 'high'].includes(res.ergo.risk) ? res.ergo.risk : editing.ergo.risk; if (res.ergo.notes) editing.ergo.notes = String(res.ergo.notes); }
      renderEditor();
      U().toast('AI ร่างให้ ' + els.length + ' element' + (sound.length ? ` (ใช้เสียงเครื่องมือ ${sound.length} ช่วง` + (speech.length ? ` + คำพูด ${speech.length} ช่วง)` : ')') : '') + ' — กรุณาตรวจและแก้ก่อนบันทึก');
      // คำขอที่ 2 (เฉพาะเมื่อคำขอแรกไม่ได้ให้มือซ้าย/ขวามา เช่น ใช้ Gemini): ร่างแบบงาน เวลาเครื่อง และมือซ้าย/ขวา
      const b2 = host.querySelector('#ts-ai'); if (b2 && !hands1) { b2.disabled = true; b2.textContent = 'AI กำลังร่างแบบงาน / มือซ้าย-ขวา…'; }
      if (!hands1) try {
        const det = await window.CPS.sheet.call({ action: 'aidetail' }, { frames, elements: els.map((e, i) => ({ i, name: e.name, start: spans[i][0], end: spans[i][1] })) });
        if (!det.ok) throw new Error(det.error || 'AI ตอบกลับผิดปกติ');
        let n = 0;
        if (editing.elements === els) (det.items || []).forEach(it => {
          const e = els[parseInt(it && it.i, 10)]; if (!e) return;
          if (KINDS.some(k => k[0] === it.kind)) e.kind = it.kind;
          e.mach = it.kind === 'auto' && U().num(it.mach) > 0 ? Math.round(U().num(it.mach) * 10) / 10 : '';
          const l = handOf(it.lh), r = handOf(it.rh); if (l) e.lh = l; if (r) e.rh = r; n++;
        });
        if (editing.elements === els) { renderTable(); U().toast('AI ร่างแบบงาน / มือซ้าย-ขวา ให้ ' + n + ' element — กรุณาตรวจก่อนบันทึก'); }
      } catch (e) { U().toast('ร่างแบบงาน / มือซ้าย-ขวา ไม่สำเร็จ (element ที่แบ่งไว้ยังอยู่): ' + e.message); }
      // ไม่ตรวจประเภทซ้ำอัตโนมัติ: AI วิดีโอใช้เกณฑ์ของโรงงานชุดเดียวกันแล้ว (ประหยัดเครดิต) · กด "AI เสนอประเภท" เองได้
      const b3 = host.querySelector('#ts-ai'); if (b3) { b3.disabled = false; b3.textContent = label; }
    } catch (e) { U().toast('AI วิเคราะห์ไม่สำเร็จ: ' + e.message); btn.textContent = label; btn.disabled = false; }
    aiBusy = false;
  }

  // ---- AI วิเคราะห์หลายคลิป: ตัดภาพในเครื่อง ส่งให้ AI ครั้งละ 3 คลิป · ผลเป็นร่างรอตรวจ 1 รอบต่อคลิป (ไม่บันทึกเอง) ----
  const AID = 'cps-ie-ts-aidrafts-v1', BATCH_PAR = 3;
  let batch = null, openAiDraft = null;   // batch = { items: [{ id, file, name, station, dur, st, msg }], running }
  function aiDrafts() { try { const a = JSON.parse(localStorage.getItem(AID)) || []; return a.filter(d => d && d.s && d.scope === scopeId()); } catch (e) { return []; } }
  function aiDraftAll() { try { return JSON.parse(localStorage.getItem(AID)) || []; } catch (e) { return []; } }
  function aiDraftPut(d) { const a = aiDraftAll(); a.push(d); try { localStorage.setItem(AID, JSON.stringify(a.slice(-30))); } catch (e) { U().toast('เก็บร่างจาก AI ไม่ได้ — พื้นที่ในเครื่องเต็ม'); } }
  function aiDraftDel(id) { try { localStorage.setItem(AID, JSON.stringify(aiDraftAll().filter(d => d.id !== id))); } catch (e) {} }
  const ST_TXT = { wait: 'รอคิว', frames: 'กำลังตัดภาพ…', sound: 'กำลังวิเคราะห์เสียง…', check: 'AI กำลังตรวจประเภทซ้ำ…', ai: 'AI กำลังแบ่ง element…', hands: 'AI กำลังร่างมือซ้าย/ขวา…', done: '✓ เสร็จ', err: '✗ ไม่สำเร็จ' };
  function stationCodes() { return [...new Set(D().listStations().map(r => String(r.station || '').trim()).concat(D().listStudies().map(x => String(x.station || '').trim())).filter(Boolean))].sort(); }
  function batchHtml() {
    if (!batch) return '';
    const { esc } = U(), run = batch.running, its = batch.items, need = its.filter(x => !String(x.station || '').trim()).length;
    const needJob = [!String(batch.model || '').trim() ? 'รุ่นรถ' : '', !(U().num(batch.jph) > 0) ? 'Target JPH' : ''].filter(Boolean);
    const M = D().MODELS, mOther = !!batch.model && !M.includes(batch.model) || batch.mOther;
    return `<section class="panel ts-batch" id="ts-batch"><div class="panelhead"><h2>🎬 AI วิเคราะห์หลายคลิป <button type="button" class="help-i" data-help="help-batch" aria-label="วิธีใช้ AI หลายคลิป">ⓘ</button></h2>${run ? '' : '<button type="button" class="linklike" id="tb-close">ปิด</button>'}</div>
      <div class="tb-body">
        <p class="hint"><span>เลือกวิดีโอได้หลายไฟล์ · คลิปไม่ถูกอัปโหลด — ส่งภาพนิ่งคลิปละไม่เกิน 40 ภาพ · ผลแต่ละคลิปเป็นร่าง 1 รอบ เปิดตรวจได้ทันทีที่คลิปนั้นเสร็จ</span> · AI ×${BATCH_PAR}</p>
        ${run ? '' : `<div class="tb-opts"><label><input type="checkbox" id="tb-sound"${batch.sound ? ' checked' : ''}> <span>ใช้เสียงเครื่องมือช่วยแบ่ง element (วิเคราะห์ในเครื่อง ไม่ส่งเสียงออก)</span></label>
          <label><input type="checkbox" id="tb-speech"${batch.speech ? ' checked' : ''}> <span>ใช้เสียงพูดบรรยายในคลิป (ส่งเสียงให้ Gemini ถอดความ)</span></label></div>`}
        ${run ? '' : `<div class="tb-pick"><label class="filebtn ghost">＋ เลือกวิดีโอ<input id="tb-files" class="vh" type="file" accept="video/*" multiple></label>
          <label class="field tb-all"><span>สถานีของทุกคลิป</span><input id="tb-all" list="tb-codes" placeholder="เช่น GA-CAA-01" value="${esc(batch.all || '')}"></label></div>`}
        ${run ? `<p class="tb-jobro">รุ่นรถ <b>${esc(batch.model)}</b> · Target JPH <b>${esc(batch.jph)}</b> (TAKT ${U().fmt(3600 / U().num(batch.jph))} วิ) — ใช้กับทุกคลิป</p>` : `<div class="tb-job">
          <label class="field"><span>รุ่นรถของทุกคลิป<b class="req" aria-hidden="true"> *</b></span><select id="tb-model" aria-required="true"><option value="">— เลือกรุ่น —</option>${M.map(m => `<option value="${esc(m)}"${m === batch.model && !mOther ? ' selected' : ''}>${esc(m)}</option>`).join('')}<option value="__other"${mOther ? ' selected' : ''}>อื่นๆ (ระบุ)</option></select>
            <input id="tb-model-other" placeholder="ระบุรุ่น เช่น C857 PHEV" value="${mOther ? esc(batch.model || '') : ''}"${mOther ? '' : ' hidden'} style="margin-top:6px"></label>
          <label class="field"><span>Target JPH ของทุกคลิป<b class="req" aria-hidden="true"> *</b> · TAKT <b id="tb-takt">${U().num(batch.jph) > 0 ? U().fmt(3600 / U().num(batch.jph)) + ' วิ' : '—'}</b></span><input id="tb-jph" type="number" min="1" step="1" inputmode="numeric" list="tb-jph-list" aria-required="true" value="${esc(batch.jph || '')}" placeholder="เช่น 22"><datalist id="tb-jph-list">${D().JPHS().map(j => `<option value="${j}">`).join('')}</datalist></label></div>`}
        <datalist id="tb-codes">${stationCodes().map(x => `<option value="${esc(x)}">`).join('')}</datalist>
        ${its.length ? `<ol class="tb-list">${its.map(x => `<li data-id="${x.id}" class="tb-${x.st}"><span class="tb-file" translate="no">${esc(x.name)}</span><small>${x.dur ? x.dur.toFixed(0) + ' วิ' : ''}</small>
          <input class="tb-st" list="tb-codes" value="${esc(x.station || '')}" placeholder="รหัสสถานี" aria-label="รหัสสถานีของ ${esc(x.name)}"${run || x.st === 'done' ? ' disabled' : ''}>
          <span class="tb-state">${esc(ST_TXT[x.st] || '')}${x.msg ? ` <small>${esc(x.msg)}</small>` : ''}</span>${x.draftId && aiDrafts().some(d => d.id === x.draftId) ? `<button type="button" class="ghost tb-open" data-aid="${x.draftId}">เปิดตรวจ</button>` : ''}${x.station && submittedFor({ station: x.station, name: x.station }) ? '<small class="tb-lock">🔒 <span>สถานีนี้ส่ง OIS แล้ว — ร่างจะเปิดแบบล็อก ต้องกด “แก้รอบนี้ต่อ” ก่อนบันทึก</span></small>' : ''}
          ${run || x.st === 'done' ? '' : '<button type="button" class="r-del tb-del" aria-label="เอาคลิปนี้ออก">✕</button>'}</li>`).join('')}</ol>` : '<p class="muted">ยังไม่ได้เลือกวิดีโอ</p>'}
        ${its.some(x => x.st !== 'done') ? `<div class="wf-btnrow"><button type="button" class="primary" id="tb-go"${run || !its.length || need || needJob.length ? ' disabled' : ''}>${run ? 'AI กำลังวิเคราะห์…' : `ส่งให้ AI วิเคราะห์ ${its.filter(x => x.st !== 'done').length} คลิป`}</button>${need && !run ? `<small class="muted">ใส่รหัสสถานีให้ครบก่อน (ขาด ${need} คลิป)</small>` : ''}${needJob.length && !run ? `<small class="muted">${esc(needJob.length > 1 ? 'เลือกรุ่นรถและใส่ Target JPH ก่อน' : needJob[0] === 'รุ่นรถ' ? 'เลือกรุ่นรถก่อน' : 'ใส่ Target JPH ก่อน')}</small>` : ''}</div>` : ''}
      </div></section>`;
  }
  function aiDraftsHtml() {
    const list = aiDrafts(); if (!list.length) return '';
    const { esc, fmt } = U();
    return `<section class="panel ts-aidrafts"><div class="panelhead"><h2><span class="ai-tag">AI</span> ร่างจาก AI รอตรวจ <span>${list.length}</span></h2></div>
      <div class="recent">${list.map(d => { const t = U().totals(d.s.elements); return `<div class="recent-row ts-row"><span class="tag" translate="no">${esc(d.s.station || '—')}</span>
        <small translate="no">${esc(d.file || '')}</small><em>${(d.s.elements || []).length} element · ${fmt(t.ct)} วิ</em>
        <span class="row-btns"><button class="primary" data-aid="${d.id}">เปิดตรวจ</button><button class="r-del" data-aidel="${d.id}" aria-label="ทิ้งร่างนี้">✕</button></span></div>`; }).join('')}</div>
      <p class="hint" style="margin:8px 16px 12px">เปิดตรวจทีละรอบ แก้ให้ถูกแล้วกด “บันทึกค่า” — ถ้าต้องการดูคลิปประกอบ ให้เลือกไฟล์เดิมในส่วนวิดีโอ</p></section>`;
  }
  function batchRow(id) {
    const x = batch && batch.items.find(i => i.id === id), li = host && !editing && host.querySelector(`.tb-list li[data-id="${id}"]`);
    if (!x || !li) return;
    li.className = 'tb-' + x.st; li.querySelector('.tb-state').innerHTML = U().esc(ST_TXT[x.st] || '') + (x.msg ? ` <small>${U().esc(x.msg)}</small>` : '');
    if (x.draftId && !li.querySelector('.tb-open')) { li.querySelector('.tb-state').insertAdjacentHTML('afterend', `<button type="button" class="ghost tb-open" data-aid="${x.draftId}">เปิดตรวจ</button>`); wireDrafts(li); }
    // กล่อง "ร่างจาก AI รอตรวจ" อัปเดตทันทีที่มีคลิปเสร็จ
    const box = host.querySelector('.ts-aidrafts'), html = aiDraftsHtml();
    if (box) box.outerHTML = html; else if (html) host.querySelector('#ts-batch').insertAdjacentHTML('afterend', html);
    const nb = host.querySelector('.ts-aidrafts'); if (nb) wireDrafts(nb);
  }
  function wireDrafts(root) {
    root.querySelectorAll('[data-aid]').forEach(b => b.onclick = () => { const d = aiDrafts().find(x => x.id === b.dataset.aid); if (!d) return renderList();
      editing = structuredClone(d.s); openAiDraft = d.id; if (d.sug) setSuggestions(d.sug); renderEditor(); scrollTo(0, 0); if (!d.sug) autoCheck();
      U().toast(batch && batch.running ? 'ร่างจาก AI — ตรวจแล้วกด “บันทึกค่า” · คลิปที่เหลือยังวิเคราะห์ต่อ กลับมาที่รายการเพื่อดูความคืบหน้า' : 'ร่างจาก AI — ตรวจ element เวลา และประเภท แล้วกด “บันทึกค่า”', 6000); });
    root.querySelectorAll('[data-aidel]').forEach(b => b.onclick = async () => { if (await U().ask('ทิ้งร่างจาก AI นี้? (ไม่กระทบ Time Study ที่บันทึกแล้ว)', [], { ok: 'ทิ้งร่าง', cancel: 'เก็บไว้', danger: true })) { aiDraftDel(b.dataset.aidel); renderList(); } });
  }
  function wireBatch() {
    const ob = host.querySelector('#ts-batch-open'); if (ob) ob.onclick = () => { if (!batch) { const s0 = D().listStations()[0] || {}; batch = { items: [], running: false, all: '', sound: true, speech: false, model: D().modelLabel(s0) || '', jph: U().num(s0.jph) > 0 ? U().num(s0.jph) : '' }; } renderList(); const p = host.querySelector('#ts-batch'); if (p) p.scrollIntoView({ block: 'start', behavior: 'smooth' }); };
    wireDrafts(host);
    if (!batch) return;
    const cl = host.querySelector('#tb-close'); if (cl) cl.onclick = () => { batch = null; renderList(); };
    const so = host.querySelector('#tb-sound'); if (so) so.onchange = () => { batch.sound = so.checked; };
    const sp = host.querySelector('#tb-speech'); if (sp) sp.onchange = () => { batch.speech = sp.checked; };
    { const ms = host.querySelector('#tb-model'), mo = host.querySelector('#tb-model-other'), ji = host.querySelector('#tb-jph');
      const goState = () => { const g = host.querySelector('#tb-go'); if (g) renderList(); };
      if (ms) ms.onchange = () => { const o = ms.value === '__other'; batch.mOther = o; mo.hidden = !o; batch.model = o ? mo.value.trim() : ms.value; if (o) mo.focus(); else goState(); };
      if (mo) mo.onchange = () => { batch.model = mo.value.trim(); goState(); };
      if (ji) { ji.oninput = () => { const v = U().num(ji.value); batch.jph = v > 0 ? v : ''; host.querySelector('#tb-takt').textContent = v > 0 ? U().fmt(3600 / v) + ' วิ' : '—'; }; ji.onchange = goState; } }
    const all = host.querySelector('#tb-all'); if (all) all.onchange = () => { batch.all = all.value.trim(); batch.items.forEach(x => { if (x.st !== 'done' && (!x.station || x.auto)) { x.station = batch.all; x.auto = true; } }); renderList(); };
    const fi = host.querySelector('#tb-files'); if (fi) fi.onchange = async () => {
      const files = [...fi.files].filter(f => /^video\//.test(f.type) || /\.(mp4|mov|m4v|webm|avi)$/i.test(f.name));
      for (const f of files) batch.items.push({ id: U().uid(), file: f, name: f.name, station: batch.all || '', auto: !!batch.all, dur: 0, st: 'wait', msg: '' });
      renderList();
      for (const x of batch.items) if (!x.dur && x.file) { try { x.dur = await clipDuration(x.file); } catch (e) { x.msg = 'เปิดไฟล์นี้ไม่ได้'; } }
      renderList();
    };
    host.querySelectorAll('.tb-st').forEach(inp => inp.onchange = () => { const x = batch.items.find(i => i.id === inp.closest('li').dataset.id); if (x) { x.station = inp.value.trim(); x.auto = false; renderList(); } });
    host.querySelectorAll('.tb-del').forEach(b => b.onclick = () => { batch.items = batch.items.filter(i => i.id !== b.closest('li').dataset.id); renderList(); });
    const go = host.querySelector('#tb-go'); if (go) go.onclick = runBatch;
  }
  function clipVideo(file) {
    return new Promise((ok, no) => {
      const v = document.createElement('video'); v.muted = true; v.preload = 'auto'; v.playsInline = true;
      const url = URL.createObjectURL(file); v.onloadedmetadata = () => ok({ v, url }); v.onerror = () => { URL.revokeObjectURL(url); no(new Error('เปิดวิดีโอไม่ได้')); }; v.src = url;
    });
  }
  async function clipDuration(file) { const { v, url } = await clipVideo(file); const d = v.duration; URL.revokeObjectURL(url); return d; }
  async function runOne(x) {
    const upd = (st, msg) => { x.st = st; x.msg = msg || ''; batchRow(x.id); };
    let clip = null;
    try {
      upd('frames'); clip = await clipVideo(x.file);
      const v = clip.v, dur = Math.round(v.duration * 10) / 10, frames = await grabFrames(v, 40, 384);
      let sound = [], speech = [];
      if (batch.sound || batch.speech) {
        upd('sound');
        try {
          const AC = window.AudioContext || window.webkitAudioContext, ac = new AC();
          let buf; try { buf = await ac.decodeAudioData(await x.file.arrayBuffer()); } finally { try { ac.close(); } catch (e) {} }
          if (batch.sound) sound = detectBursts(buf);
          if (batch.speech) { const tr = await window.CPS.sheet.call({ action: 'transcribe' }, { audio: await speechWav(buf, 600), mime: 'audio/wav', duration: dur }); if (tr.ok) speech = (tr.speech || []).filter(s0 => s0 && s0.text); }
        } catch (e) { /* คลิปไม่มีเสียงหรืออ่านเสียงไม่ได้ — ใช้ภาพอย่างเดียว */ }
      }
      upd('ai');
      const res = await window.CPS.sheet.call({ action: 'ai' }, { frames, duration: dur, hands: true, name: x.station, sound: sound.map(e => [e.start, e.end]), speech: speech.map(s0 => ({ start: +s0.start || 0, end: +s0.end || 0, text: String(s0.text).slice(0, 200) })) });
      if (!res.ok) throw new Error(res.error || 'AI ตอบกลับผิดปกติ');
      const ok = ['VA', 'NNVA', 'NVA'], s15 = n => { n = parseInt(n, 10); return n >= 1 && n <= 5 ? String(n) : ''; };
      const raw = (res.elements || []).map(e => ({ e, a: U().num(e.start), b: U().num(e.end) })).filter(o => o.b - o.a > 0);
      const els = raw.map(({ e, a, b }) => ({ id: U().uid(), name: String(e.name || ''), sec: Math.round((b - a) * 10) / 10, type: ok.includes(e.type) ? e.type : 'NNVA', waste: okWaste(e.type, e.waste),
        t: s15(e.t), u: s15(e.u), v: s15(e.v), w: s15(e.w), steps: Math.max(0, Math.round(U().num(e.steps))), note: '', ai: true }));
      if (!els.length) throw new Error('AI ไม่พบ element');
      const st = blank(); st.station = x.station; st.name = x.station; st.elements = els; st.aiDraft = true; st.aiVideoTyped = true; st.model = batch.model; st.jph = batch.jph;
      const handsB = res.hands ? applyHands(els, raw.map(o => o.e)) : 0;
      if (res.ergo) { st.ergo.risk = ['low', 'medium', 'high'].includes(res.ergo.risk) ? res.ergo.risk : ''; st.ergo.notes = String(res.ergo.notes || ''); }
      if (!handsB) upd('hands');
      if (!handsB) try {
        const det = await window.CPS.sheet.call({ action: 'aidetail' }, { frames, elements: raw.map((o, i) => ({ i, name: els[i].name, start: o.a, end: o.b })) });
        if (det.ok) (det.items || []).forEach(it => { const e = els[parseInt(it && it.i, 10)]; if (!e) return; if (KINDS.some(k => k[0] === it.kind)) e.kind = it.kind;
          e.mach = it.kind === 'auto' && U().num(it.mach) > 0 ? Math.round(U().num(it.mach) * 10) / 10 : ''; const l = handOf(it.lh), r = handOf(it.rh); if (l) e.lh = l; if (r) e.rh = r; });
      } catch (e) { /* มือซ้าย/ขวาไม่สำเร็จ — element ยังใช้ได้ */ }
      const sug = {};   // ไม่ตรวจประเภทซ้ำอัตโนมัติ (AI วิดีโอใช้เกณฑ์ของโรงงานแล้ว) · กด "AI เสนอประเภท" เองได้
      const did = U().uid(); aiDraftPut({ id: did, at: Date.now(), scope: scopeId(), file: x.name, s: st, sug }); x.draftId = did;
      upd('done', els.length + ' element' + (sound.length ? ' · 🔊' + sound.length : '') + (speech.length ? ' · 🗣' + speech.length : ''));
    } catch (e) { upd('err', e.message); }
    finally { if (clip) URL.revokeObjectURL(clip.url); }
  }
  async function runBatch() {
    const todo = batch.items.filter(x => x.st !== 'done');
    if (!todo.length || todo.some(x => !String(x.station || '').trim())) return;
    if (!await U().ask(batch.speech ? 'ส่งภาพนิ่งและเสียงพูดจากคลิปที่เลือกให้ AI วิเคราะห์? (คลิปละไม่เกิน 40 ภาพ · เสียงพูดส่งให้ Gemini ถอดความ) — ผลแต่ละคลิปเป็นร่างรอตรวจ 1 รอบ' : 'ส่งภาพนิ่งจากคลิปที่เลือกให้ AI วิเคราะห์? (คลิปละไม่เกิน 40 ภาพ · เสียงเครื่องมือวิเคราะห์ในเครื่อง ไม่ส่งออก) — ผลแต่ละคลิปเป็นร่างรอตรวจ 1 รอบ', [])) return;
    batch.running = true; renderList();
    const q = todo.slice(); todo.forEach(x => { x.st = 'wait'; x.msg = ''; });
    await Promise.all(Array.from({ length: Math.min(BATCH_PAR, q.length) }, async () => { while (q.length) await runOne(q.shift()); }));
    batch.running = false;
    const n = batch.items.filter(x => x.st === 'done').length, bad = batch.items.filter(x => x.st === 'err').length;
    if (!editing) renderList();
    U().toast((bad ? 'AI วิเคราะห์เสร็จ แต่บางคลิปไม่สำเร็จ — ดูเหตุผลในรายการคลิป' : 'AI วิเคราะห์เสร็จ — เปิดตรวจได้ที่ “ร่างจาก AI รอตรวจ”') + ` (${n}/${n + bad})`, 8000);
  }

  function updateClock() {
    const v = host.querySelector('#ts-video'); if (!v) return;
    host.querySelector('#ts-time').textContent = `${v.currentTime.toFixed(1)} / ${(v.duration || 0).toFixed(1)} วิ`;
    if (boundary != null) host.querySelector('#ts-open').textContent = 'กำลังจับ: ' + Math.max(0, v.currentTime - boundary).toFixed(1) + ' วิ';
  }
  // ย้อน Lap ล่าสุด (กดตัดผิดจังหวะ): คืนแถวและจุดเริ่มเดิม
  let laps = [];
  function undoLap() {
    const l = laps.pop(); if (!l || !editing) { U().toast('ไม่มี Lap ให้ย้อน'); return; }
    const i = editing.elements.findIndex(e => e.id === l.id);
    if (i >= 0) { if (l.filled) editing.elements[i].sec = ''; else editing.elements.splice(i, 1); }
    boundary = l.from;
    const v = host.querySelector('#ts-video'); if (v && v.src) { v.pause(); v.currentTime = l.from; }
    const ub = host.querySelector('#ts-undo'); if (ub) ub.disabled = !laps.length;
    renderTable(); updateClock(); U().toast('ย้อน Lap ล่าสุดแล้ว — วิดีโอกลับไปที่จุดเริ่มของขั้นตอนนั้น');
  }
  function markStart() {
    const v = host.querySelector('#ts-video'); if (!v.src) { U().toast('เลือกวิดีโอก่อน'); return; }
    boundary = v.currentTime;
    host.querySelector('#ts-lap').disabled = false;
    host.querySelector('#ts-mark').textContent = '↻ รีเซ็ตจุดเริ่ม';
    updateClock();
  }
  function lap() {
    const v = host.querySelector('#ts-video');
    if (boundary == null) return;
    const dur = Math.max(0, v.currentTime - boundary);
    if (dur < 0.05) { U().toast('ช่วงเวลาสั้นเกินไป'); return; }
    const sec = Math.round(dur * 10) / 10;
    const empty = editing.elements.find(e => e.sec === '' || e.sec == null);
    const from = boundary;
    if (empty) { empty.sec = sec; laps.push({ id: empty.id, filled: true, from }); }
    else { const id = U().uid(); editing.elements.push({ id, name: '', sec, type: '', note: '' }); laps.push({ id, filled: false, from }); }
    boundary = v.currentTime; // chain next element
    const ub = host.querySelector('#ts-undo'); if (ub) ub.disabled = false;
    renderTable();
    updateClock();
  }

  // ---------- element table (shared look) ----------
  function renderTable() {
    const timed = (editing ? editing.elements : []).some(e => U().num(e.sec) > 0);
    host.querySelectorAll('.ts-after').forEach(s => s.classList.toggle('is-folded', !timed));
    const { esc, TYPES, fmt, num } = U();
    const list = editing.elements;
    const wrap = host.querySelector('#ts-table');
    host.querySelector('#ts-count').textContent = list.length;
    if (!list.length) { wrap.innerHTML = '<div class="empty-row"><p>ยังไม่มี element — ใช้ปุ่มจับเวลา หรือ “＋ แถว”</p></div>'; }
    else {
      wrap.innerHTML = `<table class="el-table ease-table"><thead><tr><th>#</th><th>คนที่</th><th>ขั้นตอน</th><th>วินาที</th><th>ก้าว</th><th>ประเภท <button type="button" class="help-i" data-help="help-types" aria-label="เกณฑ์ประเภทและ 8 waste">ⓘ</button></th><th>แบบงาน</th><th>เครื่อง (วิ)</th><th>ความง่าย (1–5)<small class="ease-h">หมุน · ยก · ก้ม · หนัก</small></th><th></th></tr></thead><tbody></tbody></table>`;
      const tb = wrap.querySelector('tbody');
      list.forEach((e, i) => tb.appendChild(row(list, e, i)));
    }
    const t = U().totals(list);
    host.querySelector('#ts-metrics').innerHTML =
      mini('รอบเวลา (CT)', fmt(t.ct) + ' วิ') + mini('VA', fmt(t.VA) + ' วิ · ' + fmt(t.vaPct) + '%', '#15856b') +
      mini('NNVA', fmt(t.NNVA) + ' วิ', '#6a5acd') + mini('NVA', fmt(t.NVA) + ' วิ', '#c0392b') + mini('ก้าวเดิน', totalSteps(editing.elements) + ' ก้าว') + (noWaste() ? mini('NVA ยังไม่ระบุความสูญเปล่า', noWaste() + ' แถว', '#c0392b') : '');
    host.querySelector('#ts-bar').innerHTML = stack(t); pinSummary(t);
    renderEase(); renderSwct(); renderHands(); aiTypeBar(); aiTypeBtnState(); applyLock();
  }
  // ---- AI เสนอประเภท VA/NNVA/NVA จากชื่อขั้นตอน (ไม่มีภาพ) · ข้อเสนอเก็บเฉพาะในหน้านี้ ไม่บันทึก จนกว่าผู้ใช้กด "ใช้" ----
  const aiSug = new Map(); let aiSugFor = null, aiTypeBusy = false;
  const sugOf = e => (editing && aiSugFor === editing.id && e.id ? aiSug.get(e.id) : null);
  // ข้อเสนอต่างจากที่เลือก: ประเภทต่าง หรือเป็น NVA เหมือนกันแต่ AI ระบุ waste ที่ยังไม่ได้เลือก
  const sugDiff = (e, g) => !!g && (g.type !== e.type || (g.type === 'NVA' && !!g.waste && g.waste !== e.waste));
  const takeSug = (e, g) => { e.type = g.type; if (g.type === 'NVA' && g.waste) e.waste = g.waste; else if (g.type !== 'NVA') delete e.waste; };
  function aiTypeBar() {
    const bar = host.querySelector('#ts-aitype-bar'); if (!bar) return;
    const list = editing ? editing.elements : [], diff = list.filter(e => sugDiff(e, sugOf(e)));
    const blank = diff.filter(e => !e.type);
    if (!diff.length) { bar.hidden = true; bar.innerHTML = ''; return; }
    bar.hidden = false;
    bar.innerHTML = `<span><b>AI</b> <span>เสนอประเภทต่างจากที่เลือก — ตรวจแล้วกด “ใช้” ทีละแถว</span> (${diff.length})</span>${blank.length ? `<button type="button" class="ghost ai-take-blank"><span>ใช้กับแถวที่ยังไม่ระบุ</span> (${blank.length})</button>` : ''}<button type="button" class="linklike ai-sug-hide">ซ่อนข้อเสนอ</button>`;
    const tb = bar.querySelector('.ai-take-blank'); if (tb) tb.onclick = () => { blank.forEach(e => { takeSug(e, aiSug.get(e.id)); aiSug.delete(e.id); }); renderTable(); saveDraft(); };
    bar.querySelector('.ai-sug-hide').onclick = () => { aiSug.clear(); renderTable(); };
  }
  async function classifyList(list, station) {
    const els = list.map((e, i) => ({ i, name: String(e.name || '').trim(), sec: U().num(e.sec), steps: U().num(e.steps), kind: kindOf(e) })).filter(x => x.name);
    if (!els.length) return { map: {}, got: 0, want: 0, full: true };
    const res = await window.CPS.sheet.call({ action: 'aiclassify' }, { station: station || '', elements: els });
    if (!res.ok) throw new Error(res.error || 'AI ตอบกลับผิดปกติ');
    const map = {}; (res.items || []).forEach(x => { const e = list[x.i]; if (e && e.id && els.some(y => y.i === x.i) && ['VA', 'NNVA', 'NVA'].includes(x.type)) map[e.id] = { type: x.type, waste: okWaste(x.type, x.waste), why: x.why }; });
    const got = Object.keys(map).length;
    // ตอบว่างหรือไม่ครบ ≠ "เห็นตรงกัน" — ไม่ถือว่าตรวจแล้ว จึงกดตรวจใหม่ได้
    return { map, got, want: els.length, full: got >= els.length };
  }
  const partialMsg = r => 'AI ตอบได้ไม่ครบ — กด “AI เสนอประเภท” เพื่อตรวจใหม่' + ` (${r.got}/${r.want})`;
  function setSuggestions(map) {
    if (aiSugFor !== editing.id) { aiSug.clear(); aiSugFor = editing.id; }
    let n = 0; editing.elements.forEach(e => { const g = map[e.id]; if (g) { aiSug.set(e.id, g); if (sugDiff(e, g)) n++; } });
    return n;
  }
const hashStr = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };   // ลายนิ้วมือของข้อมูลที่ส่งให้ AI (ไม่ส่งซ้ำถ้าไม่เปลี่ยน)
  const elsSig = (st, list) => hashStr(JSON.stringify([String(st || ''), (list || []).map(e => [String(e.name || '').trim(), U().num(e.sec), U().num(e.steps), kindOf(e)])]));
  const curSig = () => editing ? elsSig(editing.station || editing.name, editing.elements) : '';
  function aiTypeBtnState() {
    const b = host && host.querySelector('#ts-aitype'); if (!b || aiTypeBusy || !editing) return;
    const done = !!editing.aiTypeSig && editing.aiTypeSig === curSig();
    b.disabled = done; b.textContent = done ? '✓ AI ตรวจประเภทแล้ว' : '🤖 AI เสนอประเภท';
    b.title = done ? 'AI ตรวจขั้นตอนชุดนี้แล้ว — แก้ชื่อ เวลา ก้าว หรือแบบงานก่อน ถ้าต้องการตรวจใหม่ (ประหยัดเครดิต)' : 'ส่งชื่อขั้นตอน เวลา และก้าวเดิน (ไม่มีภาพ) ให้ AI เสนอประเภท แล้วเลือกรับทีละแถว';
  }
  // มือซ้าย/ขวา แบบงาน และเวลาเครื่อง ที่มากับคำขอเดียวกับการแบ่ง element (els[i] ↔ src[i])
  function applyHands(els, src) {
    let n = 0;
    els.forEach((e, i) => { const it = src[i]; if (!it || !it.kind) return;
      if (KINDS.some(k => k[0] === it.kind)) e.kind = it.kind;
      e.mach = it.kind === 'auto' && U().num(it.mach) > 0 ? Math.round(U().num(it.mach) * 10) / 10 : '';
      const l = handOf(it.lh), r = handOf(it.rh); if (l) e.lh = l; if (r) e.rh = r; n++; });
    return n;
  }
  const autoChecked = new Set();
  async function autoCheck() {
    const ed = editing;
    if (!ed || !ed.aiDraft || autoChecked.has(ed.id) || !window.CPS.sheet.configured() || (submittedFor(ed) && unlockedId !== ed.id)) return;
    if (ed.aiTypeSig && ed.aiTypeSig === curSig()) return;   // ตรวจขั้นตอนชุดนี้ไปแล้ว
    if (ed.aiVideoTyped) return;   // ประเภทมาจาก AI วิดีโอที่ใช้เกณฑ์ของโรงงานแล้ว — ไม่ตรวจซ้ำอัตโนมัติ (ประหยัดเครดิต)
    if (aiSugFor === ed.id && aiSug.size) return;
    autoChecked.add(ed.id);
    const btn = host.querySelector('#ts-aitype'), label = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'AI กำลังตรวจประเภทซ้ำ…'; }
    try {
      const r = await classifyList(ed.elements, ed.station || ed.name);
      if (editing !== ed) return;
      if (r.full) ed.aiTypeSig = curSig(); const n = setSuggestions(r.map); renderTable(); saveDraft();
      if (!r.full) U().toast(partialMsg(r), 7000); else if (n) U().toast('AI ตรวจประเภทซ้ำแล้ว — มีแถวที่เห็นต่าง ดูกล่องสีฟ้า' + ` (${n})`, 7000);
    } catch (e) { /* ตรวจไม่สำเร็จ — กดปุ่ม "AI เสนอประเภท" เองได้ */ }
    finally { const b2 = host.querySelector('#ts-aitype'); if (b2 && editing === ed) { b2.disabled = false; b2.textContent = label || b2.textContent; aiTypeBtnState(); } }
  }
  async function aiTypes() {
    if (aiTypeBusy || !editing) return;
    if (editing.aiTypeSig && editing.aiTypeSig === curSig()) { U().toast('AI ตรวจขั้นตอนชุดนี้ไปแล้ว — แก้ขั้นตอนก่อนถ้าต้องการตรวจใหม่'); return; }
    if (!window.CPS.sheet.configured()) { U().toast('เครื่องนี้ยังไม่เชื่อมข้อมูลกลาง — ขอลิงก์สำหรับทีมจากผู้ดูแลระบบ'); return; }
    const list = editing.elements; list.forEach(e => { if (!e.id) e.id = U().uid(); });
    const els = list.map((e, i) => ({ i, name: String(e.name || '').trim(), sec: U().num(e.sec), steps: U().num(e.steps), kind: kindOf(e) })).filter(x => x.name);
    if (!els.length) { U().toast('ใส่ชื่อขั้นตอนก่อน แล้วค่อยให้ AI เสนอประเภท'); return; }
    aiTypeBusy = true; const btn = host.querySelector('#ts-aitype'); const label = btn.textContent; btn.disabled = true; btn.textContent = 'AI กำลังดูขั้นตอน…' + ` (${els.length})`;
    try {
      const r = await classifyList(list, editing.station || editing.name || '');
      const n = setSuggestions(r.map);
      if (r.full) editing.aiTypeSig = curSig(); saveDraft();
      renderTable();
      U().toast(!r.full ? partialMsg(r) : n ? 'AI เสนอประเภทต่างจากที่เลือก — ตรวจแล้วกด “ใช้” ทีละแถว' + ` (${n})` : 'AI เห็นตรงกับประเภทที่เลือกไว้ทุกแถว');
    } catch (e) { U().toast('AI เสนอประเภทไม่สำเร็จ: ' + e.message); }
    aiTypeBusy = false; btn.disabled = false; btn.textContent = label; aiTypeBtnState();
  }
  // ---- ตารางงานมาตรฐาน (Standardized Work Combination Table) ----
  const KINDS = [['manual', 'งานมือ'], ['walk', 'เดิน'], ['wait', 'รอ'], ['auto', 'เครื่องจักร']];
  // ความสูญเปล่า 8 ประการ (ระบุเฉพาะขั้นตอน NVA)
  const WASTES = [['waiting', 'รอคอย'], ['motion', 'เคลื่อนไหวเกินจำเป็น'], ['transport', 'ขนย้าย'], ['extra', 'กระบวนการเกินจำเป็น'], ['defect', 'ของเสีย / งานแก้'], ['inventory', 'ของค้าง / สต็อกเกิน'], ['overprod', 'ผลิตเกิน'], ['talent', 'ไม่ใช้ศักยภาพคน']];
  const wasteFromKind = e => ({ wait: 'waiting', walk: 'motion' })[kindOf(e)] || '';   // ค่าเริ่มต้นจากแบบงาน (แก้ได้)
  const wasteName = k => (WASTES.find(w => w[0] === k) || [, ''])[1];
  const okWaste = (type, w) => type === 'NVA' && WASTES.some(x => x[0] === w) ? w : '';
  function kindOf(e) {
    if (e.kind && KINDS.some(k => k[0] === e.kind)) return e.kind;
    const n = String(e.name || '');
    if (/รอ/.test(n)) return 'wait';
    if (/เดิน/.test(n) || (U().num(e.steps) > 0 && e.type !== 'VA')) return 'walk';
    return 'manual';
  }
  function stationTakt() {
    const k = String(editing.station || editing.name || '').trim().toLowerCase(); if (!k) return 0;
    const st = D().listStations().find(r => String(r.station || '').trim().toLowerCase() === k);
    return st && U().num(st.jph) ? Math.round(3600 / U().num(st.jph) * 10) / 10 : 0;
  }
  const OP_COLORS = ['#f9c9d6', '#fbe9a6', '#c9ecc9', '#d9c7f0', '#c7e3f6', '#f6d5b5', '#e0e0e0', '#c8efe6', '#f2c7c7'];
  // lanes (optional): [{ station, elements }] — SWCT of a whole line, every station on the same time axis
  // opt (ไม่บังคับ): { lab: ป้ายหัวตาราง (ภาษาอื่น / สองบรรทัดด้วย \n), span: บังคับช่วงแกนเวลา (ให้หลายหน้าใช้สเกลเดียวกัน) }
  const SW_LAB = { station: 'Station', no: 'ลำดับที่', name: 'ชื่องานที่ทำ', time: 'เวลา', hand: 'มือ', send: 'เครื่อง', walk: 'เดิน', total: 'รวม', person: 'คนที่' };
  function swctSvg(list, takt, station, lanes, opt) {
    const { esc, num, fmt } = U();
    const LB = Object.assign({}, SW_LAB, (opt && opt.lab) || {});
    const ht = (x, y, s, cls) => { const p = String(s).split('\n'); return p.length < 2 ? `<text x="${x}" y="${y}" class="${cls}">${esc(s)}</text>`
      : `<text x="${x}" y="${y - 6}" class="${cls} sw-2l">${esc(p[0])}</text><text x="${x}" y="${y + 5}" class="${cls} sw-2l">${esc(p[1])}</text>`; };
    // แยกตามผู้ปฏิบัติงาน (คนที่) — แต่ละคนเริ่มเวลา 0
    function opGroups(els, label, laneIdx) {
      const ops = new Map();
      (els || []).forEach((e, i) => { const o = Math.max(1, parseInt(e.op, 10) || 1); if (!ops.has(o)) ops.set(o, []); ops.get(o).push({ e, idx: i }); });
      const out = [...ops.entries()].sort((x, y) => x[0] - y[0]).map(([o, arr]) => {
        let t = 0; const rows = arr.map(({ e }, k) => { const sec = num(e.sec), kd = kindOf(e), mach = kd === 'auto' ? num(e.mach) : 0; const r = { no: k + 1, name: e.name || '', kd, start: t, sec, mach }; t += sec; return r; });
        return { op: o, label, color: laneIdx == null ? (o - 1) : laneIdx, rows, ct: t, machEnd: Math.max(0, ...rows.map(r => r.kd === 'auto' ? r.start + r.sec + r.mach : 0)) };
      });
      out.forEach(g => { g.multi = out.length > 1; });
      return out;
    }
    const single = String((station !== undefined ? station : editing && editing.station) || '—');
    const groups = lanes ? lanes.flatMap((ln, li) => opGroups(ln.elements, String(ln.station || '—'), li + ((opt && opt.laneOffset) || 0))) : opGroups(list, single, null);
    const cycle = Math.max(0, ...groups.map(g => g.ct)), machEnd = Math.max(0, ...groups.map(g => g.machEnd));
    const span = (opt && opt.span) || Math.ceil(Math.max(cycle, takt || 0, machEnd, 5) * 1.08 / 5) * 5;
    const cOp = 70, cNo = 40, cName = 210, cNum = 36, L = cOp + cNo + cName + cNum * 3, W = 1100, RH = 24, top = 44;
    const nRows = groups.reduce((a, g) => a + g.rows.length, 0);
    const H = top + nRows * RH + RH + 6, X = v => L + 6 + (v / span) * (W - L - 16);
    let g = '';
    const gs = span <= 120 ? 5 : span <= 300 ? 10 : 30;
    for (let v = 0; v <= span; v += gs) { const major = v % (gs * 2) === 0; g += `<line x1="${X(v)}" y1="${top}" x2="${X(v)}" y2="${H - RH}" class="${major ? 'sw-g2' : 'sw-g1'}"/>${v ? `<text x="${X(v)}" y="${top - 6}" class="sw-ax">${v}"</text>` : ''}`; }
    const hx = [cOp / 2, cOp + cNo / 2, cOp + cNo + cName / 2, cOp + cNo + cName + cNum / 2, cOp + cNo + cName + cNum * 1.5, cOp + cNo + cName + cNum * 2.5];
    let head = `<rect x="0" y="0" width="${W}" height="${top}" class="sw-headbg"/>` +
      ht(hx[0], top - 14, LB.station, 'sw-h') + ht(hx[1], top - 14, LB.no, 'sw-h') + ht(hx[2], top - 14, LB.name, 'sw-h sw-big') +
      `<text x="${hx[4]}" y="${top - 30}" class="sw-h">${esc(LB.time)}</text>` + ht(hx[3], top - 10, LB.hand, 'sw-h') + ht(hx[4], top - 10, LB.send, 'sw-h') + ht(hx[5], top - 10, LB.walk, 'sw-h');
    let body = '', y0 = top, tot = { man: 0, auto: 0, walk: 0, wait: 0 };
    groups.forEach((gr, gi) => {
      const hgt = gr.rows.length * RH, stTxt = gr.label.length > 10 ? gr.label.slice(0, 10) + '…' : gr.label;
      const over = takt && gr.ct > takt;
      body += `<rect x="0" y="${y0}" width="${cOp}" height="${hgt}" fill="${OP_COLORS[gr.color % OP_COLORS.length]}"/><text x="${cOp / 2}" y="${y0 + hgt / 2 + 4}" class="sw-op">${esc(stTxt)}</text>${gr.multi ? `<text x="${cOp / 2}" y="${y0 + hgt / 2 + 18}" class="sw-op">${esc(LB.person)} ${gr.op}</text>` : ''}`;
      gr.rows.forEach((r, i) => {
        const y = y0 + i * RH + RH / 2, x1 = X(r.start), x2 = X(r.start + r.sec);
        const lbl = r.name.length > 26 ? r.name.slice(0, 26) + '…' : r.name;
        const man = r.kd === 'manual' || r.kd === 'auto' ? r.sec : 0, walk = r.kd === 'walk' ? r.sec : 0;
        tot.man += man; tot.walk += walk; tot.auto += r.mach; if (r.kd === 'wait') tot.wait += r.sec;
        body += `<line x1="${cOp}" y1="${y + RH / 2}" x2="${W}" y2="${y + RH / 2}" class="sw-row"/>` +
          `<text x="${hx[1]}" y="${y + 4}" class="sw-c">${r.no}</text><text x="${cOp + cNo + 6}" y="${y + 4}" class="sw-name" translate="no">${esc(lbl)}</text>` +
          `<text x="${hx[3]}" y="${y + 4}" class="sw-c">${man ? fmt(man) : ''}</text><text x="${hx[4]}" y="${y + 4}" class="sw-c">${r.mach ? fmt(r.mach) : ''}</text><text x="${hx[5]}" y="${y + 4}" class="sw-c">${walk ? fmt(walk) : ''}</text>`;
        if (r.sec > 0) {
          if (r.kd === 'walk') { let d = `M${x1},${y}`; const n = Math.max(2, Math.round((x2 - x1) / 6)); for (let k = 1; k <= n; k++) { const xa = x1 + (x2 - x1) * (k - 0.5) / n, xb = x1 + (x2 - x1) * k / n; d += ` Q${xa},${y + (k % 2 ? -5 : 5)} ${xb},${y}`; } body += `<path d="${d}" class="sw-walk"/>`; }
          else if (r.kd === 'wait') body += `<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" class="sw-wait"/>`;
          else body += `<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" class="sw-man"/>`;
        }
        if (r.mach > 0) body += `<line x1="${x2}" y1="${y}" x2="${X(r.start + r.sec + r.mach)}" y2="${y}" class="sw-auto"/>`;
        if (i < gr.rows.length - 1 && r.sec > 0) body += `<line x1="${x2}" y1="${y}" x2="${x2}" y2="${y + RH}" class="sw-link"/>`;
      });
      // C.T ของผู้ปฏิบัติงานคนนี้
      body += `<line x1="${X(gr.ct)}" y1="${y0 + 2}" x2="${X(gr.ct)}" y2="${y0 + hgt - 2}" class="sw-ct"/><text x="${X(gr.ct) + 4}" y="${y0 + 12}" class="sw-ct-t${over ? ' sw-ct-over' : ''}">C.T = ${fmt(gr.ct)}"</text>`;
      body += `<line x1="0" y1="${y0 + hgt}" x2="${W}" y2="${y0 + hgt}" class="sw-sep"/>`;
      y0 += hgt;
    });
    const yT = y0 + RH / 2 + 5;
    body += `<rect x="0" y="${y0}" width="${L}" height="${RH}" class="sw-headbg"/><text x="${cOp + cNo + cName / 2}" y="${yT}" class="sw-h sw-big">${esc(LB.total)}</text><text x="${hx[3]}" y="${yT}" class="sw-c sw-b">${fmt(tot.man)}</text><text x="${hx[4]}" y="${yT}" class="sw-c sw-b">${tot.auto ? fmt(tot.auto) : ''}</text><text x="${hx[5]}" y="${yT}" class="sw-c sw-b">${tot.walk ? fmt(tot.walk) : ''}</text>`;
    const tk = takt ? `<line x1="${X(takt)}" y1="${top - 2}" x2="${X(takt)}" y2="${y0}" class="sw-takt"/><text x="${X(takt)}" y="${top - 30}" class="sw-takt-t">T.T = ${fmt(takt)}"</text>` : '';
    const cols = [cOp, cOp + cNo, cOp + cNo + cName, cOp + cNo + cName + cNum, cOp + cNo + cName + cNum * 2, L].map(x => `<line x1="${x}" y1="0" x2="${x}" y2="${H - 6}" class="sw-col"/>`).join('');
    const svg = `<svg viewBox="0 0 ${W} ${H}" class="swct-svg" xmlns="http://www.w3.org/2000/svg"><style>
      .sw-headbg{fill:#f1f5f9}.sw-g1{stroke:#eef2f6}.sw-g2{stroke:#d9e1e8}.sw-row{stroke:#edf1f4}.sw-sep{stroke:#9fb1c0}.sw-col{stroke:#c9d4de}
      .sw-ax{font:10px sans-serif;fill:#52708a;text-anchor:middle}.sw-h{font:bold 11px sans-serif;fill:#17324b;text-anchor:middle}.sw-big{font-size:13px}.sw-2l{font-size:10px}
      .sw-c{font:11px sans-serif;fill:#17324b;text-anchor:middle}.sw-b{font-weight:bold}.sw-name{font:12px sans-serif;fill:#17324b}.sw-op{font:bold 11px sans-serif;fill:#17324b;text-anchor:middle}
      .sw-man{stroke:#111;stroke-width:3}.sw-walk{stroke:#111;stroke-width:1.6;fill:none}.sw-auto{stroke:#111;stroke-width:2;stroke-dasharray:2 3}
      .sw-wait{stroke:#d6338a;stroke-width:3;stroke-dasharray:1 5;stroke-linecap:round}.sw-link{stroke:#555;stroke-width:1}
      .sw-ct{stroke:#1f4fd6;stroke-width:2.5}.sw-ct-t{font:bold 11px sans-serif;fill:#111}.sw-ct-over{fill:#d62020}.sw-takt{stroke:#d62020;stroke-width:3}.sw-takt-t{font:bold 12px sans-serif;fill:#d62020;text-anchor:middle}
    </style>${head}${g}${cols}${body}${tk}</svg>`;
    return { svg, cycle, takt, machEnd, ops: groups.length, man: tot.man, walk: tot.walk, wait: tot.wait, auto: tot.auto, groups, W, H };
  }
  function swctTakt() { return U().num(editing.takt) || stationTakt(); }
  function renderSwct() {
    const box = host && host.querySelector('#ts-swct'); if (!box) return;
    const list = editing.elements || [];
    if (!list.length) { box.innerHTML = '<div class="empty-row"><p>เพิ่ม element ก่อน แผนภูมิจะสร้างให้อัตโนมัติ</p></div>'; return; }
    const { fmt } = U(); const r = swctSvg(list, swctTakt()); lastSwct = r; sectionSums();
    const over = r.takt && r.cycle > r.takt;
    box.innerHTML = `<div class="swct-sum"><span>ผู้ปฏิบัติงาน <b>${r.ops}</b> คน</span><span>งานมือ <b>${fmt(r.man)}</b> วิ</span><span>เดิน <b>${fmt(r.walk)}</b> วิ</span><span>รอ <b>${fmt(r.wait)}</b> วิ</span><span>C.T สูงสุด <b>${fmt(r.cycle)}</b> วิ</span><span>TAKT <b>${r.takt ? fmt(r.takt) : '—'}</b>${r.takt ? ' วิ' : ''}</span>${over ? `<span class="swct-over">เกิน TAKT ${fmt(r.cycle - r.takt)} วิ</span>` : ''}${r.machEnd > r.cycle ? `<span class="swct-over">เครื่องจักรทำงานเลยรอบ ${fmt(r.machEnd - r.cycle)} วิ</span>` : ''}</div><div class="swct-scroll">${r.svg}</div>`;
  }
  function printSwct() {
    const { esc } = U(); const r = swctSvg(editing.elements || [], swctTakt());
    const w = window.open('', '_blank'); if (!w) { U().toast('เบราว์เซอร์บล็อก popup'); return; }
    w.document.write(`<!doctype html><meta charset="utf-8"><title>SWCT · ${esc(editing.station || editing.name || '')}</title><style>body{font-family:system-ui,sans-serif;padding:14px;color:#17324b}.hd{width:100%;border-collapse:collapse;font-size:12px;margin-bottom:6px}.hd td{border:1px solid #9fb1c0;padding:4px 8px;vertical-align:top}.hd .tt{text-align:center;font-size:20px;font-weight:bold;width:34%}.hd .tt small{font-size:11px;font-weight:normal}.lg{font-size:12px;margin:4px 0 6px;text-align:right}svg{width:100%;height:auto}@media print{@page{size:A4 landscape;margin:10mm}}</style><body onload="print()"><table class="hd"><tr><td><b>สถานี / ชิ้นงาน</b><br>${esc(editing.station || '—')}</td><td><b>ชื่องาน</b><br>${esc(editing.name || '—')}</td><td class="tt" rowspan="2">ตารางงานมาตรฐานผสม<br><small>Standardized Work Combination Table</small></td><td><b>วันที่</b><br>${esc(editing.date || '')}</td><td><b>Cycle Time</b><br>${U().fmt(r.cycle)} วิ</td></tr><tr><td><b>ผู้วิเคราะห์</b><br>${esc(editing.analyst || '—')}</td><td><b>ผู้ปฏิบัติงาน</b><br>${esc(editing.operator || '—')} (${r.ops} คน)</td><td><b>พื้นที่</b><br>${esc([D().scope.workshop, D().scope.group, D().scope.team].filter(Boolean).join(' / '))}</td><td><b>Takt Time</b><br>${r.takt ? U().fmt(r.takt) + ' วิ' : '—'}</td></tr></table><div class="lg">━ ทำงาน &nbsp; ┅ ส่ง (เครื่องจักร) &nbsp; ∿ เดิน &nbsp; <span style="color:#d6338a">•••</span> รอ &nbsp; <span style="color:#1f4fd6">┃</span> C.T &nbsp; <span style="color:#d62020">┃</span> T.T</div>${r.svg}</body>`);
    w.document.close();
  }

  // ---- แผนภูมิสองมือ (Two-Handed Process Chart) ----
  const SYMS = [['O', '○', 'ทำงาน', 'Operations'], ['T', '⇨', 'เคลื่อนย้าย', 'Transports'], ['D', 'D', 'รอ', 'Delays'], ['H', '▽', 'ถือค้าง', 'Holds'], ['I', '□', 'ตรวจสอบ', 'Inspections']];
  const SYMK = SYMS.map(x => x[0]);
  function handOf(h) { if (!h || typeof h !== 'object') return undefined; const sy = String(h.s || '').toUpperCase(); return { d: String(h.d || ''), s: SYMK.includes(sy) ? sy : '' }; }
  function handCounts(list) {
    const c = { L: {}, R: {} }; SYMK.forEach(k => { c.L[k] = 0; c.R[k] = 0; });
    (list || []).forEach(e => { const l = e.lh && e.lh.s, r = e.rh && e.rh.s; if (SYMK.includes(l)) c.L[l]++; if (SYMK.includes(r)) c.R[r]++; });
    return c;
  }
  function renderHands() {
    const box = host && host.querySelector('#th-table'); if (!box) return; setTimeout(sectionSums, 0);
    const { esc } = U(); const list = editing.elements || [];
    // ตัวเลือก Proposed = รอบอื่นของสถานีเดียวกัน
    const sel = host.querySelector('#th-cmp'); const G = D().group;
    const others = G.roundsOf(G.key(editing)).filter(x => x.id !== editing.id);
    sel.innerHTML = '<option value="">— ไม่เทียบ —</option>' + others.map((x, i) => `<option value="${esc(x.id)}">${esc(U().dateTxt(x.date))} · ${esc(x.operator || 'รอบ ' + (i + 1))}</option>`).join('');
    sel.value = others.some(x => x.id === editing.thCmp) ? editing.thCmp : '';
    if (!list.length) { box.innerHTML = '<div class="empty-row"><p>เพิ่ม element ก่อน</p></div>'; renderHandsChart(); return; }
    const opt = v => '<option value="">–</option>' + SYMS.map(x => `<option value="${x[0]}"${v === x[0] ? ' selected' : ''}>${x[1]} ${x[2]}</option>`).join('');
    box.innerHTML = `<table class="el-table th-table"><thead><tr><th>#</th><th>มือซ้ายทำอะไร</th><th>ซ้าย</th><th>ขวา</th><th>มือขวาทำอะไร</th></tr></thead><tbody>${list.map((e, i) => {
      const l = e.lh || {}, r = e.rh || {};
      return `<tr data-i="${i}"><td class="idx">${i + 1}</td><td><input class="th-ld" value="${esc(l.d || '')}" placeholder="${esc(e.name || '')}" data-noi18n="placeholder"></td><td><select class="th-ls">${opt(l.s)}</select></td><td><select class="th-rs">${opt(r.s)}</select></td><td><input class="th-rd" value="${esc(r.d || '')}"></td></tr>`;
    }).join('')}</tbody></table>`;
    box.querySelectorAll('tr[data-i]').forEach(tr => {
      const e = list[+tr.dataset.i];
      const hl = () => (e.lh = e.lh || { d: '', s: '' }), hr = () => (e.rh = e.rh || { d: '', s: '' });
      tr.querySelector('.th-ld').oninput = ev => { hl().d = ev.target.value; renderHandsChart(); };
      tr.querySelector('.th-rd').oninput = ev => { hr().d = ev.target.value; renderHandsChart(); };
      tr.querySelector('.th-ls').onchange = ev => { hl().s = ev.target.value; renderHandsChart(); };
      tr.querySelector('.th-rs').onchange = ev => { hr().s = ev.target.value; renderHandsChart(); };
    });
    renderHandsChart();
  }
  function handsSvg(list) {
    const { esc } = U();
    const cD = 300, cS = 26, W = cD * 2 + cS * 10, RH = 22, top = 30, H = top + list.length * RH + 6;
    const xL = k => cD + cS * SYMK.indexOf(k) + cS / 2, xR = k => cD + cS * 5 + cS * SYMK.indexOf(k) + cS / 2;
    let g = `<rect x="0" y="0" width="${W}" height="${top}" class="th-hb"/><text x="${cD / 2}" y="${top - 10}" class="th-h">LEFT-HAND (มือซ้าย)</text><text x="${cD + cS * 10 + cD / 2}" y="${top - 10}" class="th-h">RIGHT-HAND (มือขวา)</text>`;
    const icon = (k, cx, cy) => k === 'O' ? `<circle cx="${cx}" cy="${cy}" r="6" class="th-ic"/>` : k === 'T' ? `<path d="M${cx - 7},${cy - 3} h7 v-4 l7,7 l-7,7 v-4 h-7 z" class="th-ic"/>` : k === 'D' ? `<text x="${cx}" y="${cy + 5}" class="th-sy">D</text>` : k === 'H' ? `<path d="M${cx - 7},${cy - 5} h14 l-7,12 z" class="th-ic"/>` : `<rect x="${cx - 6}" y="${cy - 6}" width="12" height="12" class="th-ic"/>`;
    SYMS.forEach((x, k) => { g += icon(x[0], cD + cS * k + cS / 2, top - 14) + icon(x[0], cD + cS * 5 + cS * k + cS / 2, top - 14); });
    for (let k = 0; k <= 10; k++) g += `<line x1="${cD + cS * k}" y1="0" x2="${cD + cS * k}" y2="${H - 6}" class="${k === 5 ? 'th-mid' : 'th-col'}"/>`;
    const pl = [], pr = [];
    list.forEach((e, i) => {
      const y = top + i * RH + RH / 2, l = e.lh || {}, r = e.rh || {};
      const ld = (l.d || e.name || ''), rd = (r.d || '');
      g += `<line x1="0" y1="${y + RH / 2}" x2="${W}" y2="${y + RH / 2}" class="th-row"/><text x="6" y="${y + 4}" class="th-t" translate="no">${esc(ld.length > 34 ? ld.slice(0, 34) + '…' : ld)}</text><text x="${cD + cS * 10 + 6}" y="${y + 4}" class="th-t" translate="no">${esc(rd.length > 34 ? rd.slice(0, 34) + '…' : rd)}</text>`;
      if (SYMK.includes(l.s)) pl.push([xL(l.s), y]);
      if (SYMK.includes(r.s)) pr.push([xR(r.s), y]);
    });
    const poly = pts => pts.length > 1 ? `<polyline points="${pts.map(p => p.join(',')).join(' ')}" class="th-line"/>` : '';
    const dots = pts => pts.map(p => `<circle cx="${p[0]}" cy="${p[1]}" r="3.5" class="th-dot"/>`).join('');
    return `<svg viewBox="0 0 ${W} ${H}" class="swct-svg" xmlns="http://www.w3.org/2000/svg"><style>.th-hb{fill:#f1f5f9}.th-h{font:bold 12px sans-serif;fill:#17324b;text-anchor:middle}.th-sy{font:bold 14px sans-serif;fill:#17324b;text-anchor:middle}.th-ic{fill:none;stroke:#17324b;stroke-width:1.6}.th-col{stroke:#d5dde5}.th-mid{stroke:#17324b;stroke-width:1.5}.th-row{stroke:#eef2f6}.th-t{font:11px sans-serif;fill:#17324b}.th-line{fill:none;stroke:#111;stroke-width:1.4}.th-dot{fill:#111}</style>${g}${poly(pl)}${poly(pr)}${dots(pl)}${dots(pr)}</svg>`;
  }
  function handsSummary(list, cmpId = editing && editing.thCmp) {
    const cmp = cmpId ? D().listStudies().find(x => x.id === cmpId) : null;
    const a = handCounts(list), b = cmp ? handCounts(cmp.elements) : null;
    const tot = c => SYMK.reduce((s, k) => s + c[k], 0);
    const cell = v => `<td>${v == null ? '–' : v}</td>`;
    return `<table class="el-table th-summary"><thead><tr><th rowspan="2">สรุป (Method)</th><th colspan="2">Present (รอบนี้)</th><th colspan="2">Proposed${cmp ? ' (' + U().esc(U().dateTxt(cmp.date)) + ')' : ''}</th></tr><tr><th>L.H</th><th>R.H</th><th>L.H</th><th>R.H</th></tr></thead><tbody>${SYMS.map(x => `<tr><td>${x[1]} ${x[3]} (${x[2]})</td>${cell(a.L[x[0]])}${cell(a.R[x[0]])}${cell(b ? b.L[x[0]] : null)}${cell(b ? b.R[x[0]] : null)}</tr>`).join('')}<tr class="th-total"><td>Total</td>${cell(tot(a.L))}${cell(tot(a.R))}${cell(b ? tot(b.L) : null)}${cell(b ? tot(b.R) : null)}</tr></tbody></table>`;
  }
  function renderHandsChart() {
    const c = host && host.querySelector('#th-chart'); if (!c) return;
    const list = editing.elements || [];
    c.innerHTML = list.length ? `<div class="swct-scroll">${handsSvg(list)}</div>` : '';
    host.querySelector('#th-sum').innerHTML = list.length ? handsSummary(list) : '';
  }
  function printHands() {
    const { esc } = U(); const list = editing.elements || [];
    const w = window.open('', '_blank'); if (!w) { U().toast('เบราว์เซอร์บล็อก popup'); return; }
    w.document.write(`<!doctype html><meta charset="utf-8"><title>Two-Handed Process Chart · ${esc(editing.station || editing.name || '')}</title><style>body{font-family:system-ui,sans-serif;padding:14px;color:#17324b}h1{font-size:18px;margin:0 0 6px}.hd{width:100%;border-collapse:collapse;font-size:12px;margin-bottom:8px}.hd td{border:1px solid #9fb1c0;padding:4px 8px}svg{width:100%;height:auto}table.s{border-collapse:collapse;font-size:12px;margin-top:10px}table.s th,table.s td{border:1px solid #9fb1c0;padding:3px 10px;text-align:center}table.s td:first-child{text-align:left}@media print{@page{size:A4 portrait;margin:10mm}}</style><body onload="print()"><h1>TWO-HANDED PROCESS CHART · แผนภูมิกระบวนการสองมือ</h1><table class="hd"><tr><td><b>สถานี</b> ${esc(editing.station || '—')}</td><td><b>งาน</b> ${esc(editing.name || '—')}</td><td><b>ผู้ปฏิบัติงาน</b> ${esc(editing.operator || '—')}</td><td><b>ผู้วิเคราะห์</b> ${esc(editing.analyst || '—')}</td><td><b>วันที่</b> ${esc(editing.date || '')}</td></tr></table>${handsSvg(list)}${handsSummary(list).replace('class="el-table th-summary"', 'class="s"')}</body>`);
    w.document.close();
  }

  function renderEase() {
    const { esc } = U(); const box = host.querySelector('#ts-ease'); if (!box) return;
    const s = easeSummary(editing.elements); sectionSums();
    if (!s.avg) { box.innerHTML = '<div class="empty-row"><p>ยังไม่ได้ให้คะแนน — เลือกคะแนน 1–5 ในตาราง Element</p></div>'; return; }
    box.innerHTML = `<div class="ease-wrap">
      <div class="ease-total"><small>คะแนนเฉลี่ยรวม</small><strong style="color:${easeColor(s.avg)}">${s.avg.toFixed(2)}</strong><span>/ 5</span></div>
      <div class="ease-dims">${DIMS.map(d => { const v = s.dims[d.k]; return `<div class="ease-dim"><span>${d.label}</span><div class="cmp-track"><div class="cmp-bar" style="width:${v / 5 * 100}%;background:${v ? easeColor(v) : 'transparent'}"></div></div><b>${v ? v.toFixed(2) : '–'}</b></div>`; }).join('')}</div>
    </div>
    ${s.weak.length ? `<div class="ease-weak"><b>จุดต้องปรับปรุง (คะแนน ≤ 3)</b><ul>${s.weak.map(w => `<li>ขั้น ${w.i} ${U().ud(w.name || '')} — ${w.dim} = ${w.n}</li>`).join('')}</ul></div>` : '<p class="hint">ไม่มีขั้นตอนที่คะแนน ≤ 3</p>'}`;
  }
  function mini(l, v, c) { return `<div><small>${U().esc(l)}</small><strong${c ? ` style="color:${c}"` : ''}>${v}</strong></div>`; }
  function stack(t) {
    if (!t.ct) return '<i style="flex:1;background:#e2e8f0"></i>';
    return U().TYPES.map(ty => t[ty.k] ? `<i title="${ty.k}" style="flex:${t[ty.k]};background:${ty.color}"></i>` : '').join('');
  }
  function row(list, e, i) {
    const { TYPES, uid } = U();
    const tr = document.createElement('tr');
    tr.innerHTML = `<td class="idx" data-l="#">${i + 1}<button type="button" class="r-more" aria-expanded="false">รายละเอียด</button></td>
      <td class="r-x" data-l="คนที่"><input class="r-op" type="number" min="1" max="9" step="1" inputmode="numeric" title="ผู้ปฏิบัติงานคนที่ (สำหรับ SWCT หลายคน)"></td>
      <td class="c-name" data-l="ขั้นตอน"><input class="r-name" placeholder="ชื่อขั้นตอน"></td>
      <td data-l="วินาที"><input class="r-sec" type="number" min="0" step="0.1" inputmode="decimal"></td>
      <td class="r-x" data-l="ก้าว"><input class="r-steps" type="number" min="0" step="1" inputmode="numeric" title="จำนวนก้าวเดิน (AI ประมาณให้ แก้ได้)"></td>
      <td class="c-type" data-l="ประเภท"><div class="r-type seg" role="radiogroup" tabindex="-1" aria-label="ประเภท แถว ${i + 1}">${TYPES.map(ty => `<button type="button" role="radio" data-ty="${ty.k}" style="--c:${ty.color}">${ty.k}</button>`).join('')}</div></td>
      <td class="r-x" data-l="แบบงาน"><select class="r-kind" aria-label="แบบงาน · แถว ${i + 1}">${KINDS.map(k => `<option value="${k[0]}">${k[1]}</option>`).join('')}</select></td>
      <td class="r-x" data-l="เครื่อง (วิ)"><input class="r-mach" type="number" min="0" step="0.1" inputmode="decimal" title="เวลาที่เครื่องจักร/หุ่นยนต์ทำงานเองต่อจากขั้นนี้"></td>
      <td class="c-ease r-x" data-l="ความง่าย (1–5)"><details class="ease-pop"><summary aria-label="ความง่าย แถว ${i + 1}"><span class="ease-chips">${DIMS.map(d => `<i data-k="${d.k}" title="${d.label}">–</i>`).join('')}</span><b class="r-sum"></b></summary>
        <div class="ease-pop-body">${DIMS.map(d => `<label><span>${d.label}</span><select class="r-dim" data-k="${d.k}"><option value="">–</option>${[1, 2, 3, 4, 5].map(n => `<option value="${n}">${n}${d.r[n] ? ' · ' + d.r[n] : ''}</option>`).join('')}</select></label>`).join('')}<small class="muted">ระดับที่ไม่มีคำอธิบาย: รอเกณฑ์จากโรงงาน</small></div></details></td>
      <td class="c-del r-x"><button class="r-del" title="ลบแถว" aria-label="ลบแถว ${i + 1}" type="button">✕</button></td>`;
    if (e.id && openRows.has(e.id)) tr.classList.add('r-open');
    { const mb = tr.querySelector('.r-more'); mb.setAttribute('aria-expanded', String(tr.classList.contains('r-open')));
      mb.onclick = () => { const on = tr.classList.toggle('r-open'); mb.setAttribute('aria-expanded', String(on)); if (e.id) on ? openRows.add(e.id) : openRows.delete(e.id); }; }
    const paintRow = () => {
      tr.querySelectorAll('.r-dim').forEach(s => { const n = sc(s.value); s.classList.toggle('low', n > 0 && n <= 3); const c = tr.querySelector(`.ease-chips i[data-k="${s.dataset.k}"]`); if (c) { c.textContent = n || '–'; c.classList.toggle('low', n > 0 && n <= 3); } });
      const v = rowScore(e); const cell = tr.querySelector('.r-sum'); cell.textContent = v ? v.toFixed(1) : ''; cell.style.color = v ? easeColor(v) : '';
    };
    tr.querySelectorAll('.r-dim').forEach(s => { s.value = e[s.dataset.k] || ''; s.onchange = () => { e[s.dataset.k] = s.value; paintRow(); renderEase(); }; });
    paintRow();
    const name = tr.querySelector('.r-name'); name.value = e.name || ''; name.oninput = () => { e.name = name.value; renderSwct(); renderHands(); aiTypeBtnState(); };
    const sec = tr.querySelector('.r-sec'); sec.value = e.sec;
    const checkSec = () => { const bad = sec.validity.badInput || (sec.value !== '' && !(parseFloat(sec.value) >= 0)); sec.classList.toggle('bad', bad); sec.setAttribute('aria-invalid', bad); return !bad; };
    sec.oninput = () => { e.sec = checkSec() ? sec.value : ''; refreshMetrics(); };
    const type = tr.querySelector('.r-type');
    type.insertAdjacentHTML('afterend', `<select class="r-waste" aria-label="ความสูญเปล่าแบบไหน · แถว ${i + 1}"><option value="">— ความสูญเปล่าแบบไหน —</option>${WASTES.map(w => `<option value="${w[0]}">${w[1]}</option>`).join('')}</select>`);
    const ws = tr.querySelector('.r-waste'); ws.value = e.type === 'NVA' ? (e.waste || '') : '';
    ws.onchange = () => { if (ws.value) e.waste = ws.value; else delete e.waste; wsSug(); refreshMetrics(); saveDraft(); };
    const wsSug = () => { const old = tr.querySelector('.waste-sug'); if (old) old.remove(); const k = e.type === 'NVA' && !e.waste ? wasteFromKind(e) : '';
      if (k) { ws.insertAdjacentHTML('afterend', `<button type="button" class="linklike waste-sug">ใช้ “${wasteName(k)}”</button>`); tr.querySelector('.waste-sug').onclick = () => { e.waste = k; ws.value = k; wsSug(); refreshMetrics(); saveDraft(); }; } };
    const paintType = () => { ws.hidden = e.type !== 'NVA'; if (e.type !== 'NVA') delete e.waste; ws.value = e.waste || ''; type.classList.toggle('need', !e.type); type.querySelectorAll('button').forEach(b => { const on = b.dataset.ty === e.type; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); }); };
    type.querySelectorAll('button').forEach(b => b.onclick = () => { e.type = e.type === b.dataset.ty ? '' : b.dataset.ty; if (e.type === 'NVA' && !e.waste && wasteFromKind(e)) e.waste = wasteFromKind(e); paintType(); wsSug(); refreshMetrics(); saveDraft(); });
    paintType(); wsSug();
    { const sg = sugOf(e); if (sugDiff(e, sg)) {
      const tyc = (U().TYPES.find(x => x.k === sg.type) || {}).color || '#4f6478';
      const wn = sg.waste ? wasteName(sg.waste) : '';
      ws.insertAdjacentHTML('afterend', `<div class="ai-sug"><b>AI</b> <span class="ai-ty" style="--c:${tyc}">${sg.type}</span>${wn ? `<span class="ai-waste">${U().esc(wn)}</span>` : ''}<small>${U().esc(sg.why || '')}</small><button type="button" class="ai-take">ใช้</button></div>`);
      tr.querySelector('.ai-take').onclick = () => { takeSug(e, sg); aiSug.delete(e.id); renderTable(); saveDraft(); };
    } }
    const stp = tr.querySelector('.r-steps'); stp.value = e.steps ?? ''; stp.oninput = () => { e.steps = stp.value; refreshMetrics(); };
    const op = tr.querySelector('.r-op'); op.value = e.op || 1; op.oninput = () => { e.op = Math.max(1, Math.min(9, parseInt(op.value, 10) || 1)); renderSwct(); };
    const kd = tr.querySelector('.r-kind'), mc = tr.querySelector('.r-mach');
    const machOff = () => { mc.disabled = kd.value !== 'auto'; mc.placeholder = mc.disabled ? '—' : ''; mc.title = mc.disabled ? 'ใช้เฉพาะแบบงาน “เครื่องจักร”' : 'เวลาที่เครื่องจักร/หุ่นยนต์ทำงานเองต่อจากขั้นนี้'; };
    kd.value = kindOf(e); mc.value = e.mach ?? ''; machOff();
    kd.onchange = () => { e.kind = kd.value; machOff(); if (e.type === 'NVA' && !e.waste && wasteFromKind(e)) { e.waste = wasteFromKind(e); ws.value = e.waste; } renderSwct(); };
    const pop = tr.querySelector('.ease-pop');
    // กล่องเลือกคะแนนลอยเหนือตาราง (ตารางเลื่อนแนวนอนได้ จึงใช้ fixed ไม่ให้ถูกตัด) · จอเล็กแสดงในการ์ดตามปกติ
    pop.ontoggle = () => {
      const body = pop.querySelector('.ease-pop-body');
      if (!pop.open) { body.removeAttribute('style'); return; }
      tr.closest('tbody').querySelectorAll('.ease-pop[open]').forEach(x => { if (x !== pop) x.open = false; });
      if (matchMedia('(max-width:720px)').matches) return;
      const r = pop.querySelector('summary').getBoundingClientRect(), h = body.offsetHeight || 260, w = 250;
      const top = r.bottom + 4 + h > innerHeight - 8 ? Math.max(8, r.top - h - 4) : r.bottom + 4;
      Object.assign(body.style, { position: 'fixed', top: top + 'px', left: Math.max(8, Math.min(r.right - w, innerWidth - w - 8)) + 'px', right: 'auto' });
      const close = () => { pop.open = false; removeEventListener('scroll', close, true); };
      addEventListener('scroll', close, { capture: true, once: true });
    };
    mc.oninput = () => { e.mach = mc.value; renderSwct(); };
    tr.querySelector('.r-del').onclick = () => { const idx = list.indexOf(e); if (idx > -1) list.splice(idx, 1); renderTable(); };
    return tr;
  }
  const totalSteps = list => (list || []).reduce((a, e) => a + Math.max(0, Math.round(U().num(e.steps))), 0);
  const tsClosed = {}, openRows = new Set(); let unlockedId = null;
  let lastSwct = null;
  function sectionSums() {
    if (!host || !editing) return; const { fmt } = U(), list = editing.elements || [];
    const put = (id, h) => { const e = host.querySelector('#' + id + ' .ts-sum'); if (e) e.innerHTML = h; };
    const r = lastSwct;
    put('ts-s-swct', r && list.length ? `CT ${fmt(r.cycle)} วิ${r.takt ? ` · TAKT ${fmt(r.takt)} วิ${r.cycle > r.takt ? ` · <span class="wf-bad"><span>เกิน TAKT</span> ${fmt(r.cycle - r.takt)} วิ</span>` : ' · <span class="ok-txt">✓ ไม่เกิน TAKT</span>'}` : ''}` : '');
    const nH = list.filter(e => e.lh && e.lh.s && e.rh && e.rh.s).length;
    put('ts-s-hands', list.length ? `<span>ใส่สัญลักษณ์ครบ</span> ${nH}/${list.length}` : '');
    const es = easeSummary(list);
    put('ts-s-ease', es.avg ? `<span>เฉลี่ย</span> ${es.avg.toFixed(2)}/5${es.weak.length ? ` · <span class="wf-bad"><span>จุดต้องปรับปรุง</span> ${es.weak.length}</span>` : ''}` : '<span>ยังไม่ได้ให้คะแนน</span>');
    const rk = (editing.ergo || {}).risk, RK = { low: 'ต่ำ', medium: 'ปานกลาง', high: 'สูง' };
    put('ts-s-ergo', rk ? `<span>ความเสี่ยงรวม</span> <span class="${rk === 'high' ? 'wf-bad' : ''}">${RK[rk] || rk}</span>` : '<span>ยังไม่ประเมิน</span>');
  }
  function pinSummary(t) {
    const p = host && host.querySelector('#ts-pin'); if (!p || !editing) return;
    const { fmt } = U(), n = (editing.elements || []).length;
    p.innerHTML = n ? `CT <b>${fmt(t.ct)}</b> วิ · VA <b>${fmt(t.vaPct)}%</b> · ${n} element` : '';
    sectionSums();
  }
  function refreshMetrics() {
    const { fmt } = U(); const t = U().totals(editing.elements);
    host.querySelector('#ts-metrics').innerHTML =
      mini('รอบเวลา (CT)', fmt(t.ct) + ' วิ') + mini('VA', fmt(t.VA) + ' วิ · ' + fmt(t.vaPct) + '%', '#15856b') +
      mini('NNVA', fmt(t.NNVA) + ' วิ', '#6a5acd') + mini('NVA', fmt(t.NVA) + ' วิ', '#c0392b') + mini('ก้าวเดิน', totalSteps(editing.elements) + ' ก้าว') +
      (untyped() ? mini('ยังไม่ระบุประเภท', untyped() + ' แถว', '#c0392b') : '') + (noWaste() ? mini('NVA ยังไม่ระบุความสูญเปล่า', noWaste() + ' แถว', '#c0392b') : '');
    host.querySelector('#ts-bar').innerHTML = stack(t); pinSummary(t);
    renderSwct();
    saveDraft();
  }

  const noWaste = () => (editing ? editing.elements : []).filter(e => e.type === 'NVA' && !e.waste).length;
  const untyped = () => (editing ? editing.elements : []).filter(e => U().num(e.sec) > 0 && !e.type && /^\s*\d+(\.\d+)?\s*$/.test(String(e.sec))).length;
  async function saveStudy() {
    const lk = submittedFor(editing);
    if (lk && !(await U().ask(`สถานี ${lk.station} ส่ง OIS แล้ว — การแก้รอบนี้ไม่เปลี่ยน OIS ที่ส่ง (ใช้ค่าตอนส่ง) · บันทึกต่อ?`, [], { ok: 'บันทึกต่อ', cancel: 'ยกเลิก' }))) return;
    const badSec = host.querySelector('.r-sec.bad');
    if (badSec) { badSec.focus(); U().toast('เวลาบางแถวไม่ถูกต้อง (ต้องเป็นตัวเลข 0 ขึ้นไป) — แก้ช่องที่ขึ้นสีแดงก่อนบันทึก', 6000); return; }
    const miss = missingJob(); markMissing(miss);
    if (miss.length) { miss[0].scrollIntoView({ block: 'center' }); miss[0].focus(); U().toast('กรอกข้อมูลงานให้ครบก่อนบันทึก' + ` (${miss.length})`, 6000); return; }
    if (untyped() && !(await U().ask(`มี ${untyped()} แถวที่ยังไม่ระบุประเภท (VA/NNVA/NVA) — แถวเหล่านี้จะนับใน CT แต่ไม่นับใน VA% · บันทึกต่อ?`, [], { ok: 'บันทึกต่อ', cancel: 'กลับไประบุประเภท' }))) { host.querySelector('.r-type.need')?.focus(); return; }
    if (noWaste() && !(await U().ask('มีแถว NVA ที่ยังไม่ระบุความสูญเปล่า (8 waste) — บันทึกต่อ?' + ` (${noWaste()})`, [], { ok: 'บันทึกต่อ', cancel: 'กลับไประบุ' }))) { const w0 = [...host.querySelectorAll('.r-waste')].find(x => !x.hidden && !x.value); if (w0) w0.focus(); return; }
    const t = U().totals(editing.elements);
    editing.ct = U().round1(t.ct); editing.va = U().round1(t.VA); editing.nnva = U().round1(t.NNVA); editing.nva = U().round1(t.NVA); editing.vaPct = U().round1(t.vaPct); editing.steps = totalSteps(editing.elements);
    const es = easeSummary(editing.elements);
    editing.ease = { avg: U().round1(es.avg * 10) / 10, t: es.dims.t, u: es.dims.u, v: es.dims.v, w: es.dims.w };
    editing.station = String(editing.station || editing.name || '').trim();
    const G = D().group; const prev = D().listStudies().find(x => x.id === editing.id); const oldKey = prev ? G.key(prev) : '';
    // store ONLY values (strip any transient fields); video never stored
    D().upsert('studies', editing);
    const key = G.key(editing);
    if (oldKey && oldKey !== key) G.flow(oldKey);
    const f = G.flow(key); const n = G.roundsOf(key).length;
    U().toast(f ? `บันทึกแล้ว · ${editing.station} รวม ${n} รอบ → อัปเดตสมดุลสถานี${f.job === 'created' ? ' และสร้างงานวิเคราะห์' : f.job === 'updated' ? ' และ Before ของงานวิเคราะห์' : ''}ให้แล้ว` : 'บันทึกค่า Time Study แล้ว (ไม่เก็บวิดีโอ)');
    if (openAiDraft) { aiDraftDel(openAiDraft); openAiDraft = null; }
    dropDraft(); cleanupVideo(); editing = null; renderList();
  }

  // ให้หน้าอื่น (สมดุลสถานี) เรียกวาด SWCT / แผนภูมิสองมือ ของรอบที่บันทึกแล้วได้
  const charts = {
    swct: (study, takt) => swctSvg((study && study.elements) || [], takt, (study && study.station) || ''),
    swctLine: (lanes, takt, opt) => swctSvg([], takt, '', lanes, opt),
    hands: study => handsSvg((study && study.elements) || []),
    handsSum: study => handsSummary((study && study.elements) || [], '')
  };
  function showFor(q) { tsQuery = q || ''; window.CPS.showTab('timestudy'); }
  function openId(id) { const s0 = D().listStudies().find(x => x.id === id); if (!s0) return false; window.CPS.showTab('timestudy'); editing = structuredClone(s0); laps = []; render(document.getElementById('tab-timestudy')); scrollTo(0, 0); autoCheck(); return true; }
  window.CPSTimeStudy = { render, charts, isDirty, leave, showFor, openId, currentId: () => (editing ? editing.id || 'new' : null) };
})();
