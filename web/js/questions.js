// 分层练习：单选题、开放题自动批改、评分点反馈与多轮追问。
import { api } from './api.js';
import { esc, letter, toast } from './utils.js';

const MAX_FOLLOWUPS = 2;

function graderLabel(res) {
  if (!res) return '';
  if (res.graded_by === 'llm') return `大模型批改${res.llm_model ? ` · ${res.llm_model}` : ''}`;
  if (res.graded_by === 'local-fallback') return '本地评分点批改（大模型暂不可用）';
  return res.type === 'single_choice' ? '即时反馈' : '本地评分点批改';
}

function evalTone(res) {
  if (!res) return '';
  if (res.type === 'single_choice') return res.correct ? '' : 'partial';
  const ratio = res.max_score > 0 ? res.score / res.max_score : 0;
  if (ratio >= 0.999) return '';
  if (ratio >= 0.6) return 'partial';
  if (ratio > 0) return 'low';
  return 'bad';
}

function newState() {
  return {
    selected: null,
    locked: false,
    submitted: false,
    firstChoiceCorrect: null,
    originalAnswer: '',
    result: null,
    chat: [],
    followupUsed: 0,
    showExplanation: false,
    loading: false,
    replying: false,
    draftReply: '',
    error: '',
  };
}

export class QuestionsSection {
  constructor(container, pack, { progress, onProgressChange } = {}) {
    this.container = container;
    this.pack = pack;
    this.questions = pack.questions || [];
    this.progress = progress || { activities: {}, questions: {} };
    this.onProgressChange = typeof onProgressChange === 'function' ? onProgressChange : () => {};
    this.states = new Map();
    this.filter = 'all';
    this.questions.forEach((q) => this.states.set(q.id, newState()));
    this.renderShell();
    this.renderAllCards();
    this.bindToolbar();
  }

  isDone(qid) {
    const state = this.states.get(qid);
    return Boolean(state?.submitted || this.progress.questions?.[qid]?.done);
  }

  renderShell() {
    const levels = ['基础', '进阶', '挑战'];
    const counts = Object.fromEntries(levels.map((lv) => [lv, this.questions.filter((q) => q.level === lv).length]));
    const filters = [`<button type="button" class="filter-btn active" data-filter="all">全部 ${this.questions.length}</button>`]
      .concat(levels.filter((lv) => counts[lv] > 0).map((lv) => `<button type="button" class="filter-btn" data-filter="${lv}">${lv} ${counts[lv]}</button>`))
      .join('');
    this.container.innerHTML = `
      <div class="questions-toolbar" role="group" aria-label="按难度筛选题目">${filters}</div>
      <div class="q-list" id="q-list"></div>
      <div class="callout callout-info" style="margin-top:14px">开放题批改看的是“有没有答到评分点”，不是和参考答案逐字一样。先独立作答，再根据反馈补充；遇到追问时，试着把理由说清楚，而不是只写一个结论。</div>`;
    this.listEl = this.container.querySelector('#q-list');
  }

  bindToolbar() {
    this.container.querySelectorAll('.filter-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.filter = btn.dataset.filter;
        this.container.querySelectorAll('.filter-btn').forEach((b) => b.classList.toggle('active', b === btn));
        this.applyFilter();
      });
    });
  }

  applyFilter() {
    this.listEl.querySelectorAll('.q-card').forEach((card) => {
      const level = card.dataset.level;
      card.classList.toggle('q-filter-hidden', this.filter !== 'all' && level !== this.filter);
    });
  }

  renderAllCards() {
    this.listEl.innerHTML = '';
    this.questions.forEach((q, idx) => {
      const article = document.createElement('article');
      article.className = 'q-card';
      article.id = `q-${q.id}`;
      article.dataset.qid = q.id;
      article.dataset.level = q.level || '基础';
      this.listEl.appendChild(article);
      this.renderCard(q, idx + 1);
    });
    this.applyFilter();
  }

  renderCard(q, number) {
    const article = this.listEl.querySelector(`[data-qid="${CSS.escape(q.id)}"]`);
    if (!article) return;
    const state = this.states.get(q.id);
    const done = this.isDone(q.id);
    article.classList.toggle('done', done);
    const isChoice = q.type === 'single_choice';
    const head = `
      <div class="q-head">
        <span class="q-num">第 ${number} 题</span>
        <span class="chip q-level-${esc(q.level || '基础')}">${esc(q.level || '基础')}</span>
        <span class="chip q-type">${isChoice ? '单选题' : '开放题'}</span>
        <span class="chip q-kind">${esc(q.kind || '')}</span>
        ${done ? '<span class="q-done-mark">已作答 ✓</span>' : ''}
      </div>`;
    const context = q.context ? `<div class="q-context">${esc(q.context)}</div>` : '';
    if (isChoice) {
      const res = state.result;
      const locked = state.locked;
      const showKey = Boolean(res && (state.showExplanation || res.correct));
      const optionsHtml = (q.options || []).map((opt, i) => {
        let cls = 'q-option';
        let mark = '';
        if (res && res.correct && i === res.correct_index) {
          cls += ' correct';
          mark = '✓';
        } else if (res && !res.correct && i === res.selected_index && state.selected === i) {
          cls += ' wrong';
          mark = '✗';
        } else if (showKey && i === res.correct_index) {
          cls += ' correct';
          mark = '✓';
        } else if (state.selected === i) {
          cls += ' selected';
        }
        if (locked || state.loading) cls += ' disabled';
        return `<button type="button" class="${cls}" data-option="${i}" ${locked || state.loading ? 'disabled' : ''} aria-pressed="${state.selected === i}">
          <span class="q-option-letter">${letter(i)}</span>
          <span class="q-option-text">${esc(opt)}</span>
          <span class="q-option-mark">${mark}</span>
        </button>`;
      }).join('');
      let evalHtml = '';
      if (res) {
        const explanation = res.explanation || q.explanation || '';
        evalHtml = `
          <div class="eval-panel ${evalTone(res)}">
            <div class="eval-top">
              <span class="score-pill">${res.correct ? '✓ 正确' : '再想一想'}</span>
              <span class="eval-level">${esc(res.level || '')}</span>
              <span class="eval-by">${esc(graderLabel(res))}</span>
            </div>
            <div class="eval-feedback">${esc(res.feedback || '')}</div>
            ${res.follow_up ? `<div class="explanation-box"><strong>想一想：</strong>${esc(res.follow_up)}</div>` : ''}
            ${state.showExplanation || res.correct ? `<div class="explanation-box"><strong>解析：</strong>${esc(explanation)}</div>` : ''}
          </div>`;
      }
      const errorHtml = state.error ? `<div class="callout callout-error" style="margin-top:10px">${esc(state.error)}</div>` : '';
      const actions = locked
        ? '<div class="q-actions"><span class="widget-hint">这道题已经答对啦。试着用一句话说出你选择它的依据吧。</span></div>'
        : `<div class="q-actions">
            <button type="button" class="btn btn-primary" data-action="submit-choice" ${state.selected === null || state.loading ? 'disabled' : ''}>${state.loading ? '批改中…' : (res && !res.correct ? '再提交一次' : '提交答案')}</button>
            ${res && !res.correct && !state.showExplanation ? '<button type="button" class="btn btn-ghost btn-sm" data-action="show-explanation">查看解析</button>' : ''}
            <span class="spacer"></span>
            <span class="widget-hint">${state.selected === null ? '先选一个你认为正确的选项。' : `你选择了 ${letter(state.selected)}。`}</span>
          </div>`;
      article.innerHTML = `${head}<div class="q-body">${context}<div class="q-stem">${esc(q.stem)}</div><div class="q-options">${optionsHtml}</div>${evalHtml}${errorHtml}${actions}</div>`;
      this.bindChoice(q, article, state);
    } else {
      const res = state.result;
      const errorHtml = state.error ? `<div class="callout callout-error" style="margin-top:10px">${esc(state.error)}</div>` : '';
      if (!res) {
        article.innerHTML = `${head}
          <div class="q-body">
            ${context}
            <div class="q-stem">${esc(q.stem)}</div>
            <div class="q-answer-zone">
              <textarea class="textarea q-textarea" data-role="answer" placeholder="先写下你的想法：可以用“因为……所以……”把你的理由说清楚。" ${state.loading ? 'disabled' : ''}>${esc(state.originalAnswer)}</textarea>
            </div>
            ${errorHtml}
            <div class="q-actions">
              <button type="button" class="btn btn-primary" data-action="submit-open" ${state.loading ? 'disabled' : ''}>${state.loading ? '<span class="mini-spinner" aria-hidden="true"></span> 正在批改…' : '提交并批改'}</button>
              <span class="spacer"></span>
              <span class="widget-hint">评分点会告诉你：答到了什么、还缺什么。</span>
            </div>
          </div>`;
        this.bindOpenInitial(q, article, state);
      } else {
        const rubricHtml = (res.rubric || []).map((r) => {
          const evidence = r.hit && r.evidence ? `<span class="rubric-evidence">答到：${esc(r.evidence)}</span>` : (!r.hit && r.hint ? `<span class="rubric-evidence">提示：${esc(r.hint)}</span>` : '');
          return `<div class="rubric-item ${r.hit ? 'hit' : 'miss'}"><span class="rubric-mark">${r.hit ? '✓' : '○'}</span><span><span class="rubric-point">${esc(r.point)}</span>${evidence}</span></div>`;
        }).join('');
        const misconceptions = (res.misconceptions || []).length
          ? `<div class="eval-misconception"><strong>需要澄清的地方</strong>${(res.misconceptions || []).map((m) => `<div>${esc(m.feedback || '')}</div>`).join('')}</div>`
          : '';
        const noteHtml = res.note ? `<div class="eval-note">${esc(res.note)}</div>` : '';
        const evalHtml = `
          <div class="eval-panel ${evalTone(res)}" data-eval>
            <div class="eval-top">
              <span class="score-pill">${Number(res.score)}<small>/ ${Number(res.max_score)} 分</small></span>
              <span class="eval-level">${esc(res.level || '')}</span>
              <span class="eval-by">${esc(graderLabel(res))}</span>
            </div>
            ${noteHtml}
            <div class="rubric-list">${rubricHtml}</div>
            <div class="eval-feedback">${esc(res.feedback || '')}</div>
            ${misconceptions}
          </div>`;
        let followHtml = '';
        if (state.chat.length || res.follow_up) {
          const bubbles = state.chat.map((msg) => {
            if (msg.role === 'student') {
              return `<div class="bubble-row student"><div class="bubble">${esc(msg.content)}</div></div>`;
            }
            return `<div class="bubble-row tutor"><div class="bubble-avatar" aria-hidden="true">🧑‍🏫</div><div class="bubble">${esc(msg.content)}</div></div>`;
          }).join('');
          const canReply = res.follow_up && state.followupUsed < MAX_FOLLOWUPS;
          let replyArea = '';
          if (state.replying) {
            replyArea = `<div class="thinking-line"><span class="mini-spinner" aria-hidden="true"></span> 老师正在看你的补充…</div>`;
          } else if (canReply) {
            const allHit = res.max_score > 0 && res.score >= res.max_score;
            replyArea = `
              <textarea class="textarea followup-input" data-role="reply" placeholder="${allHit ? '继续回答老师的追问，说说你的依据或新情境下的想法…' : '针对老师的追问，补充你的想法（不必重复已经说过的内容）…'}">${esc(state.draftReply)}</textarea>
              <div class="followup-actions">
                <button type="button" class="btn btn-accent btn-sm" data-action="submit-reply">回复追问</button>
                <span class="widget-hint">还可以补充 ${MAX_FOLLOWUPS - state.followupUsed} 次</span>
              </div>`;
          } else if (state.followupUsed >= MAX_FOLLOWUPS) {
            replyArea = '<div class="followup-limit">追问环节已完成（最多补充 2 次）。你可以对照评分点再自查一遍，或者把还想研究的问题带到课堂上。</div>';
          }
          followHtml = `
            <div class="followup-zone" data-followup>
              <div class="followup-zone-title">💬 老师追问</div>
              <div class="chat-log small" data-followup-log>${bubbles}</div>
              ${replyArea}
            </div>`;
        }
        const errorHtml2 = state.error ? `<div class="callout callout-error" style="margin-top:10px">${esc(state.error)}</div>` : '';
        article.innerHTML = `${head}
          <div class="q-body">
            ${context}
            <div class="q-stem">${esc(q.stem)}</div>
            <div class="explanation-box" style="margin-top:11px"><strong>我的首次作答：</strong>${esc(state.originalAnswer)}</div>
            ${evalHtml}${errorHtml2}${followHtml}
          </div>`;
        this.bindOpenFollowup(q, article, state);
      }
    }
  }

  // ---------------- single choice ----------------
  bindChoice(q, article, state) {
    const card = this.listEl.querySelector(`[data-qid="${CSS.escape(q.id)}"]`);
    card.querySelectorAll('[data-option]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (state.locked || state.loading) return;
        state.selected = Number(btn.dataset.option);
        if (state.result && !state.result.correct) {
          state.result = null;
          state.error = '';
          state.showExplanation = false;
        }
        this.renderCard(q, this.questions.findIndex((item) => item.id === q.id) + 1);
      });
    });
    const submitBtn = card.querySelector('[data-action="submit-choice"]');
    if (submitBtn) {
      submitBtn.addEventListener('click', async () => {
        if (state.selected === null || state.loading || state.locked) return;
        state.loading = true;
        state.error = '';
        this.renderCard(q, this.questions.findIndex((item) => item.id === q.id) + 1);
        try {
          const res = await api.grade(this.pack.id, q.id, { selected_index: state.selected });
          state.result = res;
          state.submitted = true;
          state.loading = false;
          if (state.firstChoiceCorrect === null) state.firstChoiceCorrect = Boolean(res.correct);
          if (res.correct) state.locked = true;
          if (res.correct) state.showExplanation = true;
          const prev = this.progress.questions[q.id] || {};
          this.progress.questions[q.id] = {
            done: true,
            firstCorrect: state.firstChoiceCorrect,
            bestScore: res.correct ? 1 : Math.max(Number(prev.bestScore || 0), 0),
            maxScore: 1,
          };
          this.onProgressChange();
        } catch (err) {
          state.loading = false;
          state.error = err.message || '提交失败，请稍后重试。';
          toast(state.error, 'error');
        }
        this.renderCard(q, this.questions.findIndex((item) => item.id === q.id) + 1);
      });
    }
    const showBtn = card.querySelector('[data-action="show-explanation"]');
    if (showBtn) {
      showBtn.addEventListener('click', () => {
        state.showExplanation = true;
        this.renderCard(q, this.questions.findIndex((item) => item.id === q.id) + 1);
      });
    }
  }

  // ---------------- open question: initial ----------------
  bindOpenInitial(q, article, state) {
    const card = this.listEl.querySelector(`[data-qid="${CSS.escape(q.id)}"]`);
    const textarea = card.querySelector('[data-role="answer"]');
    if (textarea && !state.loading) {
      textarea.addEventListener('input', () => { state.originalAnswer = textarea.value; });
    }
    const submitBtn = card.querySelector('[data-action="submit-open"]');
    if (submitBtn) {
      submitBtn.addEventListener('click', async () => {
        if (state.loading) return;
        const text = (state.originalAnswer || '').trim();
        if (!text) {
          toast('请先写下你的想法，再提交批改。', 'error');
          if (textarea) textarea.focus();
          return;
        }
        state.originalAnswer = text;
        state.loading = true;
        state.error = '';
        this.renderCard(q, this.questions.findIndex((item) => item.id === q.id) + 1);
        try {
          const res = await api.grade(this.pack.id, q.id, { answer: state.originalAnswer });
          state.result = res;
          state.submitted = true;
          state.loading = false;
          state.chat = res.follow_up ? [{ role: 'tutor', content: res.follow_up }] : [];
          state.followupUsed = 0;
          this.updateOpenProgress(q, state, res);
        } catch (err) {
          state.loading = false;
          state.error = err.message || '批改失败，请稍后重试。';
          toast(state.error, 'error');
        }
        this.renderCard(q, this.questions.findIndex((item) => item.id === q.id) + 1);
      });
    }
  }

  // ---------------- open question: follow-up ----------------
  bindOpenFollowup(q, article, state) {
    const card = this.listEl.querySelector(`[data-qid="${CSS.escape(q.id)}"]`);
    const textarea = card.querySelector('[data-role="reply"]');
    if (textarea) {
      textarea.addEventListener('input', () => { state.draftReply = textarea.value; });
    }
    const submitBtn = card.querySelector('[data-action="submit-reply"]');
    if (submitBtn) {
      submitBtn.addEventListener('click', async () => {
        if (state.replying) return;
        const text = (state.draftReply || '').trim();
        if (!text) {
          toast('先写下你的补充想法，再回复老师。', 'error');
          if (textarea) textarea.focus();
          return;
        }
        state.replying = true;
        state.error = '';
        const history = state.chat.map((m) => ({ role: m.role, content: m.content }));
        this.renderCard(q, this.questions.findIndex((item) => item.id === q.id) + 1);
        try {
          const res = await api.grade(this.pack.id, q.id, {
            answer: state.originalAnswer,
            reply: text,
            history,
          });
          state.chat.push({ role: 'student', content: text });
          if (res.follow_up) state.chat.push({ role: 'tutor', content: res.follow_up });
          state.followupUsed += 1;
          state.draftReply = '';
          state.result = res;
          state.replying = false;
          this.updateOpenProgress(q, state, res);
        } catch (err) {
          state.replying = false;
          state.error = err.message || '回复失败，请稍后重试。';
          toast(state.error, 'error');
        }
        this.renderCard(q, this.questions.findIndex((item) => item.id === q.id) + 1);
        const log = this.listEl.querySelector(`[data-qid="${CSS.escape(q.id)}"] [data-followup-log]`);
        if (log) log.scrollTop = log.scrollHeight;
      });
    }
  }

  updateOpenProgress(q, state, res) {
    const prev = this.progress.questions[q.id] || {};
    const best = Math.max(Number(prev.bestScore || 0), Number(res.score || 0));
    this.progress.questions[q.id] = {
      done: true,
      bestScore: best,
      maxScore: Number(res.max_score || 0),
      lastLevel: res.level || '',
    };
    this.onProgressChange();
  }
}
