const PM_API_BASE = window.PM_API_BASE || '/api';
function pmLooksLikeHtml(raw = '') { return /^\s*</.test(raw) && /<(?:!doctype|html|body)/i.test(raw); }
function pmApiErrorMessage(response, data, raw = '') {
  if (data && typeof data === 'object') { if (data.detail) return data.detail; if (data.error) return data.error; }
  if (pmLooksLikeHtml(raw) && /Cloudflare Tunnel error|Error\s*1033|api\.maneit\.net/i.test(raw)) return 'PM frontend could not reach pm-api through the Worker proxy. Check Cloudflare Worker BACKEND_ORIGIN and tunnel health.';
  if (pmLooksLikeHtml(raw)) return `Frontend received HTML from the API proxy instead of JSON (HTTP ${response.status}).`;
  return response.statusText || 'Request failed';
}
async function pmApi(path, options = {}) {
  const config = { ...options, headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(options.headers || {}) } };
  if (config.body && typeof config.body !== 'string') config.body = JSON.stringify(config.body);
  const response = await fetch(`${PM_API_BASE}${path}`, config); const text = await response.text();
  let data = {}; try { data = text ? JSON.parse(text) : {}; } catch (error) { data = { raw: text }; }
  if (!response.ok) throw new Error(pmApiErrorMessage(response, data, text));
  if (pmLooksLikeHtml(text)) throw new Error('PM API proxy returned HTML instead of JSON. Check Worker /api proxy wiring.');
  return data;
}
function pmShowToast(message) { const toast = document.getElementById('toast'); if (!toast) return; toast.textContent = message; toast.classList.add('is-visible'); clearTimeout(pmShowToast.timer); pmShowToast.timer = setTimeout(() => toast.classList.remove('is-visible'), 1800); }
function pmEscapeHtml(value = '') { return String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;'); }
async function load() {
  try {
    const [models, overview, pipelines, stateOverview] = await Promise.all([
      pmApi('/model-pool/models'),
      pmApi('/model-pool/overview').catch(() => ({ counts: {}, control_mode: 'observe' })),
      pmApi('/pipelines').catch(() => ({ items: [] })),
      pmApi('/state/overview').catch(() => ({ production_panel_plan: { stages: [] } })),
    ]);
    const familyCounts = {};
    (models.items || models || []).forEach(item => { const family = item.family || 'other'; familyCounts[family] = (familyCounts[family] || 0) + 1; });
    document.getElementById('familyList').innerHTML = Object.entries(familyCounts).map(([family, count]) => `<article class="card"><div class="meta"><span>${pmEscapeHtml(family)}</span><span>${count}</span></div><strong>${pmEscapeHtml(family)}</strong><p class="muted">${count} model(s) currently catalogued or active.</p></article>`).join('') || '<article class="card"><p class="muted">No models discovered yet.</p></article>';
    document.getElementById('pipelineList').innerHTML = ((pipelines.items || pipelines) || []).slice(0,10).map(item => `<div class="timeline-item"><small>${pmEscapeHtml(item.status || 'pipeline')}</small><span>${pmEscapeHtml(item.title || item.public_id)} — ${pmEscapeHtml(item.summary || item.notes || '')}</span></div>`).join('') || '<div class="timeline-item"><small>pipelines</small><span>No pipelines returned.</span></div>';
    const stages = stateOverview.production_panel_plan?.stages || [];
    document.getElementById('panelPlanList').innerHTML = stages.map(stage => `<div class="timeline-item"><small>${pmEscapeHtml(stage.stage || 'stage')}</small><span>${pmEscapeHtml((stage.members || []).map(member => member.name).join(' · ') || 'No members planned')}</span></div>`).join('') || '<div class="timeline-item"><small>panel</small><span>No production panel plan yet.</span></div>';
    const counts = overview.counts || {};
    document.getElementById('runtimeSummary').innerHTML = `<div class="timeline-item"><small>mode</small><span>${pmEscapeHtml(overview.control_mode || 'observe')}</span></div><div class="timeline-item"><small>loaded</small><span>${pmEscapeHtml(String(counts.loaded || 0))}</span></div><div class="timeline-item"><small>catalog</small><span>${pmEscapeHtml(String(counts.catalog_total || 0))}</span></div><div class="timeline-item"><small>on disk</small><span>${pmEscapeHtml(String(counts.catalog_on_disk || 0))}</span></div>`;
  } catch (error) { pmShowToast(error.message); }
}
document.getElementById('refreshBtn').addEventListener('click', load); load();
