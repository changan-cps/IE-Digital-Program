/* CPS IE Studio — คำแปลโดย AI ของข้อความที่ผู้ใช้พิมพ์ (แสดงเฉพาะโหมด 中 / EN)
   ข้อความผู้ใช้อยู่ใน [translate="no"] และไม่ถูกแก้ · คำแปลเป็นบรรทัดเล็กใต้ต้นฉบับ มีป้าย "AI"
   คำแปลมาจาก action=aitranslate (server เก็บไว้ใน sheet ai_tr ใช้ร่วมทุกเครื่อง) และจำไว้ในเครื่องนี้ */
(() => {
  const KEY = 'cps-ie-tr-v1', TH = /[฀-๿]/, STOP = ['AI_BUDGET', 'AI_LIMIT', 'NO_KEY', 'AI_KEY_BAD', 'AI_FREE_OUT'];
  let cache = {}; try { cache = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { cache = {}; }
  const pending = new Set(), failed = new Set();
  let timer = 0, inflight = false, off = false;
  const isBi = () => document.documentElement.classList.contains('bi');
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const textOf = el => el.textContent.replace(/\s+/g, ' ').trim();
  function save() { try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch (e) { /* เต็ม/ปิดไว้ — ใช้ในหน่วยความจำต่อ */ } }
  function eligible(el) {
    if (el.closest('svg,select,option,button,textarea,.ai-tr,[contenteditable],#gate,#login,dialog,[data-sys]')) return false;   // data-sys = ข้อความที่ระบบสร้าง (มีครบทุกภาษาแล้ว)
    if (el.parentElement && el.parentElement.closest('[translate="no"]')) return false;   // ตกแต่งเฉพาะชั้นนอกสุด
    if (el.querySelector('input,select,textarea,button')) return false;
    const t = textOf(el);
    return t.length >= 2 && t.length <= 1500 && TH.test(t) && el.dataset.aiTr !== t;
  }
  function decorate(el) {
    const t = textOf(el), hit = cache[t], nx = el.nextElementSibling;
    if (nx && nx.classList.contains('ai-tr')) nx.remove();
    if (!hit) { if (!failed.has(t)) pending.add(t); return; }
    el.dataset.aiTr = t;
    el.insertAdjacentHTML('afterend', `<span class="ai-tr" translate="no" title="AI 翻译 · 原文在上方 / AI translation · original above"><b>AI</b>${esc(hit.zh)} <i>· ${esc(hit.en)}</i></span>`);
  }
  function clearAll() {
    document.querySelectorAll('.ai-tr').forEach(x => x.remove());
    document.querySelectorAll('[data-ai-tr]').forEach(e => { delete e.dataset.aiTr; });
  }
  function scan() {
    timer = 0;
    if (!isBi()) { if (document.querySelector('.ai-tr')) clearAll(); return; }
    document.querySelectorAll('[translate="no"]').forEach(el => { if (eligible(el)) decorate(el); });
    if (pending.size && !inflight && !off) setTimeout(flush, 600);
  }
  async function flush() {
    const sh = window.CPS && window.CPS.sheet;
    if (inflight || off || !sh || !sh.configured() || !isBi()) return;
    const texts = [...pending].filter(t => !cache[t] && !failed.has(t)).slice(0, 40);
    texts.forEach(t => pending.delete(t));
    if (!texts.length) return;
    inflight = true;
    try {
      const r = await sh.call({ action: 'aitranslate' }, { texts });
      ((r && r.items) || []).forEach(x => { if (x && x.text && x.zh && x.en) cache[x.text] = { zh: x.zh, en: x.en }; });
      save();
      if (!r || !r.ok) { if (r && STOP.includes(r.code)) off = true; }
      texts.forEach(t => { if (!cache[t]) failed.add(t); });   // ไม่ส่งซ้ำในรอบนี้ (เปิดแอปใหม่จึงลองอีก)
    } catch (e) { texts.forEach(t => failed.add(t)); }
    finally { inflight = false; }
    schedule();
  }
  function schedule() { if (!timer) timer = setTimeout(scan, 250); }
  const mo = new MutationObserver(list => {
    for (const m of list) {
      if (m.type === 'attributes') { schedule(); return; }   // เปลี่ยนภาษา (class "bi" บน <html>)
      for (const n of m.addedNodes) if (n.nodeType === 1 && !(n.classList && n.classList.contains('ai-tr'))) { schedule(); return; }
      if (m.type === 'characterData') { schedule(); return; }
    }
  });
  function start() {
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
    schedule();
  }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
  window.CPSAiTr = { scan: schedule, clearCache: () => { cache = {}; failed.clear(); save(); clearAll(); schedule(); } };
})();
