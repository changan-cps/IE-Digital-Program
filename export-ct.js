/* CPS IE Studio — Export Cycle Time รายเดือน (.xlsx) ตามฟอร์มของโรงงาน
   แถว = สถานีในพื้นที่ที่เลือก · คอลัมน์: No. | Line, Zone | Process No. | Process Name | Takt Time | 1月–12月
   CT ของเดือน = CT สูงสุดของรอบจับเวลาที่วันที่อยู่ในเดือนนั้น (กติกาเดียวกับ CT สถานี)
   เดือนที่ไม่ได้จับเวลา = ใช้ค่าเดือนก่อนหน้า · ก่อนจับครั้งแรก/เดือนที่ยังไม่ถึง = ช่องสีเทา
   ช่องสีครีม = ค่าเปลี่ยนจากเดือนก่อน · ตัวแดง = เกิน TAKT
*/
(() => {
  const U = () => window.CPS.util;
  const D = () => window.CPS.data;
  const XLSX_CDN = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';

  function loadScript(src) {
    return new Promise((ok, fail) => { const e = document.createElement('script'); e.src = src; e.onload = ok; e.onerror = () => { e.remove(); const er = new Error('load'); er.net = true; fail(er); }; document.head.appendChild(e); });
  }
  const natural = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
  const monthOf = s => {
    const d = String(s.date || '').match(/^(\d{4})-(\d{2})/);
    if (d) return { y: +d[1], m: +d[2] };
    const t = new Date(s.updatedAt || 0); return { y: t.getFullYear(), m: t.getMonth() + 1 };
  };

  // ข้อมูลของปีที่เลือก
  function build(year) {
    const { num, totals, round1 } = U();
    const now = new Date(), lastM = year < now.getFullYear() ? 12 : year > now.getFullYear() ? 0 : now.getMonth() + 1;
    const st = D().listStations().filter(r => String(r.station || '').trim());
    st.sort((a, b) => natural(a.group || a.team || '', b.group || b.team || '') || natural(a.station, b.station));
    return st.map(r => {
      const model = D().modelLabel(r) || '—';
      const rounds = D().group.roundsOf(r.station).filter(s => !s.model || s.model === model);   // รอบที่ระบุรุ่นอื่นไม่นับ
      let carry = null;
      // ค่าเดือนสุดท้ายก่อนปีนี้ = ค่าตั้งต้นที่ยกมา
      const lastBefore = rounds.filter(s => monthOf(s).y < year).sort((a, b) => natural(a.date || '', b.date || ''));
      if (lastBefore.length) { const ly = monthOf(lastBefore[lastBefore.length - 1]); carry = Math.max(...lastBefore.filter(s => { const m = monthOf(s); return m.y === ly.y && m.m === ly.m; }).map(s => totals(s.elements).ct)); }
      const months = [];
      for (let m = 1; m <= 12; m++) {
        const inM = rounds.filter(s => { const k = monthOf(s); return k.y === year && k.m === m; });
        if (inM.length) carry = Math.max(...inM.map(s => totals(s.elements).ct));
        months.push(m > lastM || carry == null ? null : { v: round1(carry), measured: inM.length > 0 });
      }
      // เดือนปัจจุบัน = CT สถานีที่ใช้ทุกหน้า (After ของ Kaizen > Time Study สูงสุด > ค่าที่กรอกเอง) ให้ตรงกับ Yamazumi
      if (year === now.getFullYear() && lastM >= 1) { const cur = num(D().ctOf(r)); if (cur > 0) months[lastM - 1] = { v: round1(cur), measured: true }; }
      const latest = rounds[rounds.length - 1];
      return {
        model, zone: r.group || r.team || '', code: String(r.station).trim(),
        name: (latest && latest.name && latest.name !== r.station ? latest.name : '') || r.oisDesc || r.station,
        jph: num(r.jph), takt: num(r.jph) ? 3600 / num(r.jph) : 0, months,
      };
    });
  }

  async function exportXlsx(year) {
    const rows = build(year);
    if (!rows.length) { U().toast('ยังไม่มีสถานีในพื้นที่นี้'); return; }
    if (!window.ExcelJS) await loadScript(XLSX_CDN);
    const X = window.ExcelJS, wb = new X.Workbook(), sc = D().scope || {};
    // แยกชีตตามรุ่นรถ (1 รุ่น = 1 ชีต)
    const models = [...new Set(rows.map(r => r.model))].sort(natural), used = new Set();
    models.forEach(md => {
      let nm = String(md).replace(/[\\/?*:[\]]/g, '-').slice(0, 31) || 'Model', k = 2;
      while (used.has(nm.toLowerCase())) nm = nm.slice(0, 28) + ' ' + k++;
      used.add(nm.toLowerCase());
      sheet(wb, nm, rows.filter(r => r.model === md), md, sc, year);
    });
    const buf = await wb.xlsx.writeBuffer();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    a.download = ('Cycle-Time_' + [sc.workshop, sc.group, sc.team].filter(Boolean).join('-') + '_' + year).replace(/[\\/:*?"<>|\s]+/g, '_') + '.xlsx';
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
    U().toast('ดาวน์โหลดไฟล์ Excel แล้ว' + ` · ${rows.length} ` + 'สถานี' + (models.length > 1 ? ` · ${models.length} ` + 'รุ่น' : ''));
  }

  // ชีตของรุ่นเดียว: หัวตาราง สีตามฟอร์มโรงงาน แถวสถานี
  function sheet(wb, name, rows, model, sc, year) {
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', xSplit: 5, ySplit: 3 }] });
    const jphs = [...new Set(rows.map(r => r.jph).filter(Boolean))];
    const fill = c => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + c } });
    const thin = { style: 'thin', color: { argb: 'FF7F7F7F' } }, border = { top: thin, left: thin, bottom: thin, right: thin };
    const center = { vertical: 'middle', horizontal: 'center', wrapText: true };

    ws.getCell('A1').value = model + ' · FOR ' + (jphs.length ? jphs.join(' / ') : '—') + ' JPH';
    ws.getCell('A1').font = { bold: true, size: 12 };
    ws.getCell('F1').value = [sc.workshop, sc.group, sc.team].filter(Boolean).join(' · ') + ' · ' + year;
    ws.getCell('F1').font = { color: { argb: 'FF555555' } };

    const heads = ['No.', 'Line , Zone', 'Process No.', 'Process Name', 'Takt Time'];
    heads.forEach((h, i) => { ws.mergeCells(2, i + 1, 3, i + 1); const c = ws.getCell(2, i + 1); c.value = h; });
    ws.mergeCells(2, 6, 2, 17); ws.getCell(2, 6).value = 'Cycle Time';
    for (let m = 1; m <= 12; m++) ws.getCell(3, 5 + m).value = m + '月';
    for (let r = 2; r <= 3; r++) for (let c = 1; c <= 17; c++) {
      const cell = ws.getCell(r, c);
      cell.fill = fill(c <= 5 ? 'FFFF00' : 'CC99FF'); cell.font = { bold: true }; cell.alignment = center; cell.border = border;
    }

    rows.forEach((d, i) => {
      const r = 4 + i, row = ws.getRow(r);
      row.values = [i + 1, d.zone, d.code, d.name, d.takt ? Math.round(d.takt * 10) / 10 : null].concat(d.months.map(x => x ? x.v : null));
      for (let c = 1; c <= 17; c++) {
        const cell = ws.getCell(r, c); cell.border = border;
        cell.alignment = c === 4 ? { vertical: 'middle', horizontal: 'left', wrapText: true } : center;
        if (c >= 6) {
          const x = d.months[c - 6], prev = c > 6 ? d.months[c - 7] : null;
          if (!x) cell.fill = fill('44546A');
          else {
            if (prev && prev.v !== x.v) cell.fill = fill('FFF2CC');
            if (d.takt && x.v > d.takt + 0.05) cell.font = { color: { argb: 'FFC0392B' }, bold: true };
          }
        }
      }
    });
    // Line, Zone ติดกันที่เหมือนกัน = รวมเซลล์
    for (let i = 0; i < rows.length;) {
      let j = i; while (j + 1 < rows.length && rows[j + 1].zone === rows[i].zone) j++;
      if (j > i) ws.mergeCells(4 + i, 2, 4 + j, 2);
      i = j + 1;
    }
    ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3 + rows.length, column: 17 } };
    [6, 12, 14, 40, 11].concat(Array(12).fill(8.5)).forEach((w, i) => { ws.getColumn(i + 1).width = w; });
    const nr = 5 + rows.length;
    ws.getCell(nr, 1).value = 'เดือนที่ไม่ได้จับเวลาใช้ค่าเดือนก่อนหน้า · สีครีม = ค่าเปลี่ยนจากเดือนก่อน · ตัวแดง = เกิน TAKT · สีเทา = ยังไม่มีข้อมูล';
    ws.getCell(nr, 1).font = { italic: true, color: { argb: 'FF555555' } };

  }

  let busy = false;
  async function open(btn) {
    if (busy) return;
    const yNow = new Date().getFullYear(), th = !window.CPSDashI18n || window.CPSDashI18n.lang === 'th';
    const ys = [...new Set(D().listStudies().map(s => monthOf(s).y).concat([yNow]))].filter(y => y > 2000).sort((a, b) => b - a);
    const res = await U().ask('Export Cycle Time รายเดือน (Excel)', [{ name: 'y', label: 'ปี', value: String(yNow), options: ys.map(y => ({ value: String(y), label: th ? `${y + 543} (${y})` : String(y) })) }],
      { ok: 'ดาวน์โหลด', note: 'ทุกสถานีในพื้นที่นี้ แยกชีตตามรุ่นรถ · CT 12 เดือน · เดือนที่ไม่ได้จับเวลาใช้ค่าเดือนก่อน' });
    if (!res) return;
    busy = true;
    const t = btn && btn.querySelector('.sb-xct-t'), old = t ? t.textContent : '';
    if (btn) { btn.disabled = true; btn.setAttribute('aria-busy', 'true'); if (t) t.textContent = 'กำลังสร้างไฟล์…'; }
    try { await exportXlsx(+res.y); }
    catch (e) { U().toast(e && e.net ? 'โหลดตัวสร้างไฟล์ไม่ได้ — ตรวจการเชื่อมต่ออินเทอร์เน็ตแล้วลองใหม่' : 'สร้างไฟล์ไม่สำเร็จ — ลองใหม่อีกครั้ง', 6000); }
    finally { busy = false; if (btn) { btn.disabled = false; btn.removeAttribute('aria-busy'); if (t) t.textContent = old; } }
  }

  window.CPSExportCT = { open, build };
})();
