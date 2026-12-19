// 互动活动组件：分类、滑块换算、步骤排序、分支对话。
// 所有组件都由学习包 JSON 驱动，因此接入大模型后可直接渲染模型生成的同类互动。
import { esc, shuffle, clamp, toast } from './utils.js';

function fmtTrim(num, digits = 1) {
  return Number(num.toFixed(digits)).toString();
}

// ============================================================================
// 1. 分类挑战 / 证据辨析
// ============================================================================
class ClassifyWidget {
  constructor(container, activity, onComplete) {
    this.root = container;
    this.activity = activity;
    this.onComplete = onComplete;
    this.items = new Map((activity.items || []).map((it) => [it.id, it]));
    this.buckets = activity.buckets || [];
    this.itemIds = (activity.items || []).map((it) => it.id);
    this.pool = shuffle(this.itemIds);
    this.placements = {};
    this.selected = null;
    this.checked = false;
    this.render();
  }

  cardHtml(itemId, placed) {
    const item = this.items.get(itemId);
    if (!item) return '';
    let cls = 'card-item';
    if (placed) {
      cls += ' placed';
      if (this.checked) cls += item.bucket === this.placements[itemId] ? ' correct' : ' wrong';
    } else if (this.selected === itemId) {
      cls += ' selected';
    }
    const mark = placed && this.checked ? `<span class="card-item-mark">${item.bucket === this.placements[itemId] ? '✓' : '✗'}</span>` : '';
    const value = item.value ? `<span class="card-item-value">${esc(item.value)}</span>` : '';
    return `<button type="button" class="${cls}" data-item-id="${esc(itemId)}" draggable="${!this.checked}" aria-pressed="${!placed && this.selected === itemId}">
      <span class="card-item-label">${esc(item.label)}</span>${value}${mark}
    </button>`;
  }

  resultHtml(correct, total) {
    const all = correct === total;
    const title = all ? '🎉 全部正确！' : '再对照一下分类标准';
    const sub = all
      ? `你用分类标准把 ${total} 张卡片全部送回了正确的位置。`
      : `你分对了 ${correct} / ${total} 张。✓ 为正确，✗ 为需要调整；家长或老师可以和你一起看看下面的说明。`;
    const rows = this.itemIds.map((id) => {
      const item = this.items.get(id);
      const chosen = this.placements[id];
      const bucket = this.buckets.find((b) => b.id === item.bucket);
      const ok = chosen === item.bucket;
      const text = ok
        ? `「${item.label}」→ ${bucket ? bucket.label : ''}：${item.explain || '分类正确。'}`
        : `「${item.label}」应归入「${bucket ? bucket.label : ''}」。${item.explain || ''}`;
      return `<div class="explain-item ${ok ? 'ok' : 'bad'}"><span class="explain-mark">${ok ? '✓' : '✗'}</span><span>${esc(text)}</span></div>`;
    }).join('');
    return `
      <div class="result-panel ${all ? '' : 'partial'}">
        <div class="result-title">${title}</div>
        <div class="result-sub">${esc(sub)}</div>
        <div class="explain-list">${rows}</div>
      </div>
      ${this.activity.conclusion ? `<div class="conclusion-box">${esc(this.activity.conclusion)}</div>` : ''}`;
  }

  render() {
    const a = this.activity;
    const bucketMap = new Map(this.buckets.map((b) => [b.id, b]));
    const inBucket = (bid) => Object.keys(this.placements).filter((id) => this.placements[id] === bid);
    let resultHtml = '';
    if (this.checked) {
      const correct = this.itemIds.filter((id) => this.placements[id] === this.items.get(id).bucket).length;
      resultHtml = this.resultHtml(correct, this.itemIds.length);
    }
    const poolHtml = this.pool.length
      ? this.pool.map((id) => this.cardHtml(id, false)).join('')
      : '<div class="pool-empty">卡片都分好了，点击“检查答案”看看结果吧！</div>';
    const bucketsHtml = this.buckets.map((b) => {
      const list = inBucket(b.id);
      const cards = list.length
        ? list.map((id) => this.cardHtml(id, true)).join('')
        : '<div class="drop-hint">点击卡片后点这里，或把卡片拖过来</div>';
      return `<div class="bucket">
        <div class="bucket-head">
          <div class="bucket-label"><span>${esc(b.label)}</span><span class="bucket-count">${list.length} 张</span></div>
          <div class="bucket-desc">${esc(b.desc || '')}</div>
        </div>
        <div class="bucket-drop" data-drop="bucket" data-bucket-id="${esc(b.id)}">${cards}</div>
      </div>`;
    }).join('');
    this.root.innerHTML = `
      <p class="widget-prompt">${esc(a.prompt || '')}</p>
      ${a.claim ? `<div class="claim-box">${esc(a.claim)}</div>` : ''}
      <div class="classify-board">
        <div class="pool-panel" data-drop="pool">
          <div class="pool-head"><span>待分类卡片</span><span class="pool-count">${this.pool.length} 张</span></div>
          <div class="pool-list">${poolHtml}</div>
        </div>
        <div class="bucket-grid">${bucketsHtml}</div>
      </div>
      ${resultHtml}
      <div class="widget-actions">
        <button type="button" class="btn btn-primary" data-action="check" ${this.pool.length ? 'disabled' : ''}>检查答案</button>
        ${this.pool.length ? `<span class="widget-hint">还有 ${this.pool.length} 张卡片没有分类，分完后才能检查。</span>` : '<span class="widget-hint">点击已放好的卡片可以取回重放。</span>'}
        <span class="spacer"></span>
        <button type="button" class="btn btn-secondary" data-action="reset">重新开始</button>
      </div>`;
    this.bind();
    if (this.checked) {
      const panel = this.root.querySelector('.result-panel');
      if (panel) panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  place(itemId, bucketId) {
    if (this.checked || !this.items.has(itemId)) return;
    this.pool = this.pool.filter((id) => id !== itemId);
    if (bucketId === null) {
      delete this.placements[itemId];
      if (!this.pool.includes(itemId)) this.pool = [itemId, ...this.pool];
    } else {
      this.placements[itemId] = bucketId;
    }
    this.selected = null;
    this.render();
  }

  bind() {
    const root = this.root;
    root.querySelectorAll('.card-item').forEach((card) => {
      const id = card.dataset.itemId;
      const placed = Object.prototype.hasOwnProperty.call(this.placements, id);
      card.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.checked) return;
        if (placed) {
          this.place(id, null);
        } else {
          this.selected = this.selected === id ? null : id;
          this.render();
        }
      });
      card.addEventListener('dragstart', (e) => {
        if (this.checked) {
          e.preventDefault();
          return;
        }
        this.draggingId = id;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', id);
      });
      card.addEventListener('dragend', () => {
        this.draggingId = null;
        root.querySelectorAll('.drop-ready').forEach((el) => el.classList.remove('drop-ready'));
      });
    });

    root.querySelectorAll('[data-drop]').forEach((zone) => {
      zone.addEventListener('click', (e) => {
        if (this.checked) return;
        if (zone.dataset.drop === 'bucket') {
          // 点桶内空白处 / 提示文案也能放入已选卡片
          if (!e.target.closest('.card-item') && this.selected) {
            this.place(this.selected, zone.dataset.bucketId);
          }
        } else if (this.selected) {
          // 点击待分类区空白处 → 取消选中
          if (!e.target.closest('.card-item')) {
            this.selected = null;
            this.render();
          }
        }
      });
      zone.addEventListener('dragover', (e) => {
        if (this.checked) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        zone.classList.add('drop-ready');
      });
      zone.addEventListener('dragleave', (e) => {
        if (!zone.contains(e.relatedTarget)) zone.classList.remove('drop-ready');
      });
      zone.addEventListener('drop', (e) => {
        if (this.checked) return;
        e.preventDefault();
        zone.classList.remove('drop-ready');
        const id = e.dataTransfer.getData('text/plain') || this.draggingId;
        if (!id || !this.items.has(id)) return;
        const bucketId = zone.dataset.drop === 'bucket' ? zone.dataset.bucketId : null;
        this.place(id, bucketId);
      });
    });

    const checkBtn = root.querySelector('[data-action="check"]');
    if (checkBtn) {
      checkBtn.addEventListener('click', () => {
        if (this.pool.length) return;
        this.checked = true;
        const correct = this.itemIds.filter((id) => this.placements[id] === this.items.get(id).bucket).length;
        this.render();
        this.onComplete({ allCorrect: correct === this.itemIds.length, correct, total: this.itemIds.length });
      });
    }
    const resetBtn = root.querySelector('[data-action="reset"]');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        this.pool = shuffle(this.itemIds);
        this.placements = {};
        this.selected = null;
        this.checked = false;
        this.render();
      });
    }
  }
}

// ============================================================================
// 2. 滑块换算站
// ============================================================================
class ScaleLabWidget {
  constructor(container, activity, onComplete) {
    this.root = container;
    this.activity = activity;
    this.onComplete = onComplete;
    this.amount = Number(activity.defaultAmount ?? activity.baseAmount / 2);
    this.touched = false;
    this.render();
  }

  formatAmount(raw, decimals) {
    const fixed = Number(raw.toFixed(decimals));
    const out = Math.abs(fixed - raw) > 0.051 ? raw.toFixed(Math.min(decimals + 1, 3)) : fixed.toFixed(decimals);
    return Number(out).toString();
  }

  update() {
    const a = this.activity;
    const ratio = this.amount / a.baseAmount;
    this.root.querySelector('[data-amount]').textContent = fmtTrim(this.amount, 2);
    const slider = this.root.querySelector('[data-slider]');
    if (slider && Number(slider.value) !== this.amount) slider.value = String(this.amount);
    this.root.querySelectorAll('.preset-btn').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.preset) === this.amount);
    });
    (a.nutrients || []).forEach((n, idx) => {
      const raw = n.perBase * ratio;
      const valEl = this.root.querySelector(`[data-val="${idx}"]`);
      if (valEl) valEl.textContent = this.formatAmount(raw, Number(n.decimals ?? 1));
      if (n.nrv !== null && n.nrv !== undefined) {
        const adjusted = Number(n.nrv) * ratio;
        const nrvEl = this.root.querySelector(`[data-nrv="${idx}"]`);
        if (nrvEl) nrvEl.textContent = `约 ${fmtTrim(adjusted, 1)}%`;
        const bar = this.root.querySelector(`[data-bar="${idx}"]`);
        if (bar) bar.style.width = `${clamp(adjusted, 0, 100)}%`;
      }
    });
    const noteEl = this.root.querySelector('[data-scale-note]');
    if (noteEl) {
      const withNrv = (a.nutrients || []).filter((n) => n.nrv !== null && n.nrv !== undefined);
      const top = withNrv.length ? withNrv.reduce((best, n) => (Number(n.nrv) > Number(best.nrv) ? n : best), withNrv[0]) : null;
      let dynamic = '';
      if (Math.abs(this.amount - a.baseAmount) < 0.0001) {
        dynamic = `现在正好是基准量 ${fmtTrim(a.baseAmount, 2)}${a.unit}，所以数据与包装上的标示一致。`;
      } else if (top) {
        const adjusted = Number(top.nrv) * ratio;
        dynamic = `包装上的 NRV% 是按每 ${fmtTrim(a.baseAmount, 2)}${a.unit} 标示的。你现在吃 ${fmtTrim(this.amount, 2)}${a.unit}：以${top.name}为例，${fmtTrim(top.nrv, 2)}% ×（${fmtTrim(this.amount, 2)} ÷ ${fmtTrim(a.baseAmount, 2)}）≈ ${fmtTrim(adjusted, 1)}%。`;
      } else {
        dynamic = `当前按 ${fmtTrim(this.amount, 2)}${a.unit} 等比例折算；记得把单位也带上看。`;
      }
      noteEl.textContent = `${dynamic}${a.nrvNote ? ` ${a.nrvNote}` : ''}`;
    }
  }

  render() {
    const a = this.activity;
    const presets = [50, 100, 200].filter((v) => v >= a.min && v <= a.max && v !== a.defaultAmount);
    if (!presets.includes(a.defaultAmount) && a.defaultAmount >= a.min && a.defaultAmount <= a.max) presets.push(a.defaultAmount);
    presets.sort((x, y) => x - y);
    const nutrientsHtml = (a.nutrients || []).map((n, idx) => {
      const hasNrv = n.nrv !== null && n.nrv !== undefined;
      return `<div class="nutrient-card">
        <div class="nutrient-name"><span>${esc(n.name)}</span><span class="nutrient-base">每${fmtTrim(a.baseAmount, 2)}${esc(a.unit)}：${esc(n.perBase)}${esc(n.unit)}</span></div>
        <div class="nutrient-value"><span data-val="${idx}">—</span><small>${esc(n.unit)}</small></div>
        ${hasNrv ? `<div class="nrv-row"><span>约占每日营养素参考值</span><strong data-nrv="${idx}">—</strong></div><div class="nrv-bar"><i data-bar="${idx}"></i></div>` : '<div class="nrv-row"><span>按吃入量等比例换算</span></div>'}
      </div>`;
    }).join('');
    const challengesHtml = (a.challenges || []).map((ch, idx) => `
      <div class="challenge-item">
        <div class="challenge-q">${idx + 1}. ${esc(ch.prompt)}</div>
        <div class="challenge-actions"><button type="button" class="btn btn-secondary btn-sm" data-challenge="${idx}">对答案 / 看提示</button></div>
        <div class="challenge-answer" data-challenge-answer="${idx}" hidden><strong>参考答案：</strong>${esc(ch.answer)}${ch.hint ? `<br><span class="muted">思路：${esc(ch.hint)}</span>` : ''}</div>
      </div>`).join('');
    this.root.innerHTML = `
      <p class="widget-prompt">${esc(a.prompt || '')}</p>
      <div class="scale-board">
        <div class="scale-control">
          <div class="scale-amount-label">我要吃</div>
          <div class="scale-amount"><span data-amount>${fmtTrim(this.amount, 2)}</span><small>${esc(a.unit)}</small></div>
          <div class="range-row">
            <input type="range" data-slider min="${esc(a.min)}" max="${esc(a.max)}" step="${esc(a.step)}" value="${esc(this.amount)}" aria-label="拖动选择吃入量（${esc(a.unit)}）">
            <div class="range-ends"><span>${esc(a.min)} ${esc(a.unit)}</span><span>${esc(a.max)} ${esc(a.unit)}</span></div>
          </div>
          <div class="preset-row">
            ${presets.map((v) => `<button type="button" class="preset-btn" data-preset="${v}">${v === a.baseAmount ? `${v} ${esc(a.unit)}（标签值）` : `${v} ${esc(a.unit)}`}</button>`).join('')}
          </div>
          <div class="scale-note" data-scale-note></div>
        </div>
        <div>
          <div class="nutrient-grid">${nutrientsHtml}</div>
          ${challengesHtml ? `<div class="challenge-list"><div class="challenge-heading">🧠 想一想，再对答案</div>${challengesHtml}</div>` : ''}
        </div>
      </div>
      ${a.conclusion ? `<div class="conclusion-box">${esc(a.conclusion)}</div>` : ''}`;
    this.update();

    const markTouched = () => {
      if (this.touched) return;
      this.touched = true;
      this.onComplete({ interacted: true });
    };
    const slider = this.root.querySelector('[data-slider]');
    slider.addEventListener('input', () => {
      this.amount = Number(slider.value);
      this.update();
      markTouched();
    });
    this.root.querySelectorAll('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.amount = Number(btn.dataset.preset);
        this.update();
        markTouched();
      });
    });
    this.root.querySelectorAll('[data-challenge]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = btn.dataset.challenge;
        const answer = this.root.querySelector(`[data-challenge-answer="${idx}"]`);
        if (answer) answer.hidden = !answer.hidden;
        markTouched();
      });
    });
  }
}

// ============================================================================
// 3. 步骤排序
// ============================================================================
class SequenceBuilderWidget {
  constructor(container, activity, onComplete) {
    this.root = container;
    this.activity = activity;
    this.onComplete = onComplete;
    this.stepMap = new Map((activity.steps || []).map((s) => [s.id, s]));
    this.allIds = (activity.steps || []).map((s) => s.id);
    this.correctOrder = (activity.correctOrder && activity.correctOrder.length ? activity.correctOrder : this.allIds).filter((id) => this.stepMap.has(id));
    for (const id of this.allIds) if (!this.correctOrder.includes(id)) this.correctOrder.push(id);
    let shuffled = shuffle(this.allIds);
    if (shuffled.length > 1 && shuffled.join('|') === this.correctOrder.join('|')) shuffled = [...shuffled.slice(1), shuffled[0]];
    this.pool = shuffled;
    this.seq = [];
    this.checked = false;
    this.render();
  }

  render() {
    const a = this.activity;
    let correctCount = 0;
    if (this.checked) {
      this.seq.forEach((id, i) => { if (this.correctOrder[i] === id) correctCount += 1; });
    }
    const poolHtml = this.pool.length
      ? this.pool.map((id) => {
        const step = this.stepMap.get(id);
        return `<button type="button" class="seq-item" draggable="${!this.checked}" data-pool-id="${esc(id)}">
          <span>${esc(step.text)}</span><span class="seq-plus">＋ 加入</span>
        </button>`;
      }).join('')
      : '<div class="pool-empty">所有步骤都加入右侧了，调整好顺序后点击“检查顺序”。</div>';
    const slotsHtml = this.correctOrder.map((_, i) => {
      const id = this.seq[i];
      if (!id) return `<div class="seq-slot empty">第 ${i + 1} 步（空）</div>`;
      const step = this.stepMap.get(id);
      const ok = this.correctOrder[i] === id;
      const mark = this.checked ? (ok ? ' correct' : ' wrong') : '';
      const correctText = this.stepMap.get(this.correctOrder[i])?.text || '';
      const explain = this.checked
        ? `<div class="seq-slot-explain">${ok ? `✓ ${esc(step.explain || '位置正确。')}` : `✗ 这个位置应该是：“${esc(correctText)}”。本步骤：${esc(step.explain || '')}`}</div>`
        : '';
      return `<div class="seq-slot${mark}" draggable="${!this.checked}" data-seq-index="${i}">
        <div class="seq-num">${this.checked && ok ? '✓' : (this.checked ? '✗' : i + 1)}</div>
        <div class="seq-slot-text">${esc(step.text)}</div>
        <div class="seq-controls">
          <button type="button" data-move="up" data-index="${i}" title="上移" aria-label="上移" ${this.checked || i === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" data-move="down" data-index="${i}" title="下移" aria-label="下移" ${this.checked || i === this.seq.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" data-remove="${i}" title="取回" aria-label="取回" ${this.checked ? 'disabled' : ''}>↩</button>
        </div>
        ${explain}
      </div>`;
    }).join('');
    const resultHtml = this.checked ? `
      <div class="result-panel ${correctCount === this.correctOrder.length ? '' : 'partial'}">
        <div class="result-title">${correctCount === this.correctOrder.length ? '🎉 顺序完全正确！' : '部分步骤的位置还需要调整'}</div>
        <div class="result-sub">你排对了 ${correctCount} / ${this.correctOrder.length} 个位置。${correctCount === this.correctOrder.length ? '点击下方“重新打乱”可以再练一次。' : '读一读每一步下面的解释，再试一次。'}</div>
      </div>
      ${a.conclusion ? `<div class="conclusion-box">${esc(a.conclusion)}</div>` : ''}` : '';
    this.root.innerHTML = `
      <p class="widget-prompt">${esc(a.prompt || '')}</p>
      <div class="seq-board">
        <div class="seq-col" data-seq-drop="pool">
          <div class="seq-col-head"><span>打乱顺序的步骤</span><span>${this.pool.length} 项</span></div>
          <div class="seq-pool">${poolHtml}</div>
        </div>
        <div class="seq-col" data-seq-drop="seq">
          <div class="seq-col-head"><span>我的排序</span><span>${this.seq.length} / ${this.correctOrder.length}</span></div>
          <div class="seq-slots">${slotsHtml}</div>
        </div>
      </div>
      ${resultHtml}
      <div class="widget-actions">
        <button type="button" class="btn btn-primary" data-action="check" ${this.seq.length < this.correctOrder.length || this.checked ? 'disabled' : ''}>检查顺序</button>
        ${this.seq.length < this.correctOrder.length && !this.checked ? `<span class="widget-hint">还有 ${this.correctOrder.length - this.seq.length} 个步骤没有排入。</span>` : ''}
        <span class="spacer"></span>
        <button type="button" class="btn btn-secondary" data-action="reset">重新打乱</button>
      </div>`;
    this.bind();
  }

  addStep(id, atIndex = null) {
    if (this.checked || !this.stepMap.has(id) || this.seq.includes(id)) return;
    this.pool = this.pool.filter((x) => x !== id);
    if (atIndex === null || atIndex < 0 || atIndex > this.seq.length) this.seq.push(id);
    else this.seq.splice(atIndex, 0, id);
    this.render();
  }

  moveStep(from, to) {
    if (this.checked || from < 0 || from >= this.seq.length || to < 0 || to >= this.seq.length || from === to) return;
    const [id] = this.seq.splice(from, 1);
    this.seq.splice(to, 0, id);
    this.render();
  }

  removeStep(index) {
    if (this.checked) return;
    const [id] = this.seq.splice(index, 1);
    if (id) this.pool.unshift(id);
    this.render();
  }

  bind() {
    const root = this.root;
    root.querySelectorAll('[data-pool-id]').forEach((el) => {
      const id = el.dataset.poolId;
      el.addEventListener('click', () => this.addStep(id));
      el.addEventListener('dragstart', (e) => {
        if (this.checked) { e.preventDefault(); return; }
        this.dragData = { type: 'pool', id };
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', id);
      });
      el.addEventListener('dragend', () => root.querySelectorAll('.drop-ready').forEach((z) => z.classList.remove('drop-ready')));
    });
    root.querySelectorAll('[data-seq-index]').forEach((el) => {
      const index = Number(el.dataset.seqIndex);
      el.addEventListener('dragstart', (e) => {
        if (this.checked || e.target.closest('button')) { e.preventDefault(); return; }
        this.dragData = { type: 'seq', index };
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', `seq:${index}`);
      });
      el.addEventListener('dragend', () => root.querySelectorAll('.drop-ready').forEach((z) => z.classList.remove('drop-ready')));
      el.addEventListener('dragover', (e) => {
        if (this.checked) return;
        e.preventDefault();
        el.classList.add('drop-ready');
      });
      el.addEventListener('dragleave', () => el.classList.remove('drop-ready'));
      el.addEventListener('drop', (e) => {
        if (this.checked) return;
        e.preventDefault();
        e.stopPropagation();
        el.classList.remove('drop-ready');
        const data = this.dragData;
        if (data && data.type === 'pool') this.addStep(data.id, index);
        else if (data && data.type === 'seq') this.moveStep(data.index, index);
        this.dragData = null;
      });
    });
    root.querySelectorAll('[data-seq-drop]').forEach((zone) => {
      zone.addEventListener('dragover', (e) => {
        if (this.checked) return;
        e.preventDefault();
        zone.classList.add('drop-ready');
      });
      zone.addEventListener('dragleave', (e) => {
        if (!zone.contains(e.relatedTarget)) zone.classList.remove('drop-ready');
      });
      zone.addEventListener('drop', (e) => {
        if (this.checked) return;
        e.preventDefault();
        zone.classList.remove('drop-ready');
        const data = this.dragData;
        this.dragData = null;
        if (!data) return;
        if (zone.dataset.seqDrop === 'seq' && data.type === 'pool') this.addStep(data.id);
        else if (zone.dataset.seqDrop === 'seq' && data.type === 'seq') this.moveStep(data.index, this.seq.length - 1);
        else if (zone.dataset.seqDrop === 'pool' && data.type === 'seq') this.removeStep(data.index);
      });
    });
    root.querySelectorAll('[data-move]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.index);
        this.moveStep(i, btn.dataset.move === 'up' ? i - 1 : i + 1);
      });
    });
    root.querySelectorAll('[data-remove]').forEach((btn) => {
      btn.addEventListener('click', () => this.removeStep(Number(btn.dataset.remove)));
    });
    const checkBtn = root.querySelector('[data-action="check"]');
    if (checkBtn) {
      checkBtn.addEventListener('click', () => {
        if (this.checked || this.seq.length < this.correctOrder.length) return;
        this.checked = true;
        const correct = this.correctOrder.filter((id, i) => this.seq[i] === id).length;
        this.render();
        this.onComplete({ allCorrect: correct === this.correctOrder.length, correct, total: this.correctOrder.length });
      });
    }
    const resetBtn = root.querySelector('[data-action="reset"]');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        let shuffled = shuffle(this.allIds);
        if (shuffled.length > 1 && shuffled.join('|') === this.correctOrder.join('|')) shuffled = [...shuffled.slice(1), shuffled[0]];
        this.pool = shuffled;
        this.seq = [];
        this.checked = false;
        this.render();
      });
    }
  }
}

// ============================================================================
// 4. 分支对话
// ============================================================================
class BranchDialogueWidget {
  constructor(container, activity, onComplete) {
    this.root = container;
    this.activity = activity;
    this.onComplete = onComplete;
    this.nodes = activity.nodes || {};
    this.start = this.nodes[activity.start] ? activity.start : Object.keys(this.nodes)[0];
    this.maxScore = Number(activity.maxScore || 1);
    this.current = this.start;
    this.score = 0;
    this.ended = false;
    this.transcript = [];
    this.pushCharacter(this.start);
    this.render();
  }

  pushCharacter(nodeId) {
    const node = this.nodes[nodeId];
    if (!node) return;
    this.transcript.push({ type: 'character', text: node.text || '', speaker: node.speaker || this.activity.character?.name || '' });
    if (node.ending || !(node.options || []).length) this.ended = true;
  }

  choose(optionIndex) {
    if (this.ended) return;
    const node = this.nodes[this.current];
    const opt = (node.options || [])[optionIndex];
    if (!opt) return;
    this.transcript.push({ type: 'student', text: opt.text });
    const gained = Number(opt.score || 0);
    this.score += gained;
    if (opt.feedback) this.transcript.push({ type: 'feedback', text: opt.feedback, good: gained > 0 });
    if (opt.next && this.nodes[opt.next]) {
      this.current = opt.next;
      this.pushCharacter(opt.next);
    } else {
      this.ended = true;
    }
    this.render();
    if (this.ended) {
      const nodeEnd = this.nodes[this.current];
      this.onComplete({ success: Boolean(nodeEnd?.success), score: this.score, maxScore: this.maxScore });
    }
  }

  render() {
    const a = this.activity;
    const ch = a.character || {};
    const node = this.nodes[this.current] || {};
    const rows = this.transcript.map((entry) => {
      if (entry.type === 'student') {
        return `<div class="bubble-row student"><div class="bubble">${esc(entry.text)}</div></div>`;
      }
      if (entry.type === 'feedback') {
        return `<div class="bubble-feedback ${entry.good ? '' : 'bad'}">${entry.good ? '👍 ' : '💡 '}${esc(entry.text)}</div>`;
      }
      return `<div class="bubble-row"><div class="bubble-avatar" aria-hidden="true">${esc(ch.emoji || '🙂')}</div><div class="bubble">${esc(entry.text)}</div></div>`;
    }).join('');
    let footer = '';
    if (this.ended) {
      const success = Boolean(node.success);
      footer = `
        <div class="dialogue-ending ${success ? 'success' : 'fail'}">
          <div class="dialogue-ending-title">${success ? '🎉 成功达成！' : '💡 还可以再试一次'}</div>
          <div class="dialogue-ending-text">${esc(node.summary || (success ? '你的表达有理有据，成功解决了问题。' : '再看看前面的反馈，换一种说法试试。'))}</div>
        </div>`;
    } else {
      const options = (node.options || []).map((opt, i) => `<button type="button" class="option-btn" data-option="${i}">${esc(opt.text)}</button>`).join('');
      footer = `<div class="dialogue-options"><div class="dialogue-options-label">轮到你了，你会怎么说？</div>${options}</div>`;
    }
    this.root.innerHTML = `
      <div class="dialogue-box">
        <div class="dialogue-top">
          <div class="dialogue-avatar" aria-hidden="true">${esc(ch.emoji || '🙂')}</div>
          <div class="dialogue-who">${esc(ch.name || '对话角色')}<small>${esc(ch.role || '')}${a.scene ? ` · ${esc(a.scene)}` : ''}</small></div>
          <div class="dialogue-score" data-score>得分 ${fmtTrim(this.score, 1)} / ${fmtTrim(this.maxScore, 1)}</div>
        </div>
        <div class="chat-log" data-chat>${rows}</div>
        ${footer}
      </div>
      ${this.ended ? `<div class="widget-actions"><button type="button" class="btn btn-primary" data-action="restart">重新对话</button></div>` : ''}
      ${this.ended && a.conclusion ? `<div class="conclusion-box">${esc(a.conclusion)}</div>` : ''}`;
    this.bind();
    const chat = this.root.querySelector('[data-chat]');
    if (chat) window.setTimeout(() => { chat.scrollTop = chat.scrollHeight; }, 0);
  }

  bind() {
    this.root.querySelectorAll('[data-option]').forEach((btn) => {
      btn.addEventListener('click', () => this.choose(Number(btn.dataset.option)));
    });
    const restart = this.root.querySelector('[data-action="restart"]');
    if (restart) {
      restart.addEventListener('click', () => {
        this.current = this.start;
        this.score = 0;
        this.ended = false;
        this.transcript = [];
        this.pushCharacter(this.start);
        this.render();
      });
    }
  }
}

// ============================================================================
// 入口
// ============================================================================
export function mountActivity(container, activity, { onComplete } = {}) {
  const cb = typeof onComplete === 'function' ? onComplete : () => {};
  try {
    switch (activity.type) {
      case 'classify':
        return new ClassifyWidget(container, activity, cb);
      case 'scale_lab':
        return new ScaleLabWidget(container, activity, cb);
      case 'sequence_builder':
        return new SequenceBuilderWidget(container, activity, cb);
      case 'branch_dialogue':
        return new BranchDialogueWidget(container, activity, cb);
      default:
        container.innerHTML = `<div class="callout callout-warn">暂不支持这种互动类型：${esc(activity.type)}。你仍然可以阅读题干，或请老师检查学习包内容。</div>`;
        return null;
    }
  } catch (err) {
    console.error('互动组件加载失败', err);
    container.innerHTML = `<div class="callout callout-error">这个互动活动加载失败了，请刷新页面重试，或联系老师检查学习包内容。</div>`;
    return null;
  }
}

// 供其余模块复用：轻提示
export function notify(message, type = '') {
  toast(message, type);
}
