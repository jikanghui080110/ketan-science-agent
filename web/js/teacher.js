// 教师审核区：修改题目/答案/案例、审核状态、查看本机匿名练习统计。
import { api } from './api.js';
import { esc, letter, truncate, toast } from './utils.js';

const TEACHER_STATUS_LABEL = {
  pending: '待审核',
  approved: '已审核通过',
  needs_revision: '需要修改',
};

function parseLines(text) {
  return String(text || '').split('\n').map((line) => line.trim()).filter(Boolean);
}

export class TeacherPanel {
  constructor(container, pack, { onSaved } = {}) {
    this.container = container;
    this.pack = pack;
    this.onSaved = typeof onSaved === 'function' ? onSaved : () => {};
    this.saving = false;
    this.statsCache = null;
    this.build();
  }

  build() {
    const pack = this.pack;
    const questions = pack.questions || [];
    const cases = pack.cases || [];
    const status = pack.review_status || 'pending';
    const questionsHtml = questions.length
      ? questions.map((q) => this.questionEditorHtml(q)).join('')
      : '<div class="empty-state">当前学习包没有题目。你可以重新生成，或检查大模型返回内容。</div>';
    const casesHtml = cases.length
      ? cases.map((c) => this.caseEditorHtml(c)).join('')
      : '<div class="empty-state">当前学习包没有案例。</div>';

    this.container.innerHTML = `
      <div class="teacher-wrap">
        <div class="teacher-intro">
          这里是教师审核区（Demo 未做账号权限）。AI 生成或 OCR 识别的内容可能有疏漏，请先核对再用于课堂：可以修改标题、导语、学习目标、题目选项与答案、开放题参考答案、案例内容，并标记审核状态。修改保存后会立即影响学生端展示与本地批改。
        </div>
        <div class="teacher-grid">
          <div class="edit-card full">
            <div class="edit-card-head">
              <span class="edit-card-title">📝 基本信息与审核状态</span>
              <span class="chip ${status === 'approved' ? 'chip-green' : status === 'needs_revision' ? 'chip-red' : 'chip-yellow'}" data-status-chip>当前：${TEACHER_STATUS_LABEL[status] || status}</span>
            </div>
            <div class="field">
              <label for="t-title">学习包标题</label>
              <input type="text" id="t-title" value="${esc(pack.title || '')}">
            </div>
            <div class="field">
              <label for="t-overview">导语</label>
              <textarea id="t-overview">${esc(pack.overview || '')}</textarea>
            </div>
            <div class="field">
              <label for="t-objectives">学习目标（每行一条）</label>
              <textarea id="t-objectives">${esc((pack.objectives || []).map((o) => o.text || o).join('\n'))}</textarea>
            </div>
            <div class="inline-row">
              <div class="field" style="min-width:180px">
                <label for="t-review-status">审核状态</label>
                <select id="t-review-status">
                  ${Object.entries(TEACHER_STATUS_LABEL).map(([value, label]) => `<option value="${value}" ${value === status ? 'selected' : ''}>${label}</option>`).join('')}
                </select>
              </div>
              <div class="field" style="flex:1;min-width:220px">
                <label for="t-review-note">审核备注（可选）</label>
                <input type="text" id="t-review-note" value="${esc(pack.review_note || '')}" placeholder="例如：已核对营养成分表数据；第 4 题评分点调整……">
              </div>
            </div>
          </div>

          <div class="edit-card full">
            <div class="edit-card-head">
              <span class="edit-card-title">❓ 题目修改 <span class="small muted">（${questions.length} 道；删除后需点击下方“保存审核修改”才会生效）</span></span>
            </div>
            <div id="t-questions">${questionsHtml}</div>
          </div>

          <div class="edit-card full">
            <div class="edit-card-head">
              <span class="edit-card-title">🎭 案例修改 <span class="small muted">（${cases.length} 个）</span></span>
            </div>
            <div id="t-cases">${casesHtml}</div>
          </div>

          <div class="edit-card full">
            <div class="edit-card-head">
              <span class="edit-card-title">📊 本机练习记录（匿名）</span>
              <button type="button" class="btn btn-secondary btn-sm" id="t-load-stats">加载 / 刷新统计</button>
            </div>
            <p class="teacher-note">统计只来自本机保存的匿名作答记录，用于发现哪道题错得多、哪种误区集中；不显示学生姓名，不做学生排名。</p>
            <div id="t-stats" class="stats-table-wrap"><div class="empty-state">点击“加载 / 刷新统计”查看本机练习情况。</div></div>
          </div>
        </div>
        <div class="teacher-save-bar">
          <button type="button" class="btn btn-primary" id="t-save">保存审核修改</button>
          <button type="button" class="btn btn-secondary" id="t-reset">放弃未保存修改</button>
          <span class="small muted">保存后页面会重新加载学习包；学生端进度（已完成标记）会保留。</span>
        </div>
      </div>`;

    this.container.querySelector('#t-reset').addEventListener('click', () => this.build());
    this.container.querySelector('#t-save').addEventListener('click', () => this.save());
    this.container.querySelector('#t-load-stats').addEventListener('click', () => this.loadStats());
    this.container.querySelectorAll('[data-delete-q]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const card = btn.closest('[data-edit-qid]');
        const qid = card?.dataset.editQid;
        const q = questions.find((item) => item.id === qid);
        if (card) card.remove();
        toast(`已移除题目「${q ? truncate(q.stem, 22) : qid}」，点击“保存审核修改”后生效。`, '', 2600);
      });
    });
    this.container.querySelectorAll('[data-delete-case]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const card = btn.closest('[data-edit-cid]');
        if (card) card.remove();
      });
    });
  }

  questionEditorHtml(q) {
    const isChoice = q.type === 'single_choice';
    const typeLabel = isChoice ? '单选题' : '开放题';
    const compact = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(max-width: 720px)').matches;
    let answerPart = '';
    if (isChoice) {
      answerPart = `
        <div class="edit-options">
          ${(q.options || []).map((opt, i) => `<div class="field"><label>选项 ${letter(i)}</label><input type="text" data-option-index="${i}" value="${esc(opt)}"></div>`).join('')}
        </div>
        <div class="field">
          <label>正确选项</label>
          <select data-field="answer">
            ${(q.options || []).map((opt, i) => `<option value="${i}" ${i === Number(q.answer) ? 'selected' : ''}>${letter(i)}：${esc(truncate(opt, 30))}</option>`).join('')}
          </select>
        </div>`;
    } else {
      answerPart = `
        <div class="field">
          <label>参考答案（学生答对后可见；批改反馈不会直接整段展示）</label>
          <textarea data-field="reference_answer">${esc(q.reference_answer || '')}</textarea>
        </div>
        <div class="field">
          <label>评分点（每行一条；不改动原文时保留原有关键词规则，改动后会按新文字重新提取关键词）</label>
          <textarea data-field="rubric">${esc((q.rubric || []).map((r) => r.point).join('\n'))}</textarea>
        </div>`;
    }
    return `
      <details class="edit-card q-edit" data-edit-qid="${esc(q.id)}" ${compact ? '' : 'open'} style="margin-bottom:11px">
        <summary class="edit-card-head">
          <span class="edit-card-title">${esc(q.id)} · ${typeLabel} · ${esc(q.level || '')} · ${esc(q.kind || '')}</span>
        </summary>
        <div class="edit-card-body">
          <div class="edit-card-tools"><button type="button" class="btn btn-danger btn-sm" data-delete-q>删除本题</button></div>
          <div class="field">
            <label>题干</label>
            <textarea data-field="stem">${esc(q.stem || '')}</textarea>
          </div>
          ${answerPart}
          <div class="field">
            <label>解析</label>
            <textarea data-field="explanation">${esc(q.explanation || '')}</textarea>
          </div>
        </div>
      </details>`;
  }

  caseEditorHtml(c) {
    const compact = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(max-width: 720px)').matches;
    return `
      <details class="edit-card case-edit" data-edit-cid="${esc(c.id)}" ${compact ? '' : 'open'} style="margin-bottom:11px">
        <summary class="edit-card-head">
          <span class="edit-card-title">${esc(c.icon || '🔎')} ${esc(c.id)} · ${esc(truncate(c.title || '', 16))}</span>
        </summary>
        <div class="edit-card-body">
          <div class="edit-card-tools"><button type="button" class="btn btn-danger btn-sm" data-delete-case>删除本案例</button></div>
          <div class="field">
            <label>案例标题</label>
            <input type="text" data-field="title" value="${esc(c.title || '')}">
          </div>
          <div class="field">
            <label>案例问题</label>
            <textarea data-field="problem">${esc(c.problem || '')}</textarea>
          </div>
          <div class="field">
            <label>参考分析</label>
            <textarea data-field="explanation">${esc(c.explanation || '')}</textarea>
          </div>
          <div class="field">
            <label>讨论问题</label>
            <textarea data-field="discussion">${esc(c.discussion || '')}</textarea>
          </div>
        </div>
      </details>`;
  }

  async save() {
    if (this.saving) return;
    const root = this.container;
    const title = root.querySelector('#t-title').value.trim();
    if (!title) {
      toast('学习包标题不能为空。', 'error');
      root.querySelector('#t-title').focus();
      return;
    }
    const pack = this.pack;
    const oldObjectives = pack.objectives || [];
    const objectives = parseLines(root.querySelector('#t-objectives').value).map((text, idx) => ({
      text,
      tag: oldObjectives[idx]?.tag || '',
    }));
    const questions = [];
    root.querySelectorAll('[data-edit-qid]').forEach((card) => {
      const qid = card.dataset.editQid;
      const original = (pack.questions || []).find((q) => q.id === qid);
      if (!original) return;
      const q = { ...original };
      q.stem = card.querySelector('[data-field="stem"]').value.trim();
      q.explanation = card.querySelector('[data-field="explanation"]').value.trim();
      if (original.type === 'single_choice') {
        q.options = Array.from(card.querySelectorAll('[data-option-index]')).map((inp) => inp.value.trim()).filter((v) => v.length > 0);
        if (q.options.length === 0) return;
        let answer = Number(card.querySelector('[data-field="answer"]').value);
        if (!Number.isInteger(answer) || answer < 0 || answer >= q.options.length) answer = 0;
        q.answer = answer;
      } else {
        q.reference_answer = card.querySelector('[data-field="reference_answer"]').value.trim();
        const lines = parseLines(card.querySelector('[data-field="rubric"]').value);
        const oldRubric = original.rubric || [];
        q.rubric = lines.map((line, idx) => {
          const same = oldRubric.find((r) => (r.point || '').trim() === line);
          if (same) return same;
          return { id: `r${idx + 1}`, point: line };
        });
      }
      if (!q.stem) return; // 题干为空视为无效，不保存该题
      questions.push(q);
    });
    const cases = [];
    root.querySelectorAll('[data-edit-cid]').forEach((card) => {
      const cid = card.dataset.editCid;
      const original = (pack.cases || []).find((c) => c.id === cid);
      if (!original) return;
      const c = { ...original };
      c.title = card.querySelector('[data-field="title"]').value.trim() || original.title;
      c.problem = card.querySelector('[data-field="problem"]').value.trim();
      c.explanation = card.querySelector('[data-field="explanation"]').value.trim();
      c.discussion = card.querySelector('[data-field="discussion"]').value.trim();
      cases.push(c);
    });
    const patch = {
      title,
      overview: root.querySelector('#t-overview').value.trim(),
      objectives,
      questions,
      cases,
      review_status: root.querySelector('#t-review-status').value,
      review_note: root.querySelector('#t-review-note').value.trim(),
    };
    this.saving = true;
    const saveBtn = root.querySelector('#t-save');
    saveBtn.disabled = true;
    saveBtn.textContent = '保存中…';
    try {
      const updated = await api.updatePack(pack.id, patch);
      toast('审核修改已保存。', 'success');
      this.onSaved(updated);
    } catch (err) {
      toast(err.message || '保存失败，请稍后重试。', 'error', 5000);
      this.saving = false;
      saveBtn.disabled = false;
      saveBtn.textContent = '保存审核修改';
    }
  }

  async loadStats() {
    const btn = this.container.querySelector('#t-load-stats');
    const box = this.container.querySelector('#t-stats');
    btn.disabled = true;
    const oldText = btn.textContent;
    btn.textContent = '加载中…';
    try {
      const data = await api.stats(this.pack.id);
      const rows = (data.questions || []).map((item, idx) => {
        const misconceptions = (item.top_misconceptions || []).length
          ? item.top_misconceptions.map((m) => `“${esc(truncate(m.text, 36))}” × ${m.count}`).join('<br>')
          : '<span class="muted">暂无</span>';
        return `<tr>
          <td>${idx + 1}. ${esc(truncate(item.stem, 42))}</td>
          <td>${item.attempts || 0}</td>
          <td>${item.average_percent === null || item.average_percent === undefined ? '<span class="muted">—</span>' : `${esc(item.average_percent)}%`}</td>
          <td>${misconceptions}</td>
        </tr>`;
      }).join('');
      box.innerHTML = rows
        ? `<table class="stats-table"><thead><tr><th>题目</th><th>作答次数</th><th>平均得分率</th><th>集中出现的典型误区</th></tr></thead><tbody>${rows}</tbody></table>
          <p class="teacher-note stats-scroll-hint">手机上可左右滑动表格，查看“作答次数、平均得分率、典型误区”等列。</p>
          <p class="teacher-note">${esc(data.note || '')}</p>`
        : '<div class="empty-state">还没有练习记录。学生提交批改后，这里会出现匿名统计。</div>';
    } catch (err) {
      toast(err.message || '统计加载失败。', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = oldText;
    }
  }
}
