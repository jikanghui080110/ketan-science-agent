// 科探 · 小学科学互动学习智能体 —— 前端主控制器（原生 ES Modules，无构建步骤）。
import { api } from './api.js';
import {
  esc,
  uid,
  formatLocalTime,
  truncate,
  toast,
  openModal,
  closeModal,
  confirmDialog,
  loadProgress,
  saveProgress,
} from './utils.js';
import { mountActivity } from './widgets.js';
import { QuestionsSection } from './questions.js';
import { TeacherPanel } from './teacher.js';

const state = {
  health: null,
  samples: [],
  packs: [],
  view: 'home',
  draft: null,
  uploading: false,
  generating: false,
  pack: null,
  runtime: null,
};

const STATUS_LABEL = {
  pending: '待教师审核',
  approved: '已审核通过',
  needs_revision: '需要修改',
};

const LOADING_TIPS = [
  '正在梳理材料中的核心概念与关键数据…',
  '正在设计贴近生活的情境案例…',
  '正在搭建可以动手操作的互动实验…',
  '正在编写分层思考题与评分要点…',
  '正在检查题目、选项与互动分支…',
];

let loadingTimer = null;
let loadingTipTimer = null;
let loadingStart = 0;

// ============================================================================
// 启动与路由
// ============================================================================
async function init() {
  setupPwaInstall();
  document.getElementById('brand-home').addEventListener('click', () => {
    if (state.view !== 'home') goHome();
  });
  const settingsBtn = document.getElementById('btn-llm-settings');
  if (settingsBtn) settingsBtn.addEventListener('click', () => openLlmSettings());
  const badge = document.getElementById('mode-badge');
  if (badge) {
    badge.addEventListener('click', () => openLlmSettings());
    badge.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openLlmSettings();
      }
    });
  }
  window.addEventListener('popstate', () => {
    routeFromHash();
  });
  await refreshHealth();
  registerServiceWorker();
  await Promise.all([loadSamples(), loadPacks()]);
  await routeFromHash();
}

async function refreshHealth() {
  const badge = document.getElementById('mode-badge');
  const settingsBtn = document.getElementById('btn-llm-settings');
  const installBtn = document.getElementById('btn-install-pwa');
  try {
    const health = await api.health();
    state.health = health;
    const shareMode = Boolean(health.share_mode);
    const llmDemo = Boolean(health.llm_demo);
    if (settingsBtn) settingsBtn.hidden = shareMode && !llmDemo;
    if (installBtn && shareMode) installBtn.hidden = true;
    if (llmDemo) {
      badge.setAttribute('role', 'button');
      badge.tabIndex = 0;
      if (health.llm && health.llm.configured) {
        badge.className = 'mode-badge llm';
        // 手机窄屏放不下太长的徽标：去掉“（模拟）”后缀，横幅与弹窗里仍有完整说明
        badge.textContent = `大模型已连接 · ${String(health.llm.model || '').replace(/（模拟）$/, '')}`;
        badge.title = '效果演示：模拟已接入外部大模型（不会联网）；点击可修改或断开模拟接入。';
      } else {
        badge.className = 'mode-badge demo';
        badge.textContent = '离线演示模式 · 未接入大模型';
        badge.title = '效果演示：点击这里模拟填写 API Key 接入大模型。';
      }
    } else if (shareMode) {
      badge.removeAttribute('role');
      badge.removeAttribute('tabindex');
      badge.className = 'mode-badge demo';
      badge.textContent = '单文件分享版 · 离线演示';
      badge.title = '这是可直接转发微信的单文件演示版：内置 5 个主题蓝图的离线生成、互动、批改与教师审核；照片 OCR、PDF/Word 识别与任意主题生成需在电脑上运行完整版。';
    } else if (health.llm && health.llm.configured) {
      badge.setAttribute('role', 'button');
      badge.tabIndex = 0;
      badge.className = 'mode-badge llm';
      badge.textContent = `大模型已连接 · ${health.llm.model}`;
      badge.title = `已接入 ${health.llm.provider} 大模型：${health.llm.model}。点击可修改或断开接入。`;
    } else {
      badge.setAttribute('role', 'button');
      badge.tabIndex = 0;
      badge.className = 'mode-badge demo';
      badge.textContent = '离线演示模式 · 未配置 API Key';
      badge.title = '当前由离线演示生成器生成学习包；点击这里或右上角“接入大模型”填写 API Key 后立即生效。';
    }
  } catch (err) {
    state.health = null;
    if (settingsBtn) settingsBtn.hidden = true;
    if (installBtn) installBtn.hidden = true;
    badge.className = 'mode-badge';
    badge.textContent = '服务连接异常';
    badge.title = err.message || '';
  }
}

function llmConfigured() {
  return Boolean(state.health && state.health.llm && state.health.llm.configured);
}

async function loadSamples() {
  try {
    const data = await api.samples();
    state.samples = data.samples || [];
  } catch (err) {
    state.samples = [];
  }
}

async function loadPacks() {
  try {
    const data = await api.listPacks();
    state.packs = data.packs || [];
  } catch (err) {
    state.packs = state.packs || [];
  }
}

async function routeFromHash() {
  const hash = window.location.hash || '#home';
  if (hash.startsWith('#pack/')) {
    const id = decodeURIComponent(hash.slice('#pack/'.length));
    if (state.view === 'pack' && state.pack && state.pack.id === id) return;
    await openPack(id, { push: false });
    return;
  }
  if (hash === '#draft' && state.draft) {
    renderDraft();
    showView('draft');
    return;
  }
  renderHome();
  showView('home');
}

function showView(name) {
  state.view = name;
  ['home', 'draft', 'pack'].forEach((v) => {
    const el = document.getElementById(`view-${v}`);
    if (el) el.hidden = v !== name;
  });
}

async function goHome({ push = true } = {}) {
  try {
    await loadPacks();
  } catch {
    /* 忽略刷新失败，使用已有列表 */
  }
  renderHome();
  showView('home');
  if (push) window.history.pushState(null, '', '#home');
  window.scrollTo({ top: 0, behavior: 'auto' });
}

function gotoDraft({ push = true } = {}) {
  if (!state.draft) {
    goHome();
    return;
  }
  renderDraft();
  showView('draft');
  if (push) window.history.pushState(null, '', '#draft');
  window.scrollTo({ top: 0, behavior: 'auto' });
}

// ============================================================================
// 加载遮罩
// ============================================================================
function showLoading({ title = '正在生成学习包…', desc = '正在分析材料，设计案例、互动和分层问题。', tips = true } = {}) {
  const overlay = document.getElementById('loading-overlay');
  document.getElementById('loading-title').textContent = title;
  document.getElementById('loading-desc').textContent = desc;
  const tipEl = document.getElementById('loading-tip');
  const elapsedEl = document.getElementById('loading-elapsed');
  tipEl.textContent = tips ? LOADING_TIPS[0] : '';
  tipEl.hidden = !tips;
  elapsedEl.textContent = '';
  overlay.hidden = false;
  loadingStart = Date.now();
  if (loadingTimer) window.clearInterval(loadingTimer);
  if (loadingTipTimer) window.clearInterval(loadingTipTimer);
  loadingTimer = window.setInterval(() => {
    const sec = Math.floor((Date.now() - loadingStart) / 1000);
    elapsedEl.textContent = sec >= 3 ? `已用时 ${sec} 秒。${llmConfigured() ? '大模型生成通常需要 20—90 秒，请稍候。' : ''}` : '';
  }, 1000);
  if (tips) {
    let idx = 0;
    loadingTipTimer = window.setInterval(() => {
      idx = (idx + 1) % LOADING_TIPS.length;
      tipEl.textContent = LOADING_TIPS[idx];
    }, 3800);
  }
}

function hideLoading() {
  document.getElementById('loading-overlay').hidden = true;
  if (loadingTimer) window.clearInterval(loadingTimer);
  if (loadingTipTimer) window.clearInterval(loadingTipTimer);
  loadingTimer = null;
  loadingTipTimer = null;
}

function showErrorModal(title, messageHtml) {
  openModal(
    `
    <div class="modal-head">
      <div>
        <h2 class="modal-title">${esc(title)}</h2>
      </div>
      <button type="button" class="modal-close" data-modal-close aria-label="关闭">×</button>
    </div>
    <div class="modal-text">${messageHtml}</div>
    <div class="modal-actions"><button type="button" class="btn btn-primary" data-modal-close>知道了</button></div>`,
    {},
  );
}

function errorMessageHtml(message) {
  const share = Boolean(state.health && state.health.share_mode);
  const text = String(message || '');
  let tail;
  if (text.includes('不属于小学科学课堂内容')) {
    tail = '你的材料草稿不会丢失。请换成小学科学教材或相关文字后重试；本工具只用于小学科学课程的学习。';
  } else if (share) {
    tail = '你的材料草稿不会丢失。可以调整文字内容或在“学习侧重点”里填写主题后重试；如果主题不在分享版内置的 5 个示范主题内，请在电脑上运行完整版体验通用生成与大模型生成。';
  } else {
    tail = '你的材料草稿不会丢失。可以重试、检查 <code>.env</code> 中的大模型配置，或在生成选项里改用“离线演示生成器”。';
  }
  return `<p>${esc(message || '发生了未知错误，请稍后重试。')}</p>
    <p style="margin-top:10px">${tail}</p>`;
}

// ============================================================================
// 首页
// ============================================================================
function renderHome() {
  const home = document.getElementById('view-home');
  const llm = llmConfigured();
  const model = state.health?.llm?.model || '';
  const share = Boolean(state.health && state.health.share_mode);
  const llmDemo = Boolean(state.health && state.health.llm_demo);
  const modeBanner = llmDemo
    ? (llm
        ? `<div class="callout callout-green mode-banner"><strong>🤖 大模型已连接（效果演示 · 模拟）：</strong>当前使用 <code>${esc(model)}</code>。本文件内“大模型生成 / 大模型批改”均为内置模拟响应，<strong>不会联网、不需要真实 API Key</strong>。体验顺序：点下方示范材料 → 生成学习包（会显示大模型生成中）→ 做一道开放题看“大模型批改”；粘贴带“游戏攻略”等无关文字可看课堂守门拒绝效果。<button type="button" class="btn btn-secondary btn-sm" data-action="open-llm-settings">⚙️ 更换 / 断开模型</button></div>`
        : `<div class="callout callout-info mode-banner"><strong>🧪 离线演示模式（效果演示 · 模拟）：</strong>点右侧按钮可模拟填写 API Key 并接入大模型，查看接入后的界面与效果。<button type="button" class="btn btn-primary btn-sm" data-action="open-llm-settings">⚙️ 接入大模型（模拟）</button></div>`)
    : share
    ? `<div class="callout callout-info mode-banner"><strong>📦 单文件分享版（离线演示，可直接转发查看）：</strong>内置 5 个小学科学主题示范材料，点开即可体验“生成学习包 → 互动实验 → 分层练习与追问批改 → 教师审核修改”；粘贴文字或上传 TXT 且内容属于这 5 个主题时也能生成。照片 OCR、PDF/Word 识别、其他主题的通用生成与真实大模型生成，需要在电脑上运行完整版体验。</div>`
    : llm
      ? `<div class="callout callout-green mode-banner"><strong>🤖 大模型已连接：</strong>当前使用 <code>${esc(model)}</code>。上传任意小学科学材料后，将由大模型生成专属案例、互动和分层问题；生成前也可以选择“离线演示生成器”作为备用。<button type="button" class="btn btn-secondary btn-sm" data-action="open-llm-settings">⚙️ 更换 / 断开模型</button></div>`
      : `<div class="callout callout-info mode-banner"><strong>🧪 当前为离线演示模式（无需 API Key）：</strong>内置 5 个小学科学主题蓝图 + 通用抽取生成器，可完整体验“上传识别 → 生成学习包 → 互动探究 → 追问批改”。填上你的 API Key，即可接入国内主流大模型（DeepSeek / 通义千问 / 豆包 / Kimi / 智谱等）并在生成、批改时自动带上内置提示词。<button type="button" class="btn btn-primary btn-sm" data-action="open-llm-settings">⚙️ 接入大模型（填 API Key）</button></div>`;

  const dropzoneSmall = share
    ? '分享版支持 TXT / MD 文本文件（内容需属于 5 个示范主题之一）<br>照片、PDF、Word 识别请在电脑上运行完整版；推荐直接点选右侧示范材料或“直接粘贴文字”'
    : '支持 JPG / PNG / WebP / HEIC 照片、PDF、Word(docx)、TXT / MD<br>可一次选多个文件或连续多张课本照片，每个文件识别为一页';
  const fileAccept = share
    ? '.txt,.md,text/plain'
    : '.jpg,.jpeg,.png,.webp,.bmp,.heic,.heif,.tif,.tiff,.pdf,.docx,.txt,.md,image/*,application/pdf';
  const uploadNotes = share
    ? '📌 分享版小提示：先点右侧 5 份示范材料最快；也可以点“直接粘贴文字”，粘贴与 5 个主题相关的小学科学内容（如营养、生长发育、水循环、光合作用、光的传播）来生成学习包。生成、批改、统计都在本机浏览器里离线完成，不上传任何数据。'
    : '📌 小提示：整本教材建议先选某一课或某几页生成；内容密集的表格照片识别可能需要 10—30 秒，请耐心等待。识别后你会进入“确认材料”页面，可以勾选本次要用的页面、调整顺序、修改识别文字。未接入大模型时照片在本机通过 OCR 识别；接入大模型后，上传照片或扫描页会优先由识图模型转写成文字（失败自动回退本机 OCR），生成阶段再把所选文字发送给模型服务。';

  const tones = ['green', 'orange', 'blue', 'yellow', 'purple'];
  const samplesHtml = state.samples.length
    ? state.samples.map((s, idx) => `
      <button type="button" class="sample-card ${idx === 0 ? 'wide' : ''}" data-sample-id="${esc(s.id)}" data-tone="${tones[idx % tones.length]}">
        <span class="sample-icon" aria-hidden="true">${esc(s.icon || '🔬')}</span>
        <span class="sample-body">
          <span class="sample-title">${esc(s.title)}</span>
          <span class="sample-meta">${esc(s.subtitle || `${s.topic} · ${s.grade}`)} · ${Number(s.page_count || 0)} 页</span>
          <span class="sample-desc">${esc(s.description || '')}</span>
          <span class="sample-cta">用这份范例 →</span>
        </span>
      </button>`).join('')
    : '<div class="empty-state">示范材料加载中…如果长时间没有出现，请刷新页面。</div>';

  const packsHtml = state.packs.length
    ? state.packs.map((p) => `
      <article class="pack-card">
        <div class="pack-card-top">
          <div class="pack-card-icon" aria-hidden="true">${esc(p.icon || '🔬')}</div>
          <div style="min-width:0">
            <div class="pack-card-title">${esc(p.title)}</div>
            <div class="pack-card-sub">${esc(p.subtitle || p.topic || '')}</div>
          </div>
        </div>
        <div class="pack-card-meta">
          <span class="chip">${esc(p.grade || '')}</span>
          <span class="chip">${esc(String(p.duration || 25))} 分钟</span>
          <span class="chip ${p.generated_by === 'llm' ? 'chip-green' : 'chip-blue'}">${p.generated_by === 'llm' ? '大模型生成' : '离线演示生成'}</span>
          <span class="chip ${p.review_status === 'approved' ? 'chip-green' : 'chip-yellow'}">${esc(STATUS_LABEL[p.review_status] || '待教师审核')}</span>
        </div>
        <div class="pack-card-foot">
          <span class="pack-card-date">${esc(formatLocalTime(p.updated_at))}</span>
          <span class="inline-row" style="gap:4px">
            <button type="button" class="btn btn-ghost btn-sm" data-delete-pack="${esc(p.id)}">删除</button>
            <button type="button" class="btn btn-primary btn-sm" data-open-pack="${esc(p.id)}">继续学习 →</button>
          </span>
        </div>
      </article>`).join('')
    : '<div class="empty-state"><strong>还没有学习包</strong>点选上方的示范材料，或上传一份课本照片 / PDF / 文字，生成你的第一个互动学习包。</div>';

  const resumeBanner = state.draft
    ? `<div class="callout callout-green inline-row" style="justify-content:space-between;margin-bottom:18px">
        <span>📝 你有一份材料草稿：<strong>${esc(state.draft.title)}</strong>（${state.draft.pages.length} 页），可以继续编辑并重新生成。</span>
        <span class="inline-row" style="gap:6px">
          <button type="button" class="btn btn-secondary btn-sm" data-action="resume-draft">继续编辑</button>
          <button type="button" class="btn btn-ghost btn-sm" data-action="discard-draft">丢弃草稿</button>
        </span>
      </div>`
    : '';

  home.innerHTML = `
    <div class="container">
      <section class="hero">
        <div class="hero-copy">
          <span class="eyebrow">小学科学 · 1—6 年级通用</span>
          <h1>把一页课本，<br>变成一场<em>探究</em>。</h1>
          <p class="hero-lead">${share
            ? '选择示范材料、粘贴一段文字或上传 TXT，智能体自动生成一份互动学习包：有生活案例、能动手的互动实验、分层思考题，还会根据你的回答继续追问、逐点批改。'
            : '上传课本照片、PDF 或一段文字，智能体自动识别并生成一份互动学习包：有生活案例、能动手的互动实验、分层思考题，还会根据你的回答继续追问、逐点批改。'}</p>
          <div class="hero-points">
            ${share
              ? `<span class="hero-point">📦 单文件离线演示</span>
            <span class="hero-point">🧩 5 种互动玩法</span>
            <span class="hero-point">💬 苏格拉底式追问</span>
            <span class="hero-point">📝 开放题评分点批改</span>
            <span class="hero-point">🧑‍🏫 教师审核修改</span>`
              : `<span class="hero-point">📷 照片 OCR 识别</span>
            <span class="hero-point">🧩 5 种互动玩法</span>
            <span class="hero-point">💬 苏格拉底式追问</span>
            <span class="hero-point">📝 开放题评分点批改</span>
            <span class="hero-point">🧑‍🏫 教师审核修改</span>`}
          </div>
        </div>
        <aside class="hero-steps" aria-label="使用流程">
          <h2>四步生成，一次完整学习</h2>
          <p>不是把课本文字搬上网，而是让学生真正动脑、动手、动口。</p>
          <div class="step-mini"><span class="step-mini-num">1</span><div><strong>${share ? '选择材料' : '上传材料'}</strong><span>${share ? '选择示范材料、粘贴文字或上传 TXT，按页校对' : '照片、PDF、Word 或粘贴文字，按页识别与校对'}</span></div></div>
          <div class="step-mini"><span class="step-mini-num">2</span><div><strong>智能体生成</strong><span>自动判断主题与年级，生成目标、案例、互动与分层问题</span></div></div>
          <div class="step-mini"><span class="step-mini-num">3</span><div><strong>互动探究</strong><span>分类、拖滑块、排顺序、分支对话、证据辨析</span></div></div>
          <div class="step-mini"><span class="step-mini-num">4</span><div><strong>作答与追问</strong><span>开放题按评分点批改，答不到就追问，答对了再追一步</span></div></div>
        </aside>
      </section>

      ${modeBanner}
      ${resumeBanner}

      <section class="workspace-grid" aria-label="创建学习包">
        <div class="panel upload-panel">
          <div class="panel-head">
            <div>
              <span class="eyebrow">上传材料</span>
              <h2 class="panel-title">${share ? '从示范材料、TXT 或粘贴文字开始' : '从课本照片、PDF 或文字开始'}</h2>
              <p class="panel-sub">${share ? '分享版可离线使用；照片、PDF、Word 识别与任意主题生成请在电脑上运行完整版。' : '任意小学科学内容都可以，不限于膳食健康。'}</p>
            </div>
          </div>
          <div class="dropzone" id="dropzone" role="button" tabindex="0" aria-label="点击选择文件，或将文件拖到这里">
            <div class="dropzone-icon" aria-hidden="true">📤</div>
            <strong>点击选择文件，或把文件拖到这里</strong>
            <small>${dropzoneSmall}</small>
          </div>
          <input type="file" id="file-input" multiple hidden
            accept="${fileAccept}">
          <div class="inline-row">
            <button type="button" class="btn btn-secondary" id="btn-paste">✍️ 直接粘贴文字</button>
            <span class="small muted">没有现成材料？也可以直接粘贴一段课本文字。</span>
          </div>
          <div id="upload-progress" class="upload-progress" hidden></div>
          <div class="upload-notes">${uploadNotes}</div>
        </div>

        <div class="panel samples-panel">
          <div class="panel-head">
            <div>
              <span class="eyebrow">没有材料？先试用范例</span>
              <h2 class="panel-title">内置示范材料</h2>
              <p class="panel-sub">前两份来自你提供的教材照片，其余为普通文本范例，覆盖不同小学科学领域。</p>
            </div>
          </div>
          <div class="sample-grid">${samplesHtml}</div>
        </div>
      </section>

      <section class="library-block" aria-label="最近生成的学习包">
        <div class="block-head">
          <div>
            <h2>最近生成的学习包</h2>
            <p>保存在本机的学习包，点击继续学习。</p>
          </div>
        </div>
        <div class="library-grid">${packsHtml}</div>
      </section>
    </div>`;

  bindHome(home);
}

function bindHome(home) {
  const dropzone = home.querySelector('#dropzone');
  const fileInput = home.querySelector('#file-input');
  if (dropzone && fileInput) {
    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fileInput.click();
      }
    });
    fileInput.addEventListener('change', () => {
      const files = Array.from(fileInput.files || []);
      fileInput.value = '';
      if (files.length) handleFiles(files);
    });
    ['dragenter', 'dragover'].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.add('dragover');
      });
    });
    ['dragleave', 'dragend'].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropzone.classList.remove('dragover');
      });
    });
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropzone.classList.remove('dragover');
      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length) handleFiles(files);
    });
  }

  const pasteBtn = home.querySelector('#btn-paste');
  if (pasteBtn) pasteBtn.addEventListener('click', () => openPasteModal('new'));

  home.querySelectorAll('[data-action="open-llm-settings"]').forEach((btn) => {
    btn.addEventListener('click', () => openLlmSettings());
  });

  home.querySelectorAll('[data-sample-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      btn.disabled = true;
      const cta = btn.querySelector('.sample-cta');
      const oldCta = cta ? cta.textContent : '';
      if (cta) cta.textContent = '正在载入识别结果…';
      try {
        await loadSample(btn.dataset.sampleId);
      } catch (err) {
        toast(err.message || '示范材料载入失败。', 'error');
        btn.disabled = false;
        if (cta) cta.textContent = oldCta;
      }
    });
  });

  home.querySelectorAll('[data-open-pack]').forEach((btn) => {
    btn.addEventListener('click', () => openPack(btn.dataset.openPack));
  });
  home.querySelectorAll('[data-delete-pack]').forEach((btn) => {
    btn.addEventListener('click', () => deletePackFromHome(btn.dataset.deletePack));
  });

  const resumeBtn = home.querySelector('[data-action="resume-draft"]');
  if (resumeBtn) resumeBtn.addEventListener('click', () => gotoDraft());
  const discardBtn = home.querySelector('[data-action="discard-draft"]');
  if (discardBtn) {
    discardBtn.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: '丢弃这份草稿？',
        message: '丢弃后，已识别但尚未生成学习包的材料页将不会保留（已生成的学习包不受影响）。',
        confirmText: '丢弃草稿',
        danger: true,
      });
      if (ok) {
        state.draft = null;
        renderHome();
        toast('草稿已丢弃。');
      }
    });
  }
}

// ============================================================================
// 上传、粘贴、示范材料
// ============================================================================
function fileStem(name) {
  return String(name || '').replace(/\.[^.]+$/, '');
}

function suggestDraftTitle(pages, fallback = '') {
  const first = (pages || []).find((p) => String(p.title || '').trim());
  const candidate = first ? String(first.title).trim() : '';
  if (candidate && candidate.length <= 30 && !/^微信图片/.test(candidate) && !/^[0-9a-f]{8,}/i.test(candidate)) return candidate;
  return fallback || '我的小学科学材料';
}

async function handleFiles(files) {
  if (state.uploading) {
    toast('文件还在识别中，请稍候…');
    return;
  }
  const list = files.filter((f) => f && f.size > 0);
  if (!list.length) {
    toast('没有可读取的文件。', 'error');
    return;
  }
  state.uploading = true;
  const progress = document.getElementById('upload-progress');
  if (!progress) {
    state.uploading = false;
    return;
  }
  progress.hidden = false;
  progress.innerHTML = '';
  const results = [];
  let failed = 0;
  for (let i = 0; i < list.length; i += 1) {
    const file = list[i];
    const row = document.createElement('div');
    row.className = 'up-row';
    row.innerHTML = `<span class="mini-spinner" aria-hidden="true"></span><span>正在识别 ${esc(file.name)}（${i + 1}/${list.length}）…</span>`;
    progress.appendChild(row);
    try {
      const res = await api.uploadFile(file);
      results.push(res);
      const count = (res.pages || []).length;
      const warns = (res.warnings || []).length;
      row.className = 'up-row done';
      row.innerHTML = `<span>✓</span><span>${esc(file.name)} · 识别到 ${count} 页${warns ? `（${warns} 条提醒）` : ''}</span>`;
    } catch (err) {
      failed += 1;
      row.className = 'up-row error';
      row.innerHTML = `<span>✗</span><span>${esc(file.name)}：${esc(err.message || '识别失败')}</span>`;
    }
  }
  state.uploading = false;
  if (!results.length) {
    toast('没有成功解析的文件，请查看上传区的错误提示。', 'error', 5000);
    return;
  }
  const pages = results.flatMap((r) => (r.pages || []).map((p) => ({ ...p, selected: true })));
  if (!pages.length) {
    toast('文件里没有可用的页面，请换一个文件试试。', 'error');
    return;
  }
  const warnings = results.flatMap((r) => r.warnings || []);
  const first = list[0];
  const fallback = fileStem(first.name);
  const sourceTypes = [...new Set(results.map((r) => r.source_type).filter(Boolean))];
  state.draft = {
    title: suggestDraftTitle(pages, fallback),
    source_type: sourceTypes.length === 1 ? sourceTypes[0] : 'mixed',
    pages,
    warnings,
    from: 'upload',
  };
  if (failed) toast(`有 ${failed} 个文件没有解析成功，其余 ${results.length} 个已加入材料。`, '', 4200);
  gotoDraft();
}

async function loadSample(sampleId) {
  const sample = await api.sample(sampleId);
  const pages = (sample.pages || []).map((p) => ({
    ...p,
    id: p.id || uid('page'),
    selected: true,
    low_confidence_lines: p.low_confidence_lines || [],
    warnings: p.warnings || [],
  }));
  state.draft = {
    title: sample.title || '示范材料',
    source_type: sample.source_type || 'sample',
    pages,
    warnings: sample.warnings || [],
    from: 'sample',
    sample_id: sample.id,
    sample_icon: sample.icon,
    sample_topic: sample.topic,
  };
  gotoDraft();
}

function openPasteModal(mode = 'new') {
  const isAppend = mode === 'append';
  const draft = state.draft;
  openModal(
    `
    <div class="modal-head">
      <div>
        <h2 class="modal-title">${isAppend ? '粘贴补充页' : '直接粘贴课本文字'}</h2>
        <p class="modal-sub">${isAppend ? '会作为新的一页加入当前材料，可继续勾选、调整顺序或修改文字。' : '适合把电子课本、教案或自己整理的文字直接变成学习包。'}</p>
      </div>
      <button type="button" class="modal-close" data-modal-close aria-label="关闭">×</button>
    </div>
    <div class="modal-body">
      <div class="field">
        <label for="paste-title">${isAppend ? '这一页的标题（可选）' : '材料标题（可选）'}</label>
        <input type="text" id="paste-title" placeholder="${isAppend ? '例如：拓展阅读 · 水循环' : '例如：水循环 / 光的折射 / 食物中的营养'}">
      </div>
      <div class="field">
        <label for="paste-text">文字内容 <span class="muted">（必填）</span></label>
        <textarea id="paste-text" class="page-textarea" style="min-height:220px" placeholder="把课本上的文字粘贴到这里。保留“聚焦 / 探索 / 资料 / 研讨 / 拓展”等小标题，智能体更容易识别材料结构。&#10;&#10;例如：&#10;水循环&#10;水受热会变成水蒸气，这种从液态变成气态的过程叫蒸发。……"></textarea>
      </div>
      <p class="paste-example">支持任意小学科学主题：物质科学、生命科学、地球与宇宙科学、技术与工程。段落可以多页时，可在下一步再“粘贴补充页”。</p>
    </div>
    <div class="modal-actions">
      <button type="button" class="btn btn-secondary" data-modal-close>取消</button>
      <button type="button" class="btn btn-primary" id="paste-confirm">${isAppend ? '加入材料' : '识别并继续'}</button>
    </div>`,
    {
      onMount(modal, close) {
        const titleInput = modal.querySelector('#paste-title');
        const textArea = modal.querySelector('#paste-text');
        const confirm = modal.querySelector('#paste-confirm');
        confirm.addEventListener('click', () => {
          const text = textArea.value.trim();
          if (!text) {
            toast('请先粘贴要学习的文字内容。', 'error');
            textArea.focus();
            return;
          }
          const firstLine = text.split('\n').map((l) => l.trim().replace(/^[#*\s]+/, '')).find((l) => l.length >= 2 && l.length <= 30 && !['聚焦', '探索', '资料', '研讨', '拓展', '记录单'].includes(l)) || '';
          const pageTitle = (titleInput.value.trim() || firstLine || (isAppend ? `补充页 ${(draft?.pages.length || 0) + 1}` : '粘贴的文字')).slice(0, 60);
          const page = {
            id: uid('page'),
            page_no: null,
            label: isAppend ? `补充页 ${(draft?.pages.length || 0) + 1} · ${truncate(pageTitle, 16)}` : pageTitle,
            title: pageTitle,
            text,
            sections: [],
            confidence: 1.0,
            low_confidence_lines: [],
            warnings: [],
            image_url: null,
            selected: true,
          };
          if (isAppend && draft) {
            draft.pages.push(page);
            close();
            renderDraft();
            toast('已加入补充页。');
            window.setTimeout(() => {
              const list = document.getElementById('pages-list');
              if (list && list.lastElementChild) list.lastElementChild.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }, 60);
          } else {
            state.draft = {
              title: titleInput.value.trim() || suggestDraftTitle([page], '粘贴的小学科学材料'),
              source_type: 'text',
              pages: [page],
              warnings: [],
              from: 'paste',
            };
            close();
            gotoDraft();
          }
        });
      },
    },
  );
}

// ============================================================================
// PWA：安装到桌面 / Service Worker
// ============================================================================
let deferredInstallPrompt = null;

function updateInstallButtons() {
  const buttons = [document.getElementById('btn-install-pwa'), document.getElementById('llm-install-pwa')].filter(Boolean);
  buttons.forEach((btn) => {
    btn.hidden = !deferredInstallPrompt;
  });
}

function setupPwaInstall() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    updateInstallButtons();
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    updateInstallButtons();
    toast('「科探」已安装到这台电脑，可以从桌面 / 程序坞 / 开始菜单直接打开。', 'success', 4600);
  });
  document.addEventListener('click', async (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('[data-action="install-pwa"]') : null;
    if (!btn || !deferredInstallPrompt) return;
    const promptEvent = deferredInstallPrompt;
    try {
      promptEvent.prompt();
      await promptEvent.userChoice;
    } catch {
      /* 用户取消或不支持时忽略 */
    }
    deferredInstallPrompt = null;
    updateInstallButtons();
  });
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (state.health && state.health.share_mode) return;
  if (!/^https?:$/.test(window.location.protocol)) return;
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

// ============================================================================
// 学习进度同步（本机 SQLite 为准，浏览器 localStorage 作为缓存）
// ============================================================================
async function hydrateProgressFromServer(packId) {
  try {
    const local = loadProgress(packId);
    const localHas = Object.keys(local.activities || {}).length > 0 || Object.keys(local.questions || {}).length > 0;
    if (localHas) return;
    const res = await api.getProgress(packId);
    const serverProgress = res && res.progress;
    if (!serverProgress) return;
    const hasServer = Object.keys(serverProgress.activities || {}).length > 0 || Object.keys(serverProgress.questions || {}).length > 0;
    if (hasServer) saveProgress(packId, serverProgress);
  } catch {
    /* 旧接口或离线环境：忽略，继续用浏览器本地缓存 */
  }
}

function persistProgress(packId, progress) {
  saveProgress(packId, progress);
  api.saveProgress(packId, progress).catch(() => {});
}

// ============================================================================
// 接入大模型（页面填写 API Key；内置提示词自动生效）
// ============================================================================
async function handleLlmSettingsChanged() {
  await refreshHealth();
  if (state.view === 'home') {
    renderHome();
  } else if (state.view === 'draft') {
    renderDraft();
  }
}

async function openLlmSettings() {
  if (state.health && state.health.share_mode && !state.health.llm_demo) return;
  const llmDemo = Boolean(state.health && state.health.llm_demo);
  let settings = null;
  let dataInfo = null;
  try {
    const [settingsRes, infoRes] = await Promise.all([api.llmSettings(), api.dataInfo().catch(() => null)]);
    settings = settingsRes;
    dataInfo = infoRes;
  } catch (err) {
    toast(err.message || '读取模型接入设置失败。', 'error');
    return;
  }
  if (!settings) return;

  const providers = settings.providers || [];
  const presets = settings.presets || [];
  const providerName = (id) => ((providers.find((p) => p.id === id) || {}).label || id || '');
  const defaultOf = (id) => providers.find((p) => p.id === id) || { default_base_url: '', default_model: '' };
  const saved = settings.saved;
  const sourceIsEnv = settings.source === 'env';
  const providerIds = new Set(providers.map((p) => p.id));
  let initProvider = (saved && saved.provider) || settings.provider || 'openai';
  if (!providerIds.has(initProvider)) initProvider = (providers[0] && providers[0].id) || 'openai';
  // 旧配置若属于页面上已不展示的协议（如 Anthropic），不再带入它的地址，改由国内兼容默认值兜底
  const savedHidden = Boolean(saved && !providerIds.has(saved.provider));
  const firstPreset = presets.find((p) => p.id === 'deepseek') || presets[0] || null;
  const initBase = saved && !savedHidden ? saved.base_url : (sourceIsEnv ? settings.base_url : (firstPreset ? firstPreset.base_url || '' : ''));
  const initModel = saved && !savedHidden ? saved.model : (sourceIsEnv ? settings.model : (firstPreset ? firstPreset.model || '' : ''));
  const initVisionModel = saved && !savedHidden
    ? (saved.vision_model || '')
    : (sourceIsEnv && settings.vision_model && settings.model && settings.vision_model !== settings.model ? settings.vision_model : '');
  const normalizeUrl = (u) => String(u || '').replace(/\/+$/, '');
  let initPreset = firstPreset ? firstPreset.id : 'custom';
  for (const p of presets) {
    if (p.provider === initProvider && p.base_url && normalizeUrl(p.base_url) === normalizeUrl(initBase)) {
      initPreset = p.id;
      break;
    }
  }

  const prompts = settings.prompts || [];
  const promptHtml = prompts.length
    ? prompts.map((p) => `
        <div class="llm-prompt">
          <h4>${esc(p.title || '')}</h4>
          <p>${esc(p.desc || '')}</p>
          <pre>${esc(p.text || '')}</pre>
        </div>`).join('')
    : '<p class="muted">提示词信息暂不可用。</p>';

  const effectiveVision = settings.configured && settings.vision_model && settings.model && settings.vision_model !== settings.model
    ? settings.vision_model
    : '';
  const visionNote = effectiveVision ? `，识图模型：<strong>${esc(effectiveVision)}</strong>` : '';
  const statusHtml = llmDemo
    ? (settings.configured
        ? `✅ 已接入大模型（效果演示 · 模拟）：<strong>${esc(settings.model)}</strong>（${esc(providerName(settings.provider))}${visionNote}，Key ${esc(settings.api_key_masked)}）。本文件不会真正联网，生成与批改均使用内置模拟响应。`
        : '🧪 当前为离线演示模式（效果演示 · 模拟）。随便填一个 Key 并点“保存并启用”，即可查看接入大模型后的界面与效果。')
    : (settings.configured
        ? `✅ 当前已接入大模型：<strong>${esc(settings.model)}</strong>（${esc(providerName(settings.provider))}${visionNote}，${settings.source === 'env' ? '来自项目 .env' : '在页面中保存'}，Key ${esc(settings.api_key_masked)}）。修改后保存或断开都会立即生效。`
        : '🧪 当前为离线演示模式：生成学习包使用内置 5 个主题蓝图，批改使用本地评分点规则。填写下方 API Key 并保存后立即切换为大模型，无需重启。');

  const keyPlaceholder = llmDemo
    ? (saved ? `已保存：${saved.api_key_masked}（留空表示不修改）` : '效果演示：随便填一个 Key 即可，如 sk-demo-123456')
    : (saved ? `已保存：${saved.api_key_masked}（留空表示不修改）` : '粘贴你的 API Key，例如 sk-...');
  const keyHint = llmDemo
    ? '效果演示：Key 只在本文件里模拟使用，不会发送到任何地方。'
    : (saved
        ? `当前已保存：<code>${esc(saved.api_key_masked)}</code>${saved.updated_at ? `（${esc(formatLocalTime(saved.updated_at))} 保存）` : ''}。留空保存表示不修改 Key。`
        : 'Key 只保存在这台电脑的本机数据库（<code>Ketan/sciquest.db</code>）里，页面只显示掩码，不会发回浏览器。');

  const counts = dataInfo ? dataInfo.counts || {} : null;
  const dataHtml = dataInfo
    ? `<details class="llm-prompts" id="llm-data-box">
        <summary>💾 本机数据与备份（数据存在这台电脑硬盘上，关机、重启、卸载软件都还在）</summary>
        <div class="llm-prompt">
          <p>数据位置：<code>${esc(dataInfo.data_dir)}</code><br>
          学习包 ${Number(counts?.packs || 0)} 个 · 材料 ${Number(counts?.materials || 0)} 份 · 作答记录 ${Number(counts?.attempts || 0)} 条 · 上传文件 ${Number(dataInfo.uploads_count || 0)} 个 · 数据库 ${(Number(dataInfo.db_size || 0) / 1024).toFixed(0)} KB</p>
          <div class="inline-row" style="margin-top:6px">
            <a class="btn btn-secondary btn-sm" href="/api/data/backup" download>⬇️ 导出备份（zip）</a>
            <button type="button" class="btn btn-secondary btn-sm" id="llm-restore-btn">⬆️ 导入备份</button>
            <input type="file" id="llm-restore-file" accept=".zip,application/zip" hidden>
            <button type="button" class="btn btn-secondary btn-sm" id="llm-open-folder">📂 打开数据文件夹</button>
            <button type="button" class="btn btn-primary btn-sm" id="llm-install-pwa" data-action="install-pwa" ${deferredInstallPrompt ? '' : 'hidden'}>📲 安装到桌面（PWA）</button>
          </div>
          <p class="hint" style="margin-top:6px">换电脑或重装系统前先导出一份备份；导入备份会覆盖当前的学习包、材料和作答记录（当前数据会自动另存一份 .before_restore 备份）。</p>
        </div>
      </details>`
    : '';

  openModal(
    `
    <div class="modal-head">
      <div>
        <h2 class="modal-title">⚙️ 接入大模型</h2>
        <p class="modal-sub">${llmDemo ? '效果演示 · 模拟：本文件不会真正联网；随便填一个 Key 保存后，可查看接入大模型后的界面、生成与批改效果。' : '填写 API Key 并保存后立即生效：生成学习包、开放题批改与追问都会改用你接入的大模型，内置的课堂守门提示词会自动随每次请求发送。'}</p>
      </div>
      <button type="button" class="modal-close" data-modal-close aria-label="关闭">×</button>
    </div>
    <div class="modal-body">
      <div class="callout ${settings.configured ? 'callout-green' : 'callout-info'}">${statusHtml}</div>
      <div class="field">
        <label for="llm-preset">常用服务商（选中后自动填入接口地址和模型名，也可手动修改）</label>
        <select id="llm-preset">
          ${presets.map((p) => `<option value="${esc(p.id)}" ${p.id === initPreset ? 'selected' : ''}>${esc(p.label || p.id)}</option>`).join('')}
        </select>
      </div>
      <div class="llm-form-grid">
        <div class="field">
          <label for="llm-provider">接口类型</label>
          <select id="llm-provider">
            ${providers.map((p) => `<option value="${esc(p.id)}" ${p.id === initProvider ? 'selected' : ''}>${esc(p.label || p.id)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="llm-model">模型名</label>
          <input type="text" id="llm-model" value="${esc(initModel)}" placeholder="${esc(defaultOf(initProvider).default_model || '')}" autocomplete="off" spellcheck="false">
        </div>
      </div>
      <div class="field">
        <label for="llm-base-url">接口地址（Base URL）</label>
        <input type="text" id="llm-base-url" value="${esc(initBase)}" placeholder="${esc(defaultOf(initProvider).default_base_url || '')}" autocomplete="off" spellcheck="false">
        <span class="hint">一般保持默认即可；使用中转或代理服务时，改成服务商提供的地址（兼容接口通常以 /v1 或 /v3、/v4 结尾）。</span>
      </div>
      <div class="field">
        <label for="llm-vision-model">识图模型（可选）</label>
        <input type="text" id="llm-vision-model" value="${esc(initVisionModel)}" placeholder="留空 = 与上面的模型相同" autocomplete="off" spellcheck="false">
        <span class="hint">上传照片或用扫描版 PDF 时，优先用这个模型看图转写文字；留空就用上面的模型（上面的模型需支持图片输入，页面预设的五家国内模型均已支持）。如果上面的模型只支持文字，可在这里填同服务商的识图型号，例如通义的 <code>qwen3.5-ocr</code> 或 <code>qwen3-vl-plus</code>。</span>
      </div>
      <div class="field">
        <label for="llm-api-key">API Key</label>
        <div class="llm-key-row">
          <input type="password" id="llm-api-key" placeholder="${esc(keyPlaceholder)}" autocomplete="off" spellcheck="false">
          <button type="button" class="btn btn-secondary btn-sm" id="llm-toggle-key">显示</button>
        </div>
        <span class="hint">${keyHint}</span>
      </div>
      <div id="llm-test-result" class="callout" hidden></div>
      <details class="llm-prompts">
        <summary>📜 查看内置提示词（${prompts.length} 份，每次调用自动发送）</summary>
        ${promptHtml}
      </details>
      ${dataHtml}
      <p class="hint">${llmDemo ? '🔒 效果演示：本文件不会联网，所有“大模型”响应均为内置模拟；真实接入请用电脑上的完整版。' : '🔒 接入后，所选材料的文字、题目、学生作答会发送给你配置的模型服务；上传照片或扫描版 PDF 时会优先把图片发给你配置的识图模型转写（识图失败自动回退本机 OCR）。模型只被允许处理小学科学课堂内容，无关话题会被要求拒绝。'}</p>
    </div>
    <div class="modal-actions llm-actions">
      ${settings.has_saved_key ? '<button type="button" class="btn btn-ghost btn-sm" id="llm-clear">断开当前接入</button>' : ''}
      <span class="llm-actions-spacer"></span>
      <button type="button" class="btn btn-secondary" data-modal-close>取消</button>
      <button type="button" class="btn btn-secondary" id="llm-test">测试连接</button>
      <button type="button" class="btn btn-primary" id="llm-save">保存并启用</button>
    </div>`,
    {
      onMount(modal, close) {
        const providerSel = modal.querySelector('#llm-provider');
        const presetSel = modal.querySelector('#llm-preset');
        const baseInput = modal.querySelector('#llm-base-url');
        const modelInput = modal.querySelector('#llm-model');
        const visionInput = modal.querySelector('#llm-vision-model');
        const keyInput = modal.querySelector('#llm-api-key');
        const testBox = modal.querySelector('#llm-test-result');

        const applyPlaceholders = () => {
          const def = defaultOf(providerSel.value);
          baseInput.placeholder = def.default_base_url || '';
          modelInput.placeholder = def.default_model || '请填写服务商控制台里的模型名或接入点 ID';
        };
        applyPlaceholders();

        presetSel.addEventListener('change', () => {
          const preset = presets.find((p) => p.id === presetSel.value);
          if (!preset) return;
          providerSel.value = preset.provider;
          if (preset.id === 'custom') {
            baseInput.value = '';
            modelInput.value = '';
          } else {
            baseInput.value = preset.base_url || '';
            modelInput.value = preset.model || '';
          }
          applyPlaceholders();
          testBox.hidden = true;
        });
        providerSel.addEventListener('change', () => {
          presetSel.value = 'custom';
          applyPlaceholders();
        });
        modal.querySelector('#llm-toggle-key').addEventListener('click', (ev) => {
          const btn = ev.currentTarget;
          const show = keyInput.type === 'password';
          keyInput.type = show ? 'text' : 'password';
          btn.textContent = show ? '隐藏' : '显示';
        });

        const collect = () => ({
          provider: providerSel.value,
          api_key: keyInput.value.trim(),
          base_url: baseInput.value.trim(),
          model: modelInput.value.trim(),
          vision_model: visionInput ? visionInput.value.trim() : '',
        });

        const testBtn = modal.querySelector('#llm-test');
        testBtn.addEventListener('click', async () => {
          if (testBtn.disabled) return;
          const payload = collect();
          testBox.hidden = false;
          testBox.className = 'callout callout-info';
          testBox.textContent = '正在连接模型，请稍候…';
          testBtn.disabled = true;
          const oldText = testBtn.textContent;
          testBtn.textContent = '测试中…';
          try {
            const res = await api.testLlm(payload);
            if (res && res.ok) {
              testBox.className = 'callout callout-green';
              testBox.innerHTML = `✅ 连接成功！模型 <strong>${esc(res.model || payload.model || '')}</strong> 回复：“${esc(res.reply || '')}”（耗时 ${Number(res.latency_ms || 0)} 毫秒）。确认无误后点“保存并启用”。`;
            } else {
              testBox.className = 'callout callout-error';
              testBox.textContent = `❌ 连接失败：${(res && res.error) || '未知错误'}`;
            }
          } catch (err) {
            testBox.className = 'callout callout-error';
            testBox.textContent = `❌ 连接失败：${err.message || '请检查填写内容'}`;
          } finally {
            testBtn.disabled = false;
            testBtn.textContent = oldText;
          }
        });

        const saveBtn = modal.querySelector('#llm-save');
        saveBtn.addEventListener('click', async () => {
          if (saveBtn.disabled) return;
          const payload = collect();
          if (!payload.api_key && !settings.has_saved_key) {
            toast('请先填写 API Key，再保存。', 'error');
            keyInput.focus();
            return;
          }
          saveBtn.disabled = true;
          const oldText = saveBtn.textContent;
          saveBtn.textContent = '保存中…';
          try {
            const updated = await api.saveLlmSettings(payload);
            close();
            toast(`已接入大模型：${updated.model}，配置已即时生效。`, 'success', 4200);
            await handleLlmSettingsChanged();
          } catch (err) {
            saveBtn.disabled = false;
            saveBtn.textContent = oldText;
            toast(err.message || '保存失败，请稍后重试。', 'error', 5000);
          }
        });

        const clearBtn = modal.querySelector('#llm-clear');
        if (clearBtn) {
          clearBtn.addEventListener('click', async () => {
            const ok = await confirmDialog({
              title: '断开当前接入？',
              message: llmDemo
                ? '断开后回到离线演示模式（仅影响本文件内的模拟接入状态）。'
                : '断开后回到离线演示模式（若项目 .env 中配置了 Key 仍会使用 .env）。页面里保存的 API Key 会从本机删除。',
              confirmText: '确认断开',
              danger: true,
            });
            if (!ok) return;
            try {
              await api.clearLlmSettings();
              close();
              toast('已断开大模型接入。', 'success');
              await handleLlmSettingsChanged();
            } catch (err) {
              toast(err.message || '断开失败，请稍后重试。', 'error');
            }
          });
        }

        const restoreBtn = modal.querySelector('#llm-restore-btn');
        const restoreFile = modal.querySelector('#llm-restore-file');
        if (restoreBtn && restoreFile) {
          restoreBtn.addEventListener('click', () => restoreFile.click());
          restoreFile.addEventListener('change', async () => {
            const file = restoreFile.files && restoreFile.files[0];
            if (!file) return;
            const ok = await confirmDialog({
              title: '导入备份？',
              message: '导入后会覆盖当前的学习包、材料、教师修改和作答记录。当前数据会自动另存一份 .before_restore 备份文件。',
              confirmText: '覆盖并导入',
              danger: true,
            });
            if (!ok) return;
            toast('正在导入备份，请稍候…', '', 2600);
            try {
              const res = await api.restoreBackup(file);
              const c = (res && res.counts) || {};
              toast(`导入完成：学习包 ${Number(c.packs || 0)} 个、材料 ${Number(c.materials || 0)} 份、作答记录 ${Number(c.attempts || 0)} 条。`, 'success', 5000);
              state.pack = null;
              state.runtime = null;
              state.draft = null;
              await refreshHealth();
              await goHome({ push: false });
            } catch (err) {
              toast(err.message || '导入备份失败。', 'error', 5200);
            }
          });
        }

        const openFolderBtn = modal.querySelector('#llm-open-folder');
        if (openFolderBtn) {
          openFolderBtn.addEventListener('click', async () => {
            try {
              await api.openDataFolder();
              toast('已在文件管理器中打开数据文件夹。', 'success');
            } catch (err) {
              toast(err.message || '无法打开数据文件夹。', 'error');
            }
          });
        }
      },
    },
  );
}

// ============================================================================
// 草稿：确认材料内容
// ============================================================================
function charCount(text) {
  return String(text || '').replace(/\s/g, '').length;
}

function draftSelectedPages() {
  return state.draft ? state.draft.pages.filter((p) => p.selected) : [];
}

function updateDraftSummary() {
  const draft = state.draft;
  if (!draft) return;
  const selected = draftSelectedPages();
  const countEl = document.getElementById('draft-count');
  if (countEl) countEl.textContent = `已选 ${selected.length} / ${draft.pages.length} 页`;
  const chars = selected.reduce((sum, p) => sum + charCount(p.text), 0);
  const note = document.getElementById('generate-note');
  if (note) {
    note.textContent = selected.length
      ? `将根据已选的 ${selected.length} 页（约 ${chars} 字）生成学习包。生成后仍可在“教师审核”中修改内容。`
      : '请至少勾选一页用于生成。';
  }
  const btn = document.getElementById('generate-btn');
  if (btn && !state.generating) {
    btn.disabled = selected.length === 0 || chars === 0;
    btn.title = selected.length === 0 ? '请至少勾选一页' : (chars === 0 ? '已选页面没有文字内容' : '');
  }
  const emptyWarn = document.getElementById('draft-empty-warn');
  if (emptyWarn) emptyWarn.hidden = !(selected.length > 0 && chars === 0);
}

function renderDraft() {
  const draft = state.draft;
  const view = document.getElementById('view-draft');
  if (!draft) {
    goHome();
    return;
  }
  const selected = draftSelectedPages();
  const chars = selected.reduce((sum, p) => sum + charCount(p.text), 0);
  const llm = llmConfigured();
  const gradeOptions = ['自动', '一年级', '二年级', '三年级', '四年级', '五年级', '六年级']
    .map((g) => `<option value="${g}">${g === '自动' ? '自动识别' : g}</option>`).join('');
  const durationOptions = [20, 25, 30, 35, 40].map((d) => `<option value="${d}" ${d === 25 ? 'selected' : ''}>${d} 分钟</option>`).join('');
  const engineField = llm
    ? `<div class="field grow"><label for="generate-engine">生成引擎</label><select id="generate-engine"><option value="auto">大模型生成（${esc(state.health.llm.model)}）</option><option value="demo">离线演示生成器（备用）</option></select></div>`
    : `<div class="field grow"><label>生成引擎</label><div class="callout callout-info" style="padding:9px 11px;font-size:13px">离线演示生成器（${state.health?.share_mode ? '单文件分享版' : '未配置大模型 API Key'}）</div></div>`;

  const pagesHtml = draft.pages.length
    ? draft.pages.map((p, idx) => {
      const warnings = (p.warnings || []).map((w) => `<div class="page-warning">⚠️ ${esc(w)}</div>`).join('');
      const low = (p.low_confidence_lines || []).slice(0, 5).map((l) => `<span class="lowconf-chip" title="置信度 ${esc(String(l.confidence ?? ''))}">${esc(l.text)}</span>`).join('');
      const moreLow = (p.low_confidence_lines || []).length > 5 ? `<span>等 ${p.low_confidence_lines.length} 处</span>` : '';
      const confidence = typeof p.confidence === 'number' ? `<span class="chip">识别置信度 ${Math.round(p.confidence * 100)}%</span>` : '';
      return `
        <article class="page-card ${p.selected ? '' : 'unselected'}" data-page-id="${esc(p.id)}">
          <div class="page-card-head">
            <label class="page-check"><input type="checkbox" data-page-select ${p.selected ? 'checked' : ''}> 用于生成</label>
            <input class="page-label-input" data-page-label value="${esc(p.label || '')}" aria-label="页面标签" placeholder="页面标签">
            <div class="page-head-actions">
              <button type="button" class="btn btn-secondary btn-sm" data-page-act="up" ${idx === 0 ? 'disabled' : ''} aria-label="上移这一页">↑ 上移</button>
              <button type="button" class="btn btn-secondary btn-sm" data-page-act="down" ${idx === draft.pages.length - 1 ? 'disabled' : ''} aria-label="下移这一页">↓ 下移</button>
              <button type="button" class="btn btn-ghost btn-sm" data-page-act="delete">删除</button>
            </div>
          </div>
          <div class="page-body ${p.image_url ? 'with-image' : ''}">
            ${p.image_url ? `<div class="page-thumb-wrap"><img class="page-thumb" src="${esc(p.image_url)}" alt="上传原图缩略图" loading="lazy"><small>对照原图核对文字</small></div>` : ''}
            <div>
              <div class="page-title-row">
                <label>页面 / 章节标题</label>
                <input data-page-title value="${esc(p.title || '')}" placeholder="给这一页起个标题">
              </div>
              ${warnings ? `<div class="page-warnings">${warnings}</div>` : ''}
              ${low ? `<div class="lowconf-list"><span>置信度较低的文字（请核对）：</span>${low}${moreLow}</div>` : ''}
              <textarea class="page-textarea" data-page-text placeholder="这一页没有识别到文字。你可以在这里手动输入或粘贴内容，或取消勾选这一页。">${esc(p.text || '')}</textarea>
              <div class="page-meta">
                ${confidence}
                ${p.page_no ? `<span class="chip">原页号 ${esc(String(p.page_no))}</span>` : ''}
                <span class="chip">约 <span data-char-count>${charCount(p.text)}</span> 字</span>
              </div>
            </div>
          </div>
        </article>`;
    }).join('')
    : '<div class="panel draft-empty"><strong>材料中还没有页面。</strong><p>可以点击下方按钮粘贴文字作为第一页。</p></div>';

  view.innerHTML = `
    <div class="container narrow">
      <div class="draft-top">
        <div class="draft-heading">
          <button type="button" class="btn btn-ghost btn-sm" id="draft-back" style="margin-bottom:6px">← 返回换一份材料</button>
          <h1>确认材料内容</h1>
          <p>智能体已经把材料按页整理好了。请勾选本次要生成的页面，核对并修改文字；<strong>低置信度和缺失信息会标出来</strong>，确认后再生成。</p>
        </div>
        <div class="inline-row">
          <button type="button" class="btn btn-secondary" id="draft-add-text">＋ 粘贴补充页</button>
        </div>
      </div>

      <div class="panel" style="margin-bottom:14px">
        <div class="field">
          <label for="draft-title">材料标题</label>
          <input type="text" id="draft-title" value="${esc(draft.title || '')}" placeholder="例如：食物中的营养与均衡膳食">
        </div>
        <div class="draft-toolbar" style="margin-top:12px">
          <div class="group">
            <button type="button" class="btn btn-ghost btn-sm" id="draft-select-all">全选</button>
            <button type="button" class="btn btn-ghost btn-sm" id="draft-select-none">全不选</button>
            <span class="chip chip-green" id="draft-count">已选 ${selected.length} / ${draft.pages.length} 页</span>
          </div>
          <span class="small muted">整本教材建议只选同一课或相关的几页；多主题混合时可在下方填写“学习侧重点”。</span>
        </div>
      </div>

      <div class="pages-list" id="pages-list">${pagesHtml}</div>

      <div class="panel generate-panel" id="generate-panel">
        <div class="panel-head">
          <div>
            <span class="eyebrow">生成设置</span>
            <h2 class="panel-title">准备生成互动学习包</h2>
            <p class="panel-sub">可选：指定年级、时长和学习侧重点；不指定则由智能体自动判断。</p>
          </div>
        </div>
        <div class="generate-options">
          <div class="field">
            <label for="generate-grade">适用年级</label>
            <select id="generate-grade">${gradeOptions}</select>
          </div>
          <div class="field">
            <label for="generate-duration">建议时长</label>
            <select id="generate-duration">${durationOptions}</select>
          </div>
          <div class="field grow">
            <label for="generate-focus">学习侧重点（可选）</label>
            <input type="text" id="generate-focus" placeholder="如：膳食健康 / 光的折射 / 只聚焦“保持食物营养”">
          </div>
          ${engineField}
          <div class="generate-actions">
            <button type="button" class="btn btn-accent btn-lg" id="generate-btn" ${selected.length === 0 || chars === 0 ? 'disabled' : ''}>✨ 生成互动学习包</button>
          </div>
        </div>
        <div class="callout callout-error" id="draft-empty-warn" style="margin-top:12px" ${selected.length > 0 && chars === 0 ? '' : 'hidden'}>已选页面没有可用的文字内容。请在页面文本框中输入文字，或取消勾选这些页面后重新选择。</div>
        <p class="generate-note" id="generate-note">${selected.length ? `将根据已选的 ${selected.length} 页（约 ${chars} 字）生成学习包。生成后仍可在“教师审核”中修改内容。` : '请至少勾选一页用于生成。'}</p>
      </div>
    </div>`;

  bindDraft(view);
}

function bindDraft(view) {
  const draft = state.draft;
  const pagesList = view.querySelector('#pages-list');

  view.querySelector('#draft-back').addEventListener('click', () => goHome());
  view.querySelector('#draft-add-text').addEventListener('click', () => openPasteModal('append'));
  const titleInput = view.querySelector('#draft-title');
  titleInput.addEventListener('input', () => { draft.title = titleInput.value; });

  view.querySelector('#draft-select-all').addEventListener('click', () => {
    draft.pages.forEach((p) => { p.selected = true; });
    renderDraft();
  });
  view.querySelector('#draft-select-none').addEventListener('click', () => {
    draft.pages.forEach((p) => { p.selected = false; });
    renderDraft();
  });

  pagesList.querySelectorAll('.page-card').forEach((card) => {
    const pageId = card.dataset.pageId;
    const page = draft.pages.find((p) => p.id === pageId);
    if (!page) return;
    const checkbox = card.querySelector('[data-page-select]');
    checkbox.addEventListener('change', () => {
      page.selected = checkbox.checked;
      card.classList.toggle('unselected', !checkbox.checked);
      updateDraftSummary();
    });
    const labelInput = card.querySelector('[data-page-label]');
    labelInput.addEventListener('input', () => { page.label = labelInput.value; });
    const pageTitleInput = card.querySelector('[data-page-title]');
    pageTitleInput.addEventListener('input', () => { page.title = pageTitleInput.value; });
    const textarea = card.querySelector('[data-page-text]');
    textarea.addEventListener('input', () => {
      page.text = textarea.value;
      const count = card.querySelector('[data-char-count]');
      if (count) count.textContent = String(charCount(page.text));
      updateDraftSummary();
    });
    card.querySelectorAll('[data-page-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = draft.pages.findIndex((p) => p.id === pageId);
        if (idx === -1) return;
        const act = btn.dataset.pageAct;
        if (act === 'up' && idx > 0) {
          [draft.pages[idx - 1], draft.pages[idx]] = [draft.pages[idx], draft.pages[idx - 1]];
          renderDraft();
        } else if (act === 'down' && idx < draft.pages.length - 1) {
          [draft.pages[idx + 1], draft.pages[idx]] = [draft.pages[idx], draft.pages[idx + 1]];
          renderDraft();
        } else if (act === 'delete') {
          draft.pages.splice(idx, 1);
          renderDraft();
          toast('已删除这一页。');
        }
      });
    });
  });

  const generateBtn = view.querySelector('#generate-btn');
  generateBtn.addEventListener('click', () => handleGenerate());
  updateDraftSummary();
}

async function handleGenerate() {
  if (state.generating) return;
  const draft = state.draft;
  if (!draft) return;
  const selected = draftSelectedPages();
  if (!selected.length) {
    toast('请至少勾选一页用于生成。', 'error');
    return;
  }
  if (selected.reduce((sum, p) => sum + charCount(p.text), 0) === 0) {
    toast('已选页面没有可用的文字内容，请先补充或修改文字。', 'error');
    return;
  }
  const grade = document.getElementById('generate-grade').value;
  const duration = Number(document.getElementById('generate-duration').value || 25);
  const focus = document.getElementById('generate-focus').value.trim();
  const engineEl = document.getElementById('generate-engine');
  const useLlm = llmConfigured() && (!engineEl || engineEl.value === 'auto');
  const options = { grade, duration, focus, force_demo: !useLlm };

  state.generating = true;
  const btn = document.getElementById('generate-btn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '正在生成…';
  }
  showLoading({
    title: useLlm ? '大模型正在生成学习包…' : '正在生成学习包…',
    desc: useLlm ? '正在阅读所选材料，设计专属案例、互动活动、分层问题与评分点。' : '正在匹配小学科学主题、组织案例、互动活动与分层问题。',
    tips: true,
  });
  try {
    const pages = selected.map((p, idx) => ({
      id: p.id || uid('page'),
      page_no: p.page_no ?? null,
      label: p.label || `第 ${idx + 1} 页`,
      title: p.title || '',
      text: p.text || '',
      sections: p.sections || [],
      confidence: p.confidence ?? 1,
      low_confidence_lines: p.low_confidence_lines || [],
      warnings: p.warnings || [],
      image_url: p.image_url || null,
    }));
    const material = await api.createMaterial({
      title: (draft.title || '').trim() || '未命名材料',
      source_type: draft.source_type || 'text',
      pages,
      warnings: draft.warnings || [],
    });
    const t0 = Date.now();
    const pack = await api.generatePack(material.id, options);
    const elapsed = Date.now() - t0;
    if (elapsed < 450) await new Promise((resolve) => window.setTimeout(resolve, 450 - elapsed));
    hideLoading();
    state.generating = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = '✨ 生成互动学习包';
    }
    await loadPacks();
    openPack(pack, { push: true });
  } catch (err) {
    hideLoading();
    state.generating = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = '✨ 生成互动学习包';
    }
    showErrorModal('生成学习包失败', errorMessageHtml(err.message));
  }
}

// ============================================================================
// 学习包视图
// ============================================================================
async function openPack(idOrPack, { push = true } = {}) {
  let pack = null;
  if (typeof idOrPack === 'string') {
    if (state.pack && state.pack.id === idOrPack && state.view !== 'pack') {
      pack = state.pack;
    } else {
      showLoading({ title: '正在打开学习包…', desc: '读取学习包内容。', tips: false });
      try {
        pack = await api.getPack(idOrPack);
      } catch (err) {
        hideLoading();
        toast(err.message || '学习包打开失败。', 'error');
        await goHome({ push: true });
        return;
      }
      hideLoading();
    }
  } else {
    pack = idOrPack;
  }
  if (!pack) return;
  await hydrateProgressFromServer(pack.id);
  state.pack = pack;
  renderPack();
  showView('pack');
  if (push) window.history.pushState(null, '', `#pack/${encodeURIComponent(pack.id)}`);
  window.scrollTo({ top: 0, behavior: 'auto' });
}

function reviewStatusChip(pack) {
  const status = pack.review_status || 'pending';
  const cls = status === 'approved' ? 'ok' : 'warn';
  return `<span class="chip ${cls}">${STATUS_LABEL[status] || '待教师审核'}</span>`;
}

function renderPack() {
  const pack = state.pack;
  if (!pack) return;
  if (state.runtime && typeof state.runtime.cleanup === 'function') {
    state.runtime.cleanup();
  }
  const view = document.getElementById('view-pack');
  const progress = loadProgress(pack.id);
  const runtime = {
    packId: pack.id,
    progress,
    activityObjects: {},
    questionsSection: null,
    teacherPanel: null,
    currentActivityId: (pack.activities || [])[0]?.id || null,
  };
  state.runtime = runtime;

  const cases = pack.cases || [];
  const activities = pack.activities || [];
  const questions = pack.questions || [];
  const objectives = pack.objectives || [];
  const keyPoints = pack.key_points || [];
  const misconceptions = pack.misconceptions || [];
  const flow = pack.lesson_flow || [];
  const summary = pack.summary || {};
  const notes = pack.teacher_notes || {};
  const generatedBy = pack.generated_by === 'llm' ? `🤖 大模型生成${pack.llm_model ? ` · ${pack.llm_model}` : ''}` : '🧪 离线演示生成';
  const pageCount = pack.source?.page_count || (pack.source?.pages || []).length || 0;

  const notices = [];
  if (pack.mode_note) notices.push(`<div class="callout ${pack.generated_by === 'llm' ? 'callout-green' : 'callout-info'}">${esc(pack.mode_note)}</div>`);
  if (pack.topic_note) notices.push(`<div class="callout callout-warn">${esc(pack.topic_note)}</div>`);
  if (pack.review_status === 'needs_revision' && pack.review_note) notices.push(`<div class="callout callout-orange"><strong>教师审核备注：</strong>${esc(pack.review_note)}</div>`);

  const objectivesHtml = objectives.length
    ? objectives.map((o, idx) => `<div class="objective-item"><span class="objective-num">${idx + 1}</span><span>${esc(o.text || o)}${o.tag ? ` <span class="chip chip-green" style="margin-left:4px">${esc(o.tag)}</span>` : ''}</span></div>`).join('')
    : '<p class="muted small">这份学习包没有单独列出学习目标，可以从导语和互动中体会本课要掌握的内容。</p>';
  const kpHtml = keyPoints.length
    ? `<div class="kp-grid">${keyPoints.map((k) => `<div class="kp-card"><div class="kp-term">${esc(k.term || '')}</div><div class="kp-def">${esc(k.definition || '')}</div>${k.example ? `<div class="kp-example">${esc(k.example)}</div>` : ''}</div>`).join('')}</div>`
    : '';
  const mythHtml = misconceptions.length
    ? `<div class="myth-list">${misconceptions.map((m, idx) => `<details class="myth-item" ${idx === 0 ? 'open' : ''}><summary>${esc(m.myth || '')}</summary><div class="myth-truth">${esc(m.truth || '')}</div></details>`).join('')}</div>`
    : '<p class="muted small">暂无常见误区条目。</p>';
  const flowHtml = flow.length
    ? `<div class="flow-list">${flow.map((f, idx) => `<div class="flow-item"><span class="flow-index">${idx + 1}</span><div><div class="flow-title">${esc(f.title || '')}</div>${f.summary ? `<div class="flow-summary">${esc(f.summary)}</div>` : ''}</div><span class="flow-time">${esc(String(f.minutes ?? ''))} 分钟</span></div>`).join('')}</div>`
    : '<p class="muted small">暂无学习流程。</p>';

  const casesHtml = cases.length
    ? cases.map((c) => {
      const chars = (c.characters || []).map((ch) => `<span class="case-char"><span aria-hidden="true">${esc(ch.emoji || '🙂')}</span>${esc(ch.name || '')}${ch.role ? ` · ${esc(ch.role)}` : ''}</span>`).join('');
      const dataHtml = (c.data || []).length
        ? `<div class="data-grid">${c.data.map((d) => `<div class="data-item">${d.label ? `<div class="data-label">${esc(d.label)}</div>` : ''}<div class="data-value">${esc(d.value || '')}</div>${d.note ? `<div class="data-note">${esc(d.note)}</div>` : ''}</div>`).join('')}</div>`
        : '';
      return `<article class="case-card">
        <div class="case-head">
          <div class="case-icon" aria-hidden="true">${esc(c.icon || '🔎')}</div>
          <div style="min-width:0"><h3 class="case-title">${esc(c.title || '情境案例')}</h3>${chars ? `<div class="case-chars">${chars}</div>` : ''}</div>
        </div>
        <div class="case-body">
          ${c.scene ? `<p class="case-scene">${esc(c.scene)}</p>` : ''}
          ${c.problem ? `<div class="case-problem">${esc(c.problem)}</div>` : ''}
          ${dataHtml}
          ${(c.explanation || c.misconception || c.discussion) ? `<details class="case-reveal"><summary>我想过了，展开参考分析</summary><div class="case-explain">
            ${c.explanation ? `<div class="case-block"><strong>参考分析：</strong>${esc(c.explanation)}</div>` : ''}
            ${c.misconception ? `<div class="case-block"><strong>常见误区：</strong>${esc(c.misconception)}</div>` : ''}
            ${c.discussion ? `<div class="case-discussion">${esc(c.discussion)}</div>` : ''}
          </div></details>` : ''}
        </div>
      </article>`;
    }).join('')
    : '<div class="empty-state">这份学习包暂时没有案例，可以先从“互动实验”和“分层练习”开始。</div>';

  const activityTabsHtml = activities.map((a, idx) => {
    const done = Boolean(runtime.progress.activities[a.id]);
    return `<button type="button" class="activity-tab ${idx === 0 ? 'active' : ''} ${done ? 'done' : ''}" role="tab" id="tab-${esc(a.id)}" aria-controls="panel-${esc(a.id)}" aria-selected="${idx === 0 ? 'true' : 'false'}" data-activity-tab="${esc(a.id)}">
      <span aria-hidden="true">${esc(a.icon || '🧩')}</span><span>${esc(shortActivityTitle(a.title || '互动活动'))}</span><span class="tab-check" aria-label="已完成">✓</span>
    </button>`;
  }).join('');
  const activityPanelsHtml = activities.map((a, idx) => `
    <section class="activity-panel" id="panel-${esc(a.id)}" data-activity-panel="${esc(a.id)}" role="tabpanel" aria-labelledby="tab-${esc(a.id)}" ${idx === 0 ? '' : 'hidden'}>
      <div class="activity-head">
        <div class="activity-icon" aria-hidden="true">${esc(a.icon || '🧩')}</div>
        <div style="min-width:0">
          <h3 class="activity-title">${esc(a.title || '互动活动')}</h3>
          ${a.subtitle ? `<div class="activity-sub">${esc(a.subtitle)}</div>` : ''}
          ${a.goal ? `<div class="activity-goal">${esc(a.goal)}</div>` : ''}
        </div>
      </div>
      <div class="widget-body" data-widget-body="${esc(a.id)}"></div>
    </section>`).join('');

  const takeaways = summary.takeaways || [];
  const homeworkHtml = summary.homework
    ? `<div class="card homework-card">
        <span class="homework-label">🏠 课后作业</span>
        <div class="homework-text">${esc(summary.homework)}</div>
        ${summary.challenge ? `<div class="challenge-text"><strong>挑战任务：</strong>${esc(summary.challenge)}</div>` : ''}
      </div>`
    : '';
  const notesTips = notes.tips || [];
  const notesMaterials = notes.materials || [];
  const notesKey = notes.answer_key || [];

  view.innerHTML = `
    <div class="container">
      <header class="pack-hero">
        <div class="pack-hero-top">
          <div class="pack-hero-icon" aria-hidden="true">${esc(pack.icon || '🔬')}</div>
          <div class="pack-hero-body">
            <h1 class="pack-title">${esc(pack.title || '互动学习包')}</h1>
            <div class="pack-subtitle">${esc(pack.subtitle || '')}</div>
            <div class="pack-meta">
              <span class="chip">📚 ${esc(pack.grade || '')}</span>
              <span class="chip">⏱ ${esc(String(pack.duration || 25))} 分钟</span>
              ${pageCount ? `<span class="chip">📄 来源 ${esc(String(pageCount))} 页</span>` : ''}
              <span class="chip">${esc(generatedBy)}</span>
              ${reviewStatusChip(pack)}
            </div>
          </div>
        </div>
        ${pack.overview ? `<p class="pack-overview">${esc(pack.overview)}</p>` : ''}
        <div class="progress-strip">
          <span>学习进度</span>
          <div class="progress-track" role="progressbar" aria-label="学习进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" id="pack-progress-bar"><div class="progress-fill" id="pack-progress-fill"></div></div>
          <span id="pack-progress-text">0 / ${activities.length + questions.length} 项</span>
        </div>
        <div class="pack-hero-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-pack-action="home">← 学习包库</button>
          <button type="button" class="btn btn-secondary btn-sm" data-pack-action="new">＋ 新建学习包</button>
          <button type="button" class="btn btn-ghost btn-sm" data-pack-action="delete">删除此学习包</button>
        </div>
      </header>

      ${notices.length ? `<div class="pack-notices">${notices.join('')}</div>` : ''}

      <nav class="pack-nav" aria-label="学习包章节导航">
        <button type="button" class="active" data-nav-target="sec-overview"><span class="nav-num">01</span>目标与重点</button>
        <button type="button" data-nav-target="sec-cases"><span class="nav-num">02</span>情境案例 <span class="nav-num">${cases.length}</span></button>
        <button type="button" data-nav-target="sec-activities"><span class="nav-num">03</span>互动实验 <span class="nav-num">${activities.length}</span></button>
        <button type="button" data-nav-target="sec-questions"><span class="nav-num">04</span>分层练习 <span class="nav-num">${questions.length}</span></button>
        <button type="button" data-nav-target="sec-summary"><span class="nav-num">05</span>总结与作业</button>
        <button type="button" data-nav-target="sec-teacher"><span class="nav-num">✎</span>教师审核</button>
      </nav>

      <section class="pack-section" id="sec-overview">
        <div class="section-head">
          <div>
            <div class="section-kicker">STEP 01 · 目标与重点</div>
            <h2 class="section-title">先看清楚：这节课要弄懂什么</h2>
            <p class="section-desc">带着目标去探究，比直接翻到练习更有效。先读一读导语和学习目标，遇到不懂的词可以回到这里查核心概念。</p>
          </div>
        </div>
        <div class="overview-grid">
          <div class="overview-stack">
            <div class="card">
              <h3 class="card-title">🎯 学习目标</h3>
              <div class="objective-list">${objectivesHtml}</div>
            </div>
            ${kpHtml ? `<div class="card"><h3 class="card-title">🔑 核心概念</h3><p class="card-sub">这些是理解本课的关键，值得多读两遍。</p>${kpHtml}</div>` : ''}
          </div>
          <div class="overview-stack">
            <div class="card">
              <h3 class="card-title">⚠️ 常见误区：先别急着相信</h3>
              <p class="card-sub">点开看看，你的第一反应是不是也这样想？</p>
              ${mythHtml}
            </div>
            <div class="card">
              <h3 class="card-title">🗺️ 学习路线 <span class="small muted" style="font-family:var(--font-body);font-weight:500">共 ${esc(String(pack.duration || 25))} 分钟</span></h3>
              ${flowHtml}
            </div>
          </div>
        </div>
      </section>

      <section class="pack-section" id="sec-cases">
        <div class="section-head">
          <div>
            <div class="section-kicker">STEP 02 · 情境案例</div>
            <h2 class="section-title">带着问题，走进真实情境</h2>
            <p class="section-desc">先自己想一想“我会怎么解释”，再展开参考分析对照。案例里的数据是思考的证据，不要只看结论。</p>
          </div>
        </div>
        <div class="case-grid">${casesHtml}</div>
      </section>

      <section class="pack-section" id="sec-activities">
        <div class="section-head">
          <div>
            <div class="section-kicker">STEP 03 · 互动实验</div>
            <h2 class="section-title">动手做一做，让理解真正发生</h2>
            <p class="section-desc">不是看老师演示，而是自己点、拖、调、排、选。每个活动下方的总结，会帮你把操作变成概念。</p>
          </div>
        </div>
        ${activities.length ? `<div class="activity-tabs" role="tablist" aria-label="互动活动列表">${activityTabsHtml}</div><div id="activity-stage">${activityPanelsHtml}</div>` : '<div class="empty-state">这份学习包暂时没有互动活动，可以先完成“情境案例”和“分层练习”。</div>'}
      </section>

      <section class="pack-section" id="sec-questions">
        <div class="section-head">
          <div>
            <div class="section-kicker">STEP 04 · 分层练习</div>
            <h2 class="section-title">先独立作答，再根据反馈改进</h2>
            <p class="section-desc">从基础到挑战共 ${questions.length} 道题。开放题提交后会按评分点反馈，答得不到位时老师会继续追问；可以补充 2 次。</p>
          </div>
        </div>
        <div id="questions-root"></div>
      </section>

      <section class="pack-section" id="sec-summary">
        <div class="section-head">
          <div>
            <div class="section-kicker">STEP 05 · 总结与作业</div>
            <h2 class="section-title">把今天的收获带走</h2>
          </div>
        </div>
        <div class="summary-grid">
          <div class="card">
            <h3 class="card-title">🧠 今天要记住的</h3>
            <div class="takeaway-list">${takeaways.length ? takeaways.map((t) => `<div class="takeaway-item"><span>${esc(t)}</span></div>`).join('') : '<p class="muted small">完成学习后，试着自己总结三条收获。</p>'}</div>
            ${notesTips.length ? `<details class="case-reveal" style="margin-top:14px"><summary>给老师 / 家长的教学提示</summary><div class="case-explain">${notesTips.map((t) => `<div class="case-block">• ${esc(t)}</div>`).join('')}${notes.differentiation ? `<div class="case-block"><strong>分层建议：</strong>${esc(notes.differentiation)}</div>` : ''}${notes.safety ? `<div class="case-block"><strong>安全提示：</strong>${esc(notes.safety)}</div>` : ''}${notesMaterials.length ? `<div class="case-block"><strong>准备材料：</strong>${esc(notesMaterials.join('、'))}</div>` : ''}</div></details>` : ''}
          </div>
          <div style="display:flex;flex-direction:column;gap:16px">
            ${homeworkHtml}
            <div class="card report-card" id="report-card"></div>
          </div>
        </div>
      </section>

      <section class="pack-section" id="sec-teacher">
        <div class="section-head">
          <div>
            <div class="section-kicker">FOR TEACHERS · 教师审核</div>
            <h2 class="section-title">核对、修改，再交给学生</h2>
            <p class="section-desc">可修改标题、导语、目标、题目选项、开放题参考答案与评分点、案例，并标记审核状态；保存后立即生效。</p>
          </div>
        </div>
        <div id="teacher-root"></div>
      </section>
    </div>`;

  bindPack(view, runtime);
}

function shortActivityTitle(title) {
  const clean = String(title || '互动活动').trim();
  const parts = clean.split(/[：:]/);
  if (parts.length > 1 && parts[0].length >= 2 && parts[0].length <= 12) return parts[0];
  return clean.length > 12 ? `${clean.slice(0, 11)}…` : clean;
}

function bindPack(view, runtime) {
  const pack = state.pack;
  // 顶部操作
  view.querySelectorAll('[data-pack-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const action = btn.dataset.packAction;
      if (action === 'home') goHome();
      else if (action === 'new') goHome();
      else if (action === 'delete') deleteCurrentPack();
    });
  });

  // 章节导航 + 滚动高亮
  const nav = view.querySelector('.pack-nav');
  if (nav) {
    nav.querySelectorAll('[data-nav-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = document.getElementById(btn.dataset.navTarget);
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        nav.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
      });
    });
    const sectionIds = ['sec-overview', 'sec-cases', 'sec-activities', 'sec-questions', 'sec-summary', 'sec-teacher'];
    const sections = sectionIds.map((sid) => document.getElementById(sid)).filter(Boolean);
    let spyTicking = false;
    const updateSpy = () => {
      spyTicking = false;
      if (state.view !== 'pack' || !document.body.contains(nav)) return;
      let current = sections[0];
      for (const sec of sections) {
        if (sec.getBoundingClientRect().top - 150 <= 0) current = sec;
      }
      if (current) {
        let activeBtn = null;
        nav.querySelectorAll('button').forEach((b) => {
          const on = b.dataset.navTarget === current.id;
          b.classList.toggle('active', on);
          if (on) activeBtn = b;
        });
        // 手机端导航条可横向滚动：高亮项滚出可视区域时自动居中
        if (activeBtn && nav.scrollWidth > nav.clientWidth + 4) {
          const navRect = nav.getBoundingClientRect();
          const btnRect = activeBtn.getBoundingClientRect();
          if (btnRect.left < navRect.left + 8 || btnRect.right > navRect.right - 8) {
            const delta = (btnRect.left + btnRect.right) / 2 - (navRect.left + navRect.right) / 2;
            nav.scrollTo({ left: Math.max(0, nav.scrollLeft + delta), behavior: 'smooth' });
          }
        }
      }
    };
    const onScrollSpy = () => {
      if (spyTicking) return;
      spyTicking = true;
      window.requestAnimationFrame(updateSpy);
    };
    window.addEventListener('scroll', onScrollSpy, { passive: true });
    runtime.cleanup = () => window.removeEventListener('scroll', onScrollSpy);
  }

  // 互动活动：切换 + 挂载
  const tabs = Array.from(view.querySelectorAll('[data-activity-tab]'));
  const panels = Array.from(view.querySelectorAll('[data-activity-panel]'));
  const activateActivity = (id) => {
    runtime.currentActivityId = id;
    tabs.forEach((tab) => {
      const active = tab.dataset.activityTab === id;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    panels.forEach((panel) => {
      panel.hidden = panel.dataset.activityPanel !== id;
    });
  };
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => activateActivity(tab.dataset.activityTab));
  });

  (pack.activities || []).forEach((activity) => {
    const body = view.querySelector(`[data-widget-body="${CSS.escape(activity.id)}"]`);
    if (!body) return;
    runtime.activityObjects[activity.id] = mountActivity(body, activity, {
      onComplete: () => markActivityDone(runtime, activity.id),
    });
  });

  // 分层练习
  const qRoot = view.querySelector('#questions-root');
  if (qRoot) {
    runtime.questionsSection = new QuestionsSection(qRoot, pack, {
      progress: runtime.progress,
      onProgressChange: () => {
        persistProgress(pack.id, runtime.progress);
        updatePackProgress(runtime);
        updateReportCard(runtime);
      },
    });
  }

  // 教师审核区
  const teacherRoot = view.querySelector('#teacher-root');
  if (teacherRoot) {
    runtime.teacherPanel = new TeacherPanel(teacherRoot, pack, {
      onSaved: async (updated) => {
        state.pack = updated;
        await loadPacks();
        renderPack();
        showView('pack');
        window.setTimeout(() => {
          const section = document.getElementById('sec-teacher');
          if (section) section.scrollIntoView({ behavior: 'auto', block: 'start' });
        }, 40);
      },
    });
  }

  // 初始进度与学习报告
  updatePackProgress(runtime);
  updateReportCard(runtime);
}

function markActivityDone(runtime, activityId) {
  if (runtime.progress.activities[activityId]) return;
  runtime.progress.activities[activityId] = true;
  persistProgress(runtime.packId, runtime.progress);
  const tab = document.querySelector(`[data-activity-tab="${CSS.escape(activityId)}"]`);
  if (tab) tab.classList.add('done');
  updatePackProgress(runtime);
  updateReportCard(runtime);
}

function computeProgress(pack, progress) {
  const activities = pack.activities || [];
  const questions = pack.questions || [];
  const actDone = activities.filter((a) => progress.activities?.[a.id]).length;
  const qDone = questions.filter((q) => progress.questions?.[q.id]?.done).length;
  const total = activities.length + questions.length;
  const done = actDone + qDone;
  return { actDone, actTotal: activities.length, qDone, qTotal: questions.length, done, total, percent: total ? Math.round((done / total) * 100) : 0 };
}

function updatePackProgress(runtime) {
  const pack = state.pack;
  if (!pack || !runtime) return;
  const p = computeProgress(pack, runtime.progress);
  const fill = document.getElementById('pack-progress-fill');
  const text = document.getElementById('pack-progress-text');
  const bar = document.getElementById('pack-progress-bar');
  if (fill) fill.style.width = `${p.percent}%`;
  if (text) text.textContent = `${p.done} / ${p.total} 项`;
  if (bar) bar.setAttribute('aria-valuenow', String(p.percent));
  runtime.lastProgress = p;
}

function updateReportCard(runtime) {
  const card = document.getElementById('report-card');
  const pack = state.pack;
  if (!card || !pack) return;
  const progress = runtime.progress;
  const p = computeProgress(pack, progress);
  const questions = pack.questions || [];
  const openQuestions = questions.filter((q) => q.type === 'open');
  const choiceQuestions = questions.filter((q) => q.type === 'single_choice');
  let bestSum = 0;
  let maxSum = 0;
  openQuestions.forEach((q) => {
    const rec = progress.questions?.[q.id];
    if (rec && typeof rec.bestScore === 'number' && typeof rec.maxScore === 'number' && rec.maxScore > 0) {
      bestSum += Number(rec.bestScore);
      maxSum += Number(rec.maxScore);
    }
  });
  const mastery = maxSum > 0 ? Math.round((bestSum / maxSum) * 100) : null;
  let choiceAttempted = 0;
  let choiceFirstCorrect = 0;
  choiceQuestions.forEach((q) => {
    const rec = progress.questions?.[q.id];
    if (rec && rec.done) {
      choiceAttempted += 1;
      if (rec.firstCorrect) choiceFirstCorrect += 1;
    }
  });
  let note = '';
  if (p.done === 0) {
    note = '还没有开始互动和作答。先选一个感兴趣的活动试一试，完成情况会自动记录在这里。';
  } else {
    const bits = [`已完成 ${p.actDone} / ${p.actTotal} 个互动活动、${p.qDone} / ${p.qTotal} 道题。`];
    if (choiceAttempted > 0) bits.push(`单选题首次答对 ${choiceFirstCorrect} / ${choiceAttempted} 道。`);
    if (mastery !== null) bits.push(`开放题按最好一次成绩计算的评分点达成率为 ${mastery}%。`);
    bits.push('学习进度只保存在当前浏览器中，方便你下次继续。');
    note = bits.join('');
  }
  card.innerHTML = `
    <h3 class="card-title">📒 我的学习单</h3>
    <p class="card-sub">边学边记录，不用和别人比，只和昨天的自己比。</p>
    <div class="report-stats">
      <div class="report-stat"><strong>${p.actDone}/${p.actTotal}</strong><span>互动活动完成</span></div>
      <div class="report-stat"><strong>${p.qDone}/${p.qTotal}</strong><span>题目已作答</span></div>
      <div class="report-stat"><strong>${mastery === null ? '—' : `${mastery}%`}</strong><span>开放题评分点达成率</span></div>
    </div>
    <p class="report-note">${esc(note)}</p>
    <div class="report-actions">
      <button type="button" class="btn btn-secondary btn-sm" data-report-action="top">回到本页顶部</button>
      <button type="button" class="btn btn-primary btn-sm" data-report-action="new">换一份材料再生成</button>
    </div>`;
  card.querySelectorAll('[data-report-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.reportAction === 'top') window.scrollTo({ top: 0, behavior: 'smooth' });
      else goHome();
    });
  });
}

async function deletePackFromHome(packId) {
  const item = state.packs.find((p) => p.id === packId);
  const ok = await confirmDialog({
    title: '删除这个学习包？',
    message: `确定删除《${esc(truncate(item?.title || '未命名学习包', 32))}》吗？删除后无法恢复，本机保存的匿名练习记录也会一并删除。`,
    confirmText: '确认删除',
    danger: true,
  });
  if (!ok) return;
  try {
    await api.deletePack(packId);
    if (state.pack && state.pack.id === packId) state.pack = null;
    try {
      window.localStorage.removeItem(`sciquest:progress:${packId}`);
    } catch { /* ignore */ }
    await loadPacks();
    renderHome();
    toast('学习包已删除。', 'success');
  } catch (err) {
    toast(err.message || '删除失败，请稍后重试。', 'error');
  }
}

async function deleteCurrentPack() {
  const pack = state.pack;
  if (!pack) return;
  const ok = await confirmDialog({
    title: '删除这个学习包？',
    message: `确定删除《${esc(truncate(pack.title || '未命名学习包', 32))}》吗？删除后无法恢复，本机保存的匿名练习记录也会一并删除。`,
    confirmText: '确认删除',
    danger: true,
  });
  if (!ok) return;
  try {
    await api.deletePack(pack.id);
    try {
      window.localStorage.removeItem(`sciquest:progress:${pack.id}`);
    } catch { /* ignore */ }
    state.pack = null;
    state.runtime = null;
    await loadPacks();
    toast('学习包已删除。', 'success');
    renderHome();
    showView('home');
    window.history.pushState(null, '', '#home');
    window.scrollTo({ top: 0, behavior: 'auto' });
  } catch (err) {
    toast(err.message || '删除失败，请稍后重试。', 'error');
  }
}

// 启动
init().catch((err) => {
  console.error(err);
  hideLoading();
  toast(`页面初始化失败：${err.message || err}`, 'error', 6000);
});
