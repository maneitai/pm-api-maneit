const PM_API_BASE = window.PM_API_BASE || '/api';

function pmLooksLikeHtml(raw = '') {
  return /^\s*</.test(raw) && /<(?:!doctype|html|body)/i.test(raw);
}

function pmApiErrorMessage(response, data, raw = '') {
  if (data && typeof data === 'object') {
    if (data.detail) return data.detail;
    if (data.error) return data.error;
  }
  if (pmLooksLikeHtml(raw) && /Cloudflare Tunnel error|Error\s*1033|api\.maneit\.net/i.test(raw)) {
    return 'PM frontend could not reach pm-api through the Worker proxy. Check Cloudflare Worker BACKEND_ORIGIN and tunnel health.';
  }
  if (pmLooksLikeHtml(raw)) {
    return `Frontend received HTML from the API proxy instead of JSON (HTTP ${response.status}).`;
  }
  return response.statusText || 'Request failed';
}

async function pmApi(path, options = {}) {
  const config = { ...options };
  config.headers = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (config.body && typeof config.body !== 'string') {
    config.body = JSON.stringify(config.body);
  }
  const response = await fetch(`${PM_API_BASE}${path}`, config);
  const text = await response.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch (error) {
    data = { raw: text };
  }
  if (!response.ok) {
    throw new Error(pmApiErrorMessage(response, data, text));
  }
  if (pmLooksLikeHtml(text)) {
    throw new Error('PM API proxy returned HTML instead of JSON. Check Worker /api proxy wiring.');
  }
  return data;
}

function pmShowToast(message) {
  const toast = document.getElementById('toast');
  if (!toast) {
    return;
  }
  toast.textContent = message;
  toast.classList.add('is-visible');
  clearTimeout(pmShowToast.timer);
  pmShowToast.timer = setTimeout(() => toast.classList.remove('is-visible'), 1800);
}

function pmEscapeHtml(value = '') {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function pmTextToList(value = '') {
  return value
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
}

const calendarDays = [
  { day: 'Mon 9', events: ['Review'] },
  { day: 'Tue 10', events: ['Build'] },
  { day: 'Wed 11', events: ['Verifier'] },
  { day: 'Thu 12', events: ['Export'] },
  { day: 'Fri 13', events: ['Portal sync'] },
  { day: 'Sat 14', events: ['Today'] },
  { day: 'Sun 15', events: [] },
  { day: 'Mon 16', events: ['Agent team'] },
  { day: 'Tue 17', events: [] },
  { day: 'Wed 18', events: ['Lore pass'] },
  { day: 'Thu 19', events: ['State review'] },
  { day: 'Fri 20', events: [] },
  { day: 'Sat 21', events: [] },
  { day: 'Sun 22', events: ['Planning'] },
];

const modeExplanations = {
  single: {
    label: 'Single mode',
    promptHint: 'Ask one model to work through a prompt in a single lane.',
  },
  parallel: {
    label: 'Parallel mode',
    promptHint: 'Run the same prompt across multiple models to compare direction.',
  },
  discussion: {
    label: 'Discussion mode',
    promptHint: 'Use a lead lane with supporting models nested underneath.',
  },
};

const state = {
  threads: [],
  session: null,
  recentExports: [],
  tasks: [],
  settings: {},
  modelPool: [],
  modelCatalog: [],
  modelOverview: null,
  selectedPanel: { selected: [], active: [] },
  activeLeases: [],
  runtimeProfiles: [],
  panelPlan: null,
  runtimePlan: null,
  mode: 'discussion',
  models: [],
};

function statusTone(status = '') {
  switch (String(status).toLowerCase()) {
    case 'loaded':
    case 'active':
      return 'good';
    case 'starting':
    case 'activating':
      return 'warn';
    case 'failed':
    case 'error':
      return 'bad';
    default:
      return 'muted';
  }
}

function renderThreadCards(items = []) {
  if (!items.length) {
    return '<article class="card"><p class="muted">No chats yet.</p></article>';
  }
  return items.map(thread => `
    <article class="card thread-card ${thread.public_id === state.session?.public_id ? 'list-item--active' : ''}" data-thread="${pmEscapeHtml(thread.public_id)}">
      <div class="meta">
        <span>${thread.public_id}</span>
        <span>${thread.parent_session_public_id ? 'Branch' : (thread.pinned ? 'Pinned' : 'Recent')}</span>
      </div>
      <strong>${pmEscapeHtml(thread.title)}</strong>
      <small>${pmEscapeHtml(thread.excerpt || thread.summary || '')}</small>
    </article>
  `).join('');
}

function renderThreads() {
  const pinned = state.threads.filter(thread => thread.pinned);
  const history = state.threads.filter(thread => !thread.pinned);
  const pinnedContainer = document.getElementById('pinnedThreadList');
  const historyContainer = document.getElementById('historyThreadList');
  const legacyContainer = document.getElementById('threadList');
  if (pinnedContainer && historyContainer) {
    pinnedContainer.innerHTML = renderThreadCards(pinned.length ? pinned : state.threads.slice(0, 2));
    historyContainer.innerHTML = renderThreadCards(history);
    return;
  }
  if (legacyContainer) {
    legacyContainer.innerHTML = renderThreadCards(state.threads);
  }
}

function renderExports() {
  const exportList = document.getElementById('exportList');
  exportList.innerHTML = state.recentExports.slice(0, 5).map(item => `
    <article class="card">
      <div class="meta"><span>${pmEscapeHtml(item.target_portal)}</span><span>${pmEscapeHtml(item.time_label)}</span></div>
      <strong>${pmEscapeHtml(item.title)}</strong>
      <p class="muted">${pmEscapeHtml(item.export_type)} export ready for ${item.target_portal === 'LoreCore' ? 'LoreCore library' : 'Projects'}.</p>
    </article>
  `).join('');
}

function renderCalendar() {
  const grid = document.getElementById('calendarGrid');
  grid.innerHTML = calendarDays.map(day => `
    <article class="calendar-day">
      <strong>${day.day}</strong>
      <div class="stack stack--sm">
        ${day.events.length ? day.events.map(event => `<span class="event-pill">${event}</span>`).join('') : '<span class="soft">No block</span>'}
      </div>
    </article>
  `).join('');
}

function renderTasks() {
  const taskList = document.getElementById('taskList');
  taskList.innerHTML = state.tasks.map(task => `
    <article class="card task-card" data-status="${task.status}">
      <div class="meta"><span>${pmEscapeHtml(task.status)}</span><span>operator queue</span></div>
      <strong>${pmEscapeHtml(task.title)}</strong>
    </article>
  `).join('');
}

function renderModelOptions() {
  const modelOptions = document.getElementById('modelOptions');
  if (!modelOptions) return;
  if (!state.models.length) {
    modelOptions.innerHTML = '<p class="muted">No manual participants selected yet.</p>';
    return;
  }
  modelOptions.innerHTML = state.models.map(model => `
    <button type="button" class="model-toggle model-toggle--active" data-model="${pmEscapeHtml(model)}">
      <span>●</span>
      <span>${pmEscapeHtml(model)}</span>
      <span aria-hidden="true">×</span>
    </button>
  `).join('');
}

function renderSelectedPanel() {
  const container = document.getElementById('selectedPanelList');
  if (!container) return;
  const runtimePlan = state.runtimePlan?.runtime_plan || [];
  if (runtimePlan.length) {
    container.innerHTML = runtimePlan.map(item => {
      const assigned = item.assigned_model || {};
      const tone = item.status === 'unresolved' ? 'warn' : statusTone(assigned.runtime_state || 'loaded');
      return `
        <article class="card lane-card lane-card--${tone}">
          <div class="meta"><span>${pmEscapeHtml(assigned.family || 'manual')}</span><span>${pmEscapeHtml(item.status || item.resolution_kind || 'manual')}</span></div>
          <strong>${pmEscapeHtml(item.requested_model || assigned.name || assigned.alias || 'model')}</strong>
          <small>${pmEscapeHtml(assigned.alias ? `${assigned.alias} · ${assigned.local_endpoint || 'endpoint pending'}` : (item.notes || []).join(' · ') || 'Awaiting runtime resolution')}</small>
        </article>
      `;
    }).join('');
    return;
  }
  const items = state.models.map(name => state.modelCatalog.find(item => item.name === name || item.display_name === name || item.alias === name)).filter(Boolean);
  if (!items.length) {
    container.innerHTML = '<p class="muted">Choose models from the catalog to build a manual discussion roster.</p>';
    return;
  }
  container.innerHTML = items.map(item => `
    <article class="card lane-card lane-card--${statusTone(item.runtime_state || item.catalog_state || 'available')}">
      <div class="meta"><span>${pmEscapeHtml(item.family || 'other')}</span><span>${pmEscapeHtml(item.catalog_state || item.runtime_state || 'catalog')}</span></div>
      <strong>${pmEscapeHtml(item.display_name || item.name || item.alias || 'model')}</strong>
      <small>${pmEscapeHtml((item.roles || []).slice(0, 3).join(' · ') || 'general')}</small>
    </article>
  `).join('');
}

function renderCatalog() {
  const container = document.getElementById('modelCatalogList');
  if (!container) return;
  const items = state.modelCatalog || [];
  if (!items.length) {
    container.innerHTML = '<p class="muted">No catalog items discovered yet.</p>';
    return;
  }
  container.innerHTML = items.map(item => {
    const selected = state.models.includes(item.name) || state.models.includes(item.display_name) || state.models.includes(item.alias);
    let action = 'toggle';
    let actionLabel = selected ? 'Selected' : 'Add to panel';
    let disabled = false;
    let toneClass = selected ? 'button--primary' : '';
    if (!item.selectable && item.profile_exists && !item.materialized) {
      action = 'materialize';
      actionLabel = 'Materialize';
    } else if (!item.profile_exists && item.source === 'disk') {
      action = 'draft-profile';
      actionLabel = 'Draft profile';
      toneClass = 'button--ghost';
    } else if (!item.selectable) {
      action = 'noop';
      actionLabel = 'On disk';
      disabled = true;
      toneClass = 'button--ghost';
    }
    return `
      <article class="card catalog-card catalog-card--${statusTone(item.runtime_state || item.catalog_state || 'available')}">
        <div class="meta"><span>${pmEscapeHtml(item.family || 'other')}</span><span>${pmEscapeHtml(item.catalog_state || 'catalog')}</span></div>
        <strong>${pmEscapeHtml(item.display_name || item.name || item.alias || 'model')}</strong>
        <small>${pmEscapeHtml((item.roles || []).slice(0, 4).join(' · ') || 'general')}</small>
        <div class="button-row button-row--compact" style="margin-top:0.6rem;">
          <button type="button" class="button ${toneClass}" data-catalog-model="${pmEscapeHtml(item.name || item.display_name || item.alias)}" data-catalog-action="${pmEscapeHtml(action)}" ${disabled ? 'disabled' : ''}>${actionLabel}</button>
        </div>
        <p class="muted">${pmEscapeHtml(item.notes || item.endpoint || item.gguf_path || '')}</p>
      </article>
    `;
  }).join('');
}

function renderModeOptions() {
  document.querySelectorAll('#modeOptions .list-item').forEach(item => {
    const input = item.querySelector('input');
    item.classList.toggle('list-item--active', input.value === state.mode);
    input.checked = input.value === state.mode;
  });
  document.getElementById('modeLabel').textContent = modeExplanations[state.mode]?.label || 'Discussion mode';
}

function renderChat() {
  const chatStream = document.getElementById('chatStream');
  const messages = state.session?.messages || [];
  chatStream.innerHTML = messages.map(entry => {
    if (entry.type === 'user') {
      return `
        <article class="message message--user">
          <div class="message-head"><strong>${entry.author}</strong><span>${entry.time}</span></div>
          <div class="message__bubble">${pmEscapeHtml(entry.text)}</div>
        </article>
      `;
    }

    if (entry.mode === 'parallel') {
      return `
        <article class="message">
          <div class="message-head"><strong>Parallel responses</strong><span>${entry.time}</span></div>
          <div class="stack stack--sm">
            ${(entry.responses || []).map(response => `
              <section class="message__bubble">
                <div class="model-lane__header"><strong>${pmEscapeHtml(response.model)}</strong><span>Direct reply</span></div>
                <p class="muted">${pmEscapeHtml(response.text)}</p>
              </section>
            `).join('')}
          </div>
        </article>
      `;
    }

    if (entry.mode === 'discussion') {
      return `
        <article class="message">
          <div class="message-head"><strong>Discussion mode</strong><span>${entry.time}</span></div>
          <section class="message__bubble">
            <div class="model-lane">
              <div class="model-lane__header"><span>Lead lane</span><strong>${pmEscapeHtml(entry.leadModel)}</strong></div>
              <p>${pmEscapeHtml(entry.leadText)}</p>
              <div class="model-nest">
                ${(entry.support || []).map(item => `
                  <div class="model-commentary">
                    <div class="model-lane__header"><strong>${pmEscapeHtml(item.model)}</strong><span>supporting input</span></div>
                    <p class="muted">${pmEscapeHtml(item.text)}</p>
                  </div>
                `).join('')}
              </div>
            </div>
          </section>
        </article>
      `;
    }

    return `
      <article class="message">
        <div class="message-head"><strong>${pmEscapeHtml(entry.model)}</strong><span>${entry.time}</span></div>
        <div class="message__bubble">${pmEscapeHtml(entry.text)}</div>
      </article>
    `;
  }).join('');
  chatStream.scrollTop = chatStream.scrollHeight;
}

function renderActiveLanes() {
  const container = document.getElementById('activeLaneList');
  if (!container) return;
  const leases = state.activeLeases || [];
  if (!leases.length) {
    container.innerHTML = '<p class="muted">No active lanes yet. Run a prompt to lease models for this session.</p>';
    return;
  }
  container.innerHTML = leases.map(lease => {
    const model = lease.model || {};
    const role = lease.role || 'lane';
    const runtimeState = model.runtime_state || 'available';
    return `
      <article class="card lane-card lane-card--${statusTone(runtimeState)}">
        <div class="meta"><span>${pmEscapeHtml(role)}</span><span>${pmEscapeHtml(runtimeState)}</span></div>
        <strong>${pmEscapeHtml(model.name || lease.model_public_id || 'model')}</strong>
        <small>${pmEscapeHtml(model.local_endpoint || 'endpoint pending')}</small>
      </article>
    `;
  }).join('');
}

function renderPoolSummary() {
  const overview = state.modelOverview || { counts: {}, control_mode: 'observe' };
  const counts = overview.counts || {};
  const setText = (id, value) => {
    const node = document.getElementById(id);
    if (node) node.textContent = String(value ?? 0);
  };
  setText('poolControlMode', overview.control_mode || 'observe');
  setText('poolLoadedCount', counts.loaded || 0);
  setText('poolStartingCount', counts.starting || 0);
  setText('poolFailedCount', counts.failed || 0);
  setText('poolCatalogCount', counts.catalog_total || 0);
  setText('poolCatalogDiskCount', counts.catalog_on_disk || 0);
}

function syncSessionStatus() {
  if (!state.session) return;
  document.getElementById('sessionChatId').textContent = state.session.public_id;
  document.getElementById('sessionTask').textContent = state.tasks[0]?.title || 'Export architecture draft';
  document.getElementById('sessionProgress').style.width = `${Math.min(34 + (state.session.messages?.length || 0) * 6, 92)}%`;
}

async function loadRuntimePlan(sessionPublicId) {
  if (!sessionPublicId) {
    state.runtimePlan = null;
    return;
  }
  try {
    state.runtimePlan = await pmApi(`/chat-sessions/${sessionPublicId}/runtime-plan`);
  } catch (error) {
    state.runtimePlan = null;
  }
}

async function load(sessionPublicId = state.session?.public_id || "") {
  try {
    const query = sessionPublicId ? `?session_public_id=${encodeURIComponent(sessionPublicId)}` : '';
    const data = await pmApi('/home/summary' + query);
    state.threads = data.threads || [];
    state.session = data.session;
    state.recentExports = data.recent_exports || [];
    state.tasks = data.tasks || [];
    state.settings = data.settings || {};
    state.modelPool = data.model_pool || [];
    state.modelCatalog = data.model_catalog || [];
    state.modelOverview = data.model_pool_overview || { counts: {}, control_mode: 'observe', models: state.modelPool, catalog: state.modelCatalog };
    state.runtimeProfiles = data.runtime_profiles || [];
    state.panelPlan = data.panel_plan || null;
    state.selectedPanel = data.selected_panel || { selected: [], active: [] };
    state.activeLeases = data.active_leases || [];
    state.mode = state.session?.mode || state.settings.default_home_mode || 'discussion';
    await loadRuntimePlan(state.session?.public_id);
    state.models = state.session?.selected_models?.length ? state.session.selected_models : (state.settings.default_models || []);
    if (!state.models.length && state.modelPool.length) {
      state.models = [state.modelPool[0].name];
    }
    renderThreads();
    renderExports();
    renderCalendar();
    renderTasks();
    renderModelOptions();
    renderModeOptions();
    renderSelectedPanel();
    renderCatalog();
    renderChat();
    renderActiveLanes();
    renderPoolSummary();
    syncSessionStatus();
  } catch (error) {
    pmShowToast(error.message);
  }
}

async function createThread(branch = false) {
  try {
    const created = await pmApi('/chat-sessions', {
      method: 'POST',
      body: {
        surface: 'home',
        title: branch && state.session ? `${state.session.title} branch` : 'New operator thread',
        summary: branch ? 'Branched from current operator thread.' : 'Operator chat thread',
        mode: state.mode,
        selected_models: state.models,
        clone_from_public_id: branch ? state.session?.public_id : null,
      },
    });
    await load(created.public_id);
    pmShowToast(branch ? 'Thread branched' : 'New thread created');
  } catch (error) {
    pmShowToast(error.message);
  }
}

async function sendPrompt() {
  const promptInput = document.getElementById('promptInput');
  const text = promptInput.value.trim();
  if (!text) {
    pmShowToast(modeExplanations[state.mode]?.promptHint || 'Capture a prompt first');
    return;
  }
  try {
    await pmApi(`/home/sessions/${state.session?.public_id || 'chat-home-91'}/messages`, {
      method: 'POST',
      body: {
        prompt: text,
        mode: state.mode,
        selected_models: state.models,
      },
    });
    promptInput.value = '';
    await load();
    pmShowToast('Prompt processed');
  } catch (error) {
    pmShowToast(error.message);
  }
}

async function exportRecord() {
  const title = document.getElementById('projectTitle').value.trim() || 'Untitled export';
  const productionType = document.getElementById('projectType').value;
  const targetPortal = document.getElementById('projectPortal').value;
  const quickCapture = document.getElementById('quickCapture').value.trim();

  try {
    const result = await pmApi('/home/exports', {
      method: 'POST',
      body: {
        title,
        production_type: productionType,
        target_portal: targetPortal,
        quick_capture: quickCapture,
        session_public_id: state.session?.public_id || 'chat-home-91',
        mode: state.mode,
      },
    });
    await load();
    pmShowToast(result.destination_type === 'lore_book'
      ? `Exported "${title}" to LoreCore library`
      : `Exported "${title}" to Projects`);
  } catch (error) {
    pmShowToast(error.message);
  }
}

async function addTask() {
  const quickCapture = document.getElementById('quickCapture').value.trim();
  if (!quickCapture) {
    pmShowToast('Capture an idea first');
    return;
  }
  try {
    await pmApi('/home/tasks', {
      method: 'POST',
      body: { title: quickCapture, status: 'queued', note: 'Operator queue' },
    });
    document.getElementById('quickCapture').value = '';
    await load();
    pmShowToast('Captured to task queue');
  } catch (error) {
    pmShowToast(error.message);
  }
}

async function draftProfile(modelName) {
  try {
    await pmApi('/model-catalog/runtime-profiles/ensure', {
      method: 'POST',
      body: { aliases: [modelName], overwrite: false, include_runtime: false },
    });
    await load();
    pmShowToast('Runtime profile drafted');
  } catch (error) {
    pmShowToast(error.message);
  }
}

async function materializeProfile(modelName) {
  try {
    await pmApi('/model-catalog/runtime-profiles/materialize', {
      method: 'POST',
      body: { aliases: [modelName], overwrite: false },
    });
    await load();
    pmShowToast('Runtime materialized');
  } catch (error) {
    pmShowToast(error.message);
  }
}

async function syncPool() {
  try {
    await pmApi('/model-pool/sync', { method: 'POST' });
    await load();
    pmShowToast('Model pool synced');
  } catch (error) {
    pmShowToast(error.message);
  }
}

async function releaseLanes() {
  if (!state.session?.public_id) {
    pmShowToast('No active session');
    return;
  }
  try {
    await pmApi('/model-pool/release-session', {
      method: 'POST',
      body: {
        surface: 'home',
        session_public_id: state.session.public_id,
        reason: 'manual-release',
      },
    });
    await load();
    pmShowToast('Session lanes released');
  } catch (error) {
    pmShowToast(error.message);
  }
}

function attachEvents() {
  document.getElementById('seedPromptBtn').addEventListener('click', () => {
    document.getElementById('promptInput').value = 'Use Home as the operator hub. Keep the center lane primary. Define Projects as the production database. Keep Pipelines and Agent Factory separate. Build production portals as focused execution workspaces. Make LoreCore its own creative writing library.';
    pmShowToast('Architecture prompt inserted');
  });

  document.getElementById('clearChatBtn').addEventListener('click', async () => {
    document.getElementById('promptInput').value = '';
    await load();
    pmShowToast('Session reloaded');
  });

  document.getElementById('newThreadBtn').addEventListener('click', () => createThread(false));
  document.getElementById('branchThreadBtn').addEventListener('click', () => createThread(true));
  document.getElementById('threadList').addEventListener('click', (event) => {
    const card = event.target.closest('[data-thread]');
    if (!card) return;
    load(card.dataset.thread);
  });

  document.getElementById('sendPromptBtn').addEventListener('click', sendPrompt);
  document.getElementById('exportProjectBtn').addEventListener('click', exportRecord);
  document.getElementById('addTaskBtn').addEventListener('click', addTask);
  document.getElementById('syncPoolBtn').addEventListener('click', syncPool);
  document.getElementById('releaseLanesBtn').addEventListener('click', releaseLanes);

  document.getElementById('modeOptions').addEventListener('change', (event) => {
    if (event.target.name !== 'mode') return;
    state.mode = event.target.value;
    renderModeOptions();
  });

  document.getElementById('modelOptions').addEventListener('click', (event) => {
    const button = event.target.closest('[data-model]');
    if (!button) return;
    const model = button.dataset.model;
    state.models = state.models.filter(item => item !== model);
    renderModelOptions();
    renderSelectedPanel();
    renderCatalog();
  });

  document.getElementById('modelCatalogList').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-catalog-model]');
    if (!button || button.disabled) return;
    const model = button.dataset.catalogModel;
    const action = button.dataset.catalogAction || 'toggle';
    if (action === 'draft-profile') {
      await draftProfile(model);
      return;
    }
    if (action === 'materialize') {
      await materializeProfile(model);
      return;
    }
    if (action === 'noop') {
      return;
    }
    if (state.models.includes(model)) {
      state.models = state.models.filter(item => item !== model);
    } else {
      state.models = [...state.models, model];
    }
    renderModelOptions();
    renderSelectedPanel();
    renderCatalog();
  });
}

attachEvents();
load();
