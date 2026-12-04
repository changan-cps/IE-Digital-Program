/* CPS IE Studio — หน้าหลังบ้าน (ผู้ดูแลระบบ): เชื่อม Sheet, ลิงก์สำหรับทีม, PIN, ข้อมูลสำรอง */
(() => {
  const URL_KEY = 'cps-ie-sheeturl-v1', STORE_KEY = 'cps-ie-store-v1';
  const KINDS = ['areas', 'studies', 'jobs', 'stations'];
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const URL_RE = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;
  const say = (id, m) => { $(id).textContent = m || ''; };

  const DEFAULT_SHEET_URL = 'https://script.google.com/macros/s/AKfycbw4oG6L_q-uWJCj3WhNPpJr6LlC7stp8UGqFjizkM3Naq30hktQCosJg6_uFF8csvVD3A/exec';
  const getUrl = () => localStorage.getItem(URL_KEY) || DEFAULT_SHEET_URL;
  const ssoTok = () => (window.cpsAppToken ? window.cpsAppToken() : '');
  const readStore = () => { try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch { return {}; } };
  const teamLink = u => location.origin + location.pathname.replace(/admin\.html$/, '') + '#sheet=' + encodeURIComponent(u);

  async function call(params, body) {
    const u = getUrl(); if (!u) throw new Error('ยังไม่ได้บันทึก Web App URL');
    const a = adminCode(); if (a) params = Object.assign({}, params, { admin: a });
    if (window.CPS_READY) await window.CPS_READY;
    const st = ssoTok(); if (st) params = Object.assign({}, params, { sso: st });
    const r = await fetch(u + '?' + new URLSearchParams(params), body
      ? { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body) } : {});
    if (!r.ok) throw new Error('HTTP ' + r.status);
    let res; try { res = JSON.parse(await r.text()); } catch { throw new Error('ตอบกลับไม่ใช่ JSON (ตรวจการ Deploy)'); }
    if (res && res.code === 'AUTH_ADMIN' && adminCode()) { admLogout(); say('#st-adm', 'รหัสผู้ดูแลไม่ถูกต้องหรือถูกเปลี่ยน — เข้าสู่ระบบใหม่'); }
    return res;
  }

  // ---- เข้า/ออกระบบผู้ดูแล (เก็บรหัสไว้เฉพาะแท็บนี้ ปิดแท็บ = ออกจากระบบ) ----
  const ADM_KEY = 'cps-ie-admin';
  function adminCode() { try { return sessionStorage.getItem(ADM_KEY) || ''; } catch { return ''; } }
  function showTeamState(set) { $('#team-state').textContent = set ? 'สถานะ: ตั้งรหัสทีมแล้ว ✓ (ผู้ใช้ต้องใส่รหัสก่อนใช้งาน)' : 'สถานะ: ยังไม่ตั้งรหัสทีม — ใครมีลิงก์ก็ใช้งานได้'; }
  function showPriv(on) { $$('[data-priv]').forEach(e => { e.hidden = !on; }); }
  function admLogout() {
    try { sessionStorage.removeItem(ADM_KEY); } catch {}
    showPriv(false); $('#adm-out').hidden = true; $('#adm-go').hidden = false; $('#adm-code').hidden = false;
  }
  async function admLogin(code) {
    if (!getUrl()) { say('#st-adm', 'บันทึก Web App URL ในข้อ 1 ก่อน'); return; }
    try { sessionStorage.setItem(ADM_KEY, code); } catch {}
    say('#st-adm', 'กำลังตรวจรหัส…');
    try {
      const r = await call({ action: 'adminauth' });
      if (!r.ok) { try { sessionStorage.removeItem(ADM_KEY); } catch {} say('#st-adm', r.error || 'เข้าสู่ระบบไม่สำเร็จ'); return; }
      showPriv(true); $('#adm-out').hidden = false; $('#adm-go').hidden = true; $('#adm-code').hidden = true; $('#adm-code').value = '';
      say('#st-adm', 'เข้าสู่ระบบผู้ดูแลแล้ว'); showTeamState(r.teamSet); loadPinStatus(); loadAi(); loadUsage();
    } catch (e) { try { sessionStorage.removeItem(ADM_KEY); } catch {} say('#st-adm', 'เข้าสู่ระบบไม่สำเร็จ: ' + e.message); }
  }
  $('#adm-form').onsubmit = e => { e.preventDefault(); const c = $('#adm-code').value.trim(); if (c) admLogin(c); };
  $('#adm-out').onclick = () => { admLogout(); say('#st-adm', 'ออกจากระบบแล้ว'); };
  async function setTeam(code) {
    say('#st-team', 'กำลังบันทึก…');
    try {
      const r = await call({ action: 'setteamcode' }, { code });
      if (!r.ok) throw new Error(r.error || 'ตอบกลับผิดปกติ');
      $('#team-code').value = ''; showTeamState(r.teamSet);
      say('#st-team', r.teamSet ? 'บันทึกรหัสทีมแล้ว — ผู้ใช้ทุกเครื่องต้องใส่รหัสนี้' : 'ยกเลิกรหัสทีมแล้ว — เปิดให้ทุกคนที่มีลิงก์');
    } catch (e) { say('#st-team', 'บันทึกไม่สำเร็จ: ' + e.message); }
  }
  $('#team-form').onsubmit = e => {
    e.preventDefault(); const c = $('#team-code').value.trim();
    if (c.length < 6) { say('#st-team', 'รหัสทีมต้องยาวอย่างน้อย 6 ตัว'); return; }
    if (confirm('ตั้ง/เปลี่ยนรหัสทีม? ผู้ใช้ทุกเครื่องจะต้องใส่รหัสใหม่')) setTeam(c);
  };
  $('#team-clear').onclick = () => { if (confirm('ยกเลิกรหัสทีม? ใครที่มีลิงก์สำหรับทีมจะเข้าใช้งานได้โดยไม่ต้องใส่รหัส')) setTeam(''); };
  function download(obj, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' }));
    a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  const today = () => new Date().toISOString().slice(0, 10);

  // 1) เชื่อมต่อ
  $('#url').value = getUrl();
  $('#save').onclick = () => {
    const u = $('#url').value.trim();
    if (u && !URL_RE.test(u)) { say('#st-url', 'URL ไม่ถูกต้อง ต้องเป็น https://script.google.com/macros/s/…/exec'); return; }
    localStorage.setItem(URL_KEY, u); say('#st-url', u ? 'บันทึกแล้ว' : 'ล้าง URL แล้ว'); $('#link').hidden = true;
  };
  const urlFirst = () => { if (!$('#url').value.trim()) { say('#st-url', 'ใส่ URL ก่อน (URL ที่บันทึกไว้ยังอยู่)'); $('#url').value = getUrl(); $('#url').focus(); return false; } $('#save').click(); return !!getUrl(); };
  $('#test').onclick = async () => {
    if (!urlFirst()) return;
    say('#st-url', 'กำลังทดสอบ…');
    try { const r = await call({ action: 'ping' }); say('#st-url', r.ok ? 'เชื่อมต่อสำเร็จ ✓' : 'ตอบกลับผิดปกติ: ' + (r.error || '')); }
    catch (e) { say('#st-url', 'เชื่อมต่อไม่สำเร็จ: ' + e.message); }
  };
  $('#copy').onclick = async () => {
    if (!urlFirst()) return; const u = getUrl();
    const link = teamLink(u); $('#link').textContent = link; $('#link').hidden = false;
    try { await navigator.clipboard.writeText(link); say('#st-url', 'คัดลอกลิงก์สำหรับทีมแล้ว'); }
    catch { say('#st-url', 'คัดลอกอัตโนมัติไม่ได้ — คัดลอกจากกล่องด้านบนเอง'); }
  };

  // 2) นับข้อมูล
  const LABEL = { areas: 'พื้นที่', studies: 'รอบจับเวลา (Time Study)', jobs: 'งานวิเคราะห์', stations: 'สถานี' };
  async function fetchAll() {
    const res = await Promise.all(KINDS.map(k => call({ action: 'list', sheet: k })));
    const out = {}; KINDS.forEach((k, i) => { if (!res[i].ok) throw new Error(res[i].error || k); out[k] = res[i].rows || []; });
    return out;
  }
  $('#count').onclick = async () => {
    $('#counts').innerHTML = '<p class="muted">กำลังนับ…</p>';
    try { const d = await fetchAll(); $('#counts').innerHTML = KINDS.map(k => `<div class="stat"><small>${LABEL[k]}</small><strong>${d[k].length}</strong></div>`).join(''); }
    catch (e) { $('#counts').innerHTML = `<p class="muted">นับไม่สำเร็จ: ${e.message}</p>`; }
  };

  // 3) PIN กลาง (เก็บที่ server) — แสดงแค่ว่าฝ่ายไหนตั้งแล้ว ไม่ดึงค่า PIN กลับมา
  function showPinStatus(st) {
    $$('[data-pin]').forEach(i => { i.placeholder = st && st[i.dataset.pin] ? 'ตั้งแล้ว ✓ (เว้นว่าง = ไม่เปลี่ยน)' : 'ยังไม่ได้ตั้ง'; });
  }
  async function loadPinStatus() {
    if (!getUrl()) { say('#st-pin', 'บันทึก Web App URL ก่อน'); return; }
    try { const r = await call({ action: 'pinstatus' }); if (!r.ok) throw new Error(r.error || 'ตอบกลับผิดปกติ'); showPinStatus(r.status); say('#st-pin', ''); }
    catch (e) { say('#st-pin', 'ดูสถานะ PIN ไม่สำเร็จ: ' + e.message); }
  }
  $('#pin-check').onclick = loadPinStatus;
  $('#pin-save').onclick = async () => {
    const pins = {}; $$('[data-pin]').forEach(i => { const v = i.value.trim(); if (v) pins[i.dataset.pin] = v; });
    if (!Object.keys(pins).length) { say('#st-pin', 'ยังไม่ได้กรอก PIN ช่องไหน'); return; }
    say('#st-pin', 'กำลังบันทึก…');
    try {
      const r = await call({ action: 'setpins' }, { pins }); if (!r.ok) throw new Error(r.error || 'ตอบกลับผิดปกติ');
      $$('[data-pin]').forEach(i => i.value = ''); showPinStatus(r.status); say('#st-pin', `บันทึกแล้ว ${r.saved} ฝ่าย — ใช้ได้ทุกเครื่องทันที`);
    } catch (e) { say('#st-pin', 'บันทึกไม่สำเร็จ: ' + e.message); }
  };
  // CPS SSO: ผู้ที่มีสิทธิ์ IE Digital Program (Admin) ใน CPS Digital Platform เข้าหลังบ้านได้เลย ไม่ต้องใส่รหัสผู้ดูแล
  async function ssoAdmin() {
    try {
      if (window.CPS_READY) await window.CPS_READY;
      if (!ssoTok()) return;
      const r = await call({ action: 'adminauth' });
      if (!r.ok || !r.sso) return;
      showPriv(true); $('#adm-go').hidden = true; $('#adm-code').hidden = true;
      say('#st-adm', 'เข้าสู่ระบบผ่าน CPS Digital Platform แล้ว'); loadPinStatus(); loadAi(); loadUsage();
      $('#team-state').textContent = 'สถานะ: ใช้การเข้าสู่ระบบของ CPS Digital Platform — ไม่ใช้รหัสทีม';
    } catch (e) { /* ใช้ฟอร์มรหัสผู้ดูแลตามเดิม */ }
  }
  // 7) AI: เลือกผู้ให้บริการต่อฟีเจอร์ · เพดานงบ · ยอดใช้เดือนนี้ (เห็นเฉพาะผู้ดูแล)
  const PROV = { gemini: 'Gemini', claude: 'Claude' };
  const EFF = { low: 'ต่ำ (ประหยัด)', medium: 'กลาง', high: 'สูง' };
  const escA = x => String(x == null ? '' : x).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  let aiInfo = null;
  function showAi(r) {
    aiInfo = r;
    $('#ai-keys').innerHTML = Object.keys(PROV).map(k => `<span class="${r.keys[k] ? 'on' : ''}">${PROV[k]}: ${r.keys[k] ? 'ตั้ง key แล้ว ✓' : 'ยังไม่ได้ตั้ง key'}</span>`).join('');
    $('#ai-routes').innerHTML = r.features.map(f => `<tr><td>${escA(f.label)}${f.note ? `<small>${escA(f.note)}</small>` : ''}</td><td><select data-ai="${escA(f.key)}"${f.prov.length < 2 ? ' disabled' : ''}>${f.prov.map(p => `<option value="${p}"${r.routes[f.key] === p ? ' selected' : ''}${r.keys[p] ? '' : ' disabled'}>${PROV[p]}${r.keys[p] ? '' : ' (ยังไม่มี key)'}</option>`).join('')}</select></td></tr>`).join('');
    $$('#ai-routes tr').forEach((tr, i) => { const f = r.features[i], cur = (r.effort || {})[f.key] || ''; if (!r.efforts) return;
      tr.insertAdjacentHTML('beforeend', `<td><select data-eff="${escA(f.key)}" aria-label="ระดับการคิดของ Claude · ${escA(f.label)}"><option value=""${cur ? '' : ' selected'}>ตามค่าตั้งต้น</option>${r.efforts.map(e => `<option value="${e}"${e === cur ? ' selected' : ''}>${EFF[e]}</option>`).join('')}</select></td>`); });
    $('#ai-free').checked = r.freeFirst !== false;
    { const fo = $('#ai-freeout'); fo.hidden = !r.freeOut; fo.textContent = r.freeOut ? 'ตอนนี้โควตาฟรีของ Gemini หมด — กำลังใช้ Claude แทน (ระบบลองฟรีใหม่ทุก 1 ชม.)' : ''; }
    $('#ai-fb').checked = !!r.fallback; $('#ai-cm').value = r.claudeModel; $('#ai-gm').value = r.geminiModel; $('#ai-cap').value = r.capUsd; $('#ai-daily').value = r.userDaily;
    const pct = r.capUsd ? Math.min(100, r.spentUsd / r.capUsd * 100) : 0, cls = pct >= 100 ? 'over' : pct >= 80 ? 'near' : '';
    $('#ai-spend').className = 'ai-spend ' + cls;
    $('#ai-spend').innerHTML = `ยอดใช้ Claude เดือน ${escA(r.month)}: <b>$${r.spentUsd.toFixed(2)}</b> จากเพดาน $${Number(r.capUsd).toFixed(0)} (${pct.toFixed(0)}%)${pct >= 100 ? ' — ครบเพดานแล้ว ฟีเจอร์ที่ใช้ Claude จะหยุดจนถึงเดือนหน้า' : ''}<div class="bar" role="img" aria-label="ใช้ไป ${pct.toFixed(0)}% ของเพดาน"><i style="width:${pct}%"></i></div>`;
  }
  async function loadAi() {
    say('#st-ai', 'กำลังโหลด…');
    try { const r = await call({ action: 'aiconfig' }); if (!r.ok) throw new Error(r.error || 'ตอบกลับผิดปกติ'); showAi(r); say('#st-ai', ''); }
    catch (e) { say('#st-ai', 'โหลดการตั้งค่า AI ไม่สำเร็จ: ' + e.message + ' (ถ้าเพิ่งอัปเดตแอป ต้อง Deploy Apps Script เวอร์ชันใหม่ก่อน)'); }
  }
  $('#ai-reload').onclick = loadAi;

  // 8) การใช้งาน: ใคร ใช้หน้าไหน บันทึก/ลบ/อนุมัติ ใช้ AI กี่ครั้ง ค่าใช้จ่าย (เห็นเฉพาะผู้ดูแล)
  const TABS = { dashboard: 'แดชบอร์ด', timestudy: 'Time Study', stations: 'สมดุลสถานี', analysis: 'วิเคราะห์งาน', admin: 'หน้าผู้ดูแล' };
  const KIND = { studies: 'Time Study', jobs: 'วิเคราะห์งาน', stations: 'สถานี', areas: 'พื้นที่', bulk: 'นำเข้า' };
  const ACT = { save: 'บันทึก', delete: 'ลบ', approve: 'อนุมัติ', return: 'ส่งกลับแก้ไข', pinfail: 'PIN ผิด', import: 'นำเข้าข้อมูล', admin: 'ตั้งค่า' };
  const FLOWN = { reviewer: 'Flow 1 ผู้ตรวจสอบ', safety: 'Flow 2 ฝ่ายความปลอดภัย', quality: 'Flow 3 ฝ่ายคุณภาพ', process: 'Flow 4 ฝ่ายกระบวนการ', manager: 'Flow 5 ผู้จัดการฝ่าย' };
  const ADM = { setaiconfig: 'ตั้งค่า AI', setpins: 'ตั้ง PIN ผู้อนุมัติ', setteamcode: 'ตั้งรหัสทีม', bulk: 'นำเข้าข้อมูล' };
  const fmtT = t => t ? new Date(t).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
  const topOf = (o, lab) => Object.keys(o || {}).sort((a, b) => o[b] - o[a]).map(k => `${escA(lab[k] || k)} ${o[k]}`).join(' · ');
  const TH_MON = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  const monTh = m => { const [y, mm] = String(m).split('-').map(Number); return y && mm ? `${TH_MON[mm - 1]} ${y + 543}` : m; };
  let usage = null;
  function showUsage(r) {
    usage = r;
    const sel = $('#us-month'); sel.innerHTML = r.months.map(m => `<option value="${m}"${m === r.month ? ' selected' : ''}>${escA(monTh(m))}</option>`).join('');
    const T = r.totals, FL = {}; (r.features || []).forEach(f => { FL[f.key] = f.label; }); FL.test = 'ทดสอบการเชื่อมต่อ';
    $('#us-tot').innerHTML = `<span>ผู้ใช้ <b>${T.users}</b> คน</span><span>เปิดหน้า <b>${T.visits}</b></span><span>บันทึก <b>${T.saves}</b></span><span>ลบ <b>${T.deletes}</b></span><span>อนุมัติ <b>${T.approves}</b></span><span>ใช้ AI <b>${T.ai}</b> ครั้ง · <b>$${Number(T.usd).toFixed(2)}</b></span>`;
    $('#us-body').innerHTML = r.people.length ? r.people.map(x => {
      const sv = Object.values(x.saves).reduce((a, b) => a + b, 0);
      const feat = Object.keys(x.aiFeat).sort((a, b) => x.aiFeat[b].calls - x.aiFeat[a].calls).map(k => `${escA(FL[k] || k)} ${x.aiFeat[k].calls}`).join(' · ');
      const sub = [topOf(x.tabs, TABS) && 'เปิด: ' + topOf(x.tabs, TABS), topOf(x.saves, KIND) && 'บันทึก: ' + topOf(x.saves, KIND),
        x.pinfail && 'PIN ผิด ' + x.pinfail, feat && 'AI: ' + feat, x.aiFail && 'AI ไม่สำเร็จ ' + x.aiFail].filter(Boolean).join(' · ');
      return `<tr class="us-main"><td class="us-user"><b>${escA(x.name)}</b>${x.name !== x.user ? `<small>${escA(x.user)}</small>` : ''}</td>
        <td class="num" data-l="เปิดหน้า">${x.visits}</td><td class="num" data-l="บันทึก / ลบ">${sv} / ${x.deletes}</td><td class="num" data-l="อนุมัติ">${x.approves}</td><td class="num" data-l="AI (ครั้ง)">${x.ai}</td>
        <td class="num" data-l="ค่า AI">$${x.usd.toFixed(2)}</td><td class="num" data-l="ใช้ล่าสุด">${escA(fmtT(x.last))}</td></tr>
        <tr class="us-sub"><td colspan="7">${sub || '—'}</td></tr>`; }).join('')
      : `<tr><td colspan="7" class="muted">ยังไม่มีการใช้งานในเดือนนี้</td></tr>`;
    $('#us-recent').innerHTML = r.recent.length ? r.recent.map(e => `<li><b>${escA(e.name)}</b> ${e.action === 'admin' || e.action === 'import' ? '' : escA(ACT[e.action] || e.action)} ${escA(e.action === 'admin' || e.action === 'import' ? (ADM[e.what] || ACT[e.action] || e.what) : e.action === 'approve' || e.action === 'return' || e.action === 'pinfail' ? (FLOWN[e.what] || e.what) : (KIND[e.what] || e.what))} ${escA(e.target)} <span class="muted">${escA(fmtT(e.at))}${e.area ? ' · ' + escA(e.area) : ''}</span></li>`).join('') : '<li class="muted">ยังไม่มี</li>';
    $('#us-csv').disabled = !r.people.length;
  }
  async function loadUsage(month) {
    say('#st-us', 'กำลังโหลด…');
    try { const r = await call(Object.assign({ action: 'usage' }, month ? { month } : {})); if (!r.ok) throw new Error(r.error || 'ตอบกลับผิดปกติ'); showUsage(r); say('#st-us', ''); }
    catch (e) { say('#st-us', 'โหลดข้อมูลการใช้งานไม่สำเร็จ: ' + e.message + ' (ถ้าเพิ่งอัปเดตแอป ต้อง Deploy Apps Script เวอร์ชันใหม่ก่อน)'); }
  }
  $('#us-reload').onclick = () => loadUsage($('#us-month').value);
  $('#us-month').onchange = () => loadUsage($('#us-month').value);
  $('#us-csv').onclick = () => {
    if (!usage) return;
    const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const rows = [['month', 'user', 'name', 'visits', 'pages', 'saves', 'deletes', 'approves', 'ai_calls', 'ai_usd', 'last']]
      .concat(usage.people.map(x => [usage.month, x.user, x.name, x.visits, topOf(x.tabs, TABS), Object.values(x.saves).reduce((a, b) => a + b, 0), x.deletes, x.approves, x.ai, x.usd.toFixed(4), x.last ? new Date(x.last).toISOString() : '']));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + rows.map(r => r.map(q).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = 'IE-Studio-usage_' + usage.month + '.csv'; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  };
  $('#ai-save').onclick = async () => {
    const routes = {}; $$('[data-ai]').forEach(sl => { routes[sl.dataset.ai] = sl.value; });
    const effort = {}; $$('[data-eff]').forEach(sl => { if (sl.value) effort[sl.dataset.eff] = sl.value; });
    const body = { routes, effort, freeFirst: $('#ai-free').checked, fallback: $('#ai-fb').checked, claudeModel: $('#ai-cm').value.trim(), geminiModel: $('#ai-gm').value.trim(), capUsd: Number($('#ai-cap').value), userDaily: Number($('#ai-daily').value) };
    if (!(body.capUsd > 0) || !(body.userDaily > 0)) { say('#st-ai', 'เพดานงบและจำนวนครั้งต่อวันต้องมากกว่า 0'); return; }
    say('#st-ai', 'กำลังบันทึก…');
    try { const r = await call({ action: 'setaiconfig' }, body); if (!r.ok) throw new Error(r.error || 'ตอบกลับผิดปกติ'); showAi(r); say('#st-ai', 'บันทึกแล้ว — มีผลกับทุกเครื่องทันที'); }
    catch (e) { say('#st-ai', 'บันทึกไม่สำเร็จ: ' + e.message); }
  };
  ['claude', 'gemini'].forEach(p => { $('#ai-test-' + p).onclick = async () => {
    say('#st-ai', `กำลังทดสอบ ${PROV[p]}…`);
    try {
      const r = await call({ action: 'aitest' }, { provider: p });
      say('#st-ai', r.ok ? `${PROV[p]} ใช้ได้ ✓ (${r.model}, ${(r.ms / 1000).toFixed(1)} วินาที)` : `${PROV[p]} ใช้ไม่ได้: ${r.error || ''}`);
      if (aiInfo && r.spentUsd != null) { aiInfo.spentUsd = r.spentUsd; showAi(aiInfo); }
    } catch (e) { say('#st-ai', 'ทดสอบไม่สำเร็จ: ' + e.message); }
  }; });

  if (adminCode()) admLogin(adminCode()); else ssoAdmin();

  // 4) ข้อมูลสำรอง
  $('#exp-sheet').onclick = async () => {
    say('#st-bak', 'กำลังดึงจาก Sheet…');
    try { const d = await fetchAll(); download(d, 'cps-ie-sheet-backup-' + today() + '.json'); say('#st-bak', 'ส่งออกแล้ว'); }
    catch (e) { say('#st-bak', 'ส่งออกไม่สำเร็จ: ' + e.message); }
  };
  $('#exp-local').onclick = () => {
    const s = readStore(); const out = {}; KINDS.forEach(k => out[k] = s[k] || []);
    download(out, 'cps-ie-device-backup-' + today() + '.json'); say('#st-bak', 'ส่งออกแล้ว (ไม่รวม PIN)');
  };
  $('#imp').onchange = e => {
    const f = e.target.files[0]; if (!f) return;
    const rd = new FileReader();
    rd.onload = async () => {
      try {
        const d = JSON.parse(rd.result); if (!d || !Array.isArray(d.studies)) throw new Error('ไฟล์ไม่ถูกต้อง');
        const body = {}; let n = 0; KINDS.forEach(k => { body[k] = Array.isArray(d[k]) ? d[k] : []; n += body[k].length; });
        if (!confirm(`นำเข้า ${n} รายการขึ้น Sheet? (เพิ่ม/อัปเดตตาม id ไม่ลบของเดิม)`)) return;
        say('#st-bak', 'กำลังนำเข้า…');
        const r = await call({ action: 'bulk' }, body);
        say('#st-bak', r.ok ? `นำเข้าแล้ว ${r.bulk} รายการ` : 'นำเข้าไม่สำเร็จ: ' + (r.error || ''));
      } catch (err) { say('#st-bak', 'นำเข้าไม่สำเร็จ: ' + err.message); }
      e.target.value = '';
    };
    rd.readAsText(f);
  };
})();
