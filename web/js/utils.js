// 通用前端小工具。

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

export function uid(prefix = 'id') {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

export function shuffle(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function letter(index) {
  return String.fromCharCode(65 + Number(index));
}

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function formatLocalTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  const base = `${sameYear ? '' : `${date.getFullYear()}年`}${date.getMonth() + 1}月${date.getDate()}日 ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  return base;
}

export function truncate(text, max = 80) {
  const str = String(text ?? '');
  return str.length > max ? `${str.slice(0, max)}……` : str;
}

export function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------- Toast ----------
let toastTimer = null;
export function toast(message, type = '', duration = 3400) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`.trim();
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.textContent = message;
  root.appendChild(el);
  window.setTimeout(() => {
    el.style.transition = 'opacity .25s ease, transform .25s ease';
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    window.setTimeout(() => el.remove(), 260);
  }, duration);
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    while (root.children.length > 4) root.firstElementChild.remove();
  }, duration + 500);
}

// ---------- Modal ----------
let modalKeyHandler = null;
export function openModal(html, { onMount, onClose, wide = false } = {}) {
  const root = document.getElementById('modal-root');
  if (!root) return;
  closeModal();
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `<div class="modal ${wide ? 'modal-wide' : ''}" role="dialog" aria-modal="true">${html}</div>`;
  const close = () => {
    if (modalKeyHandler) {
      document.removeEventListener('keydown', modalKeyHandler);
      modalKeyHandler = null;
    }
    backdrop.remove();
    if (onClose) onClose();
  };
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) close();
  });
  modalKeyHandler = (e) => {
    if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', modalKeyHandler);
  root.appendChild(backdrop);
  backdrop.querySelectorAll('[data-modal-close]').forEach((btn) => btn.addEventListener('click', close));
  const modalEl = backdrop.querySelector('.modal');
  if (onMount) onMount(modalEl, close);
  const focusable = modalEl.querySelector('textarea, input, select, button:not([data-modal-close])');
  if (focusable) window.setTimeout(() => focusable.focus(), 30);
  return close;
}

export function closeModal() {
  const root = document.getElementById('modal-root');
  if (root) root.innerHTML = '';
  if (modalKeyHandler) {
    document.removeEventListener('keydown', modalKeyHandler);
    modalKeyHandler = null;
  }
}

export function confirmDialog({ title, message, confirmText = '确定', cancelText = '取消', danger = false }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    openModal(
      `
      <div class="modal-head">
        <div>
          <h2 class="modal-title">${esc(title)}</h2>
        </div>
        <button type="button" class="modal-close" data-modal-close aria-label="关闭">×</button>
      </div>
      <p class="modal-text">${message}</p>
      <div class="modal-actions">
        <button type="button" class="btn btn-secondary" data-modal-close>${esc(cancelText)}</button>
        <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="confirm-ok">${esc(confirmText)}</button>
      </div>
      `,
      {
        onMount(modal, close) {
          modal.querySelector('#confirm-ok').addEventListener('click', () => {
            finish(true);
            close();
          });
          modal.querySelectorAll('[data-modal-close]').forEach((btn) => btn.addEventListener('click', () => finish(false)));
        },
        onClose() {
          finish(false);
        },
      },
    );
  });
}

// ---------- 本地进度存储 ----------
export function loadProgress(packId) {
  try {
    const raw = window.localStorage.getItem(`sciquest:progress:${packId}`);
    if (!raw) return { activities: {}, questions: {} };
    const data = JSON.parse(raw);
    return {
      activities: data && typeof data.activities === 'object' ? data.activities : {},
      questions: data && typeof data.questions === 'object' ? data.questions : {},
    };
  } catch {
    return { activities: {}, questions: {} };
  }
}

export function saveProgress(packId, progress) {
  try {
    window.localStorage.setItem(`sciquest:progress:${packId}`, JSON.stringify(progress));
  } catch {
    // 隐私模式或存储已满时静默失败，不影响当次学习
  }
}

export function safeText(value) {
  return String(value ?? '').replace(/\r\n/g, '\n');
}

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}
