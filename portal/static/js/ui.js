// UI-утилиты: форматирование, значки статусов, тосты, модальные окна.
import { icon } from './icons.js';

export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const moneyCache = new Map();
export function fmtMoney(value, { kopecks = 'auto' } = {}) {
  const num = Number(value || 0);
  const rounded = Math.round(num * 100) / 100;
  const needKop = kopecks === true || (kopecks === 'auto' && Math.abs(rounded - Math.round(rounded)) > 0.004);
  const key = needKop ? '2' : '0';
  if (!moneyCache.has(key)) {
    moneyCache.set(key, new Intl.NumberFormat('ru-RU', {
      style: 'currency', currency: 'RUB',
      minimumFractionDigits: needKop ? 2 : 0, maximumFractionDigits: 2,
    }));
  }
  return moneyCache.get(key).format(rounded);
}

const numberFmt = new Intl.NumberFormat('ru-RU');
export function fmtNumber(value) {
  return numberFmt.format(Number(value || 0));
}

function toDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function fmtDate(value) {
  const d = toDate(value);
  return d ? d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—';
}

export function fmtDateLong(value) {
  const d = toDate(value);
  return d ? d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }) : '—';
}

export function fmtDateShort(value) {
  const d = toDate(value);
  return d ? d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }).replace('.', '') : '—';
}

export function fmtTime(value) {
  const d = toDate(value);
  return d ? d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '—';
}

export function fmtDateTime(value) {
  const d = toDate(value);
  if (!d) return '—';
  return `${d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' })}, ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
}

export function plural(n, forms) {
  const abs = Math.abs(Number(n || 0));
  const n100 = abs % 100;
  const n10 = abs % 10;
  if (n100 >= 11 && n100 <= 19) return forms[2];
  if (n10 === 1) return forms[0];
  if (n10 >= 2 && n10 <= 4) return forms[1];
  return forms[2];
}

export function initials(name) {
  const clean = String(name || '').replace(/^(ООО|АО|ПАО|ЗАО|ИП)\s*/i, '').replace(/[«»"]/g, '').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (!parts.length) return '—';
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return clean.slice(0, 2).toUpperCase();
}

export function debounce(fn, delay = 300) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

// ---------------------------------------------------------------------------
// Бейджи и статусы
// ---------------------------------------------------------------------------

const STATUS_TONES = {
  new: 'blue', confirmed: 'indigo', processing: 'amber', ready: 'violet',
  shipped: 'teal', delivered: 'green', cancelled: 'red',
  sent: 'green', failed: 'red', pending: 'amber',
};

export function badge(tone, label, { dot = true } = {}) {
  return `<span class="badge badge--${esc(tone)}">${dot ? '<span class="badge-dot"></span>' : ''}${esc(label)}</span>`;
}

export function statusBadge(status, label) {
  return badge(STATUS_TONES[status] || 'gray', label || status);
}

export function exportBadge(status, label) {
  return badge(STATUS_TONES[status] || 'gray', label || status);
}

export function stockTone(status) {
  return status === 'out' ? 'gray' : status === 'low' ? 'amber' : 'green';
}

export function stockText(status, qty) {
  if (status === 'out') return 'Под заказ';
  if (status === 'low') return `Мало · ${fmtNumber(qty)} шт`;
  return `В наличии · ${fmtNumber(qty)} шт`;
}

export function stockBadge(item, { withQty = true } = {}) {
  const tone = stockTone(item.stock_status || (item.stock_qty > 0 ? 'in_stock' : 'out'));
  const qty = item.stock_qty ?? item.qty ?? 0;
  let text = item.stock_status === 'out' || qty <= 0 ? 'Под заказ' : item.stock_status === 'low' || qty <= 20 ? 'Мало на складе' : 'В наличии';
  if (withQty && qty > 0) text += ` · ${fmtNumber(qty)} шт`;
  return `<span class="stock stock--${tone}"><span class="stock-dot"></span>${esc(text)}</span>`;
}

export function discountLabel(percent) {
  const n = Number(percent || 0);
  return `${String(Number(n.toFixed(1))).replace('.', ',')}%`;
}

// ---------------------------------------------------------------------------
// Тосты
// ---------------------------------------------------------------------------

export function toast(message, type = 'success', title = '') {
  const stack = document.getElementById('toasts');
  if (!stack) return;
  const icons = { success: 'check-circle', error: 'alert-circle', warning: 'alert-triangle', info: 'info' };
  const titles = { success: 'Готово', error: 'Ошибка', warning: 'Обратите внимание', info: 'Информация' };
  const el = document.createElement('div');
  el.className = `toast toast--${type}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.innerHTML = `<span class="toast-icon">${icon(icons[type] || 'info', 20)}</span>
    <div class="toast-content"><div class="toast-title">${esc(title || titles[type] || '')}</div><div class="toast-text">${esc(message)}</div></div>
    <button type="button" class="toast-close" aria-label="Закрыть уведомление">${icon('x', 16)}</button>`;
  stack.appendChild(el);
  requestAnimationFrame(() => el.classList.add('is-visible'));
  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    el.classList.remove('is-visible');
    setTimeout(() => el.remove(), 220);
  };
  el.querySelector('.toast-close').addEventListener('click', remove);
  setTimeout(remove, type === 'error' ? 6500 : 4500);
}

// ---------------------------------------------------------------------------
// Модальные окна
// ---------------------------------------------------------------------------

const modalStack = [];

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && modalStack.length) {
    const top = modalStack[modalStack.length - 1];
    if (top.dismissible) top.close();
  }
  if (event.key === 'Tab' && modalStack.length) {
    const topEl = modalStack[modalStack.length - 1].el;
    const focusables = [...topEl.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
      .filter((el) => el.offsetParent !== null);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
});

export function openModal({
  title = '', subtitle = '', content = '', footer = '', size = 'md', className = '',
  dismissible = true, onClose = null,
} = {}) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  const dialog = document.createElement('div');
  dialog.className = `modal modal--${size} ${className}`.trim();
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.innerHTML = `
    <div class="modal-head">
      <div class="modal-heading">
        <h2 class="modal-title">${esc(title)}</h2>
        ${subtitle ? `<p class="modal-subtitle">${esc(subtitle)}</p>` : ''}
      </div>
      <button type="button" class="icon-btn modal-close" aria-label="Закрыть окно">${icon('x', 20)}</button>
    </div>
    <div class="modal-body">${content}</div>
    ${footer ? `<div class="modal-foot">${footer}</div>` : ''}`;
  overlay.appendChild(dialog);
  document.body.appendChild(overlay);
  document.body.classList.add('modal-open');

  let closed = false;
  const entry = { close, dismissible, el: dialog };
  modalStack.push(entry);

  function close() {
    if (closed) return;
    closed = true;
    const idx = modalStack.indexOf(entry);
    if (idx >= 0) modalStack.splice(idx, 1);
    overlay.classList.remove('is-open');
    if (!modalStack.length) document.body.classList.remove('modal-open');
    setTimeout(() => overlay.remove(), 180);
    if (onClose) onClose();
  }

  dialog.querySelector('.modal-close').addEventListener('click', close);
  overlay.addEventListener('mousedown', (event) => {
    if (event.target === overlay && dismissible) close();
  });
  requestAnimationFrame(() => {
    overlay.classList.add('is-open');
    const focusTarget = dialog.querySelector('[data-autofocus]')
      || dialog.querySelector('.modal-body input:not([type=hidden]):not([disabled]), .modal-body select, .modal-body textarea, .modal-foot .btn--primary, .modal-body .btn--primary');
    if (focusTarget) focusTarget.focus({ preventScroll: true });
  });

  return { el: dialog, overlay, body: dialog.querySelector('.modal-body'), foot: dialog.querySelector('.modal-foot'), close };
}

export function confirmDialog({
  title = 'Подтвердите действие', message = '', confirmLabel = 'Подтвердить', cancelLabel = 'Отмена', danger = false,
} = {}) {
  return new Promise((resolve) => {
    let result = false;
    const modal = openModal({
      title, size: 'sm', dismissible: true,
      onClose: () => resolve(result),
      content: `<div class="confirm-body">
        <span class="confirm-icon ${danger ? 'confirm-icon--danger' : ''}">${icon(danger ? 'alert-triangle' : 'info', 24)}</span>
        <p class="confirm-text">${esc(message)}</p>
      </div>
      <div class="confirm-actions">
        <button type="button" class="btn btn--ghost" data-cancel>${esc(cancelLabel)}</button>
        <button type="button" class="btn ${danger ? 'btn--danger' : 'btn--primary'}" data-confirm data-autofocus>${esc(confirmLabel)}</button>
      </div>`,
    });
    modal.el.querySelector('[data-cancel]').addEventListener('click', () => modal.close());
    modal.el.querySelector('[data-confirm]').addEventListener('click', () => { result = true; modal.close(); });
  });
}

// ---------------------------------------------------------------------------
// Кнопки, заглушки, скелетоны
// ---------------------------------------------------------------------------

export function setBusy(button, busy, busyLabel = 'Подождите…') {
  if (!button) return;
  if (busy) {
    if (!button.dataset.originalHtml) button.dataset.originalHtml = button.innerHTML;
    button.disabled = true;
    button.classList.add('is-busy');
    button.innerHTML = `<span class="spinner spinner--sm"></span><span>${esc(busyLabel)}</span>`;
  } else {
    button.disabled = false;
    button.classList.remove('is-busy');
    if (button.dataset.originalHtml) {
      button.innerHTML = button.dataset.originalHtml;
      delete button.dataset.originalHtml;
    }
  }
}

export function errorAlert(message) {
  return `<div class="alert alert--error" role="alert">${icon('alert-circle', 18)}<span>${esc(message)}</span></div>`;
}

export function emptyState({ iconName = 'package', title, text = '', actionHtml = '' }) {
  return `<div class="empty-state">
    <div class="empty-icon">${icon(iconName, 30)}</div>
    <h3 class="empty-title">${esc(title)}</h3>
    ${text ? `<p class="empty-text">${esc(text)}</p>` : ''}
    ${actionHtml ? `<div class="empty-action">${actionHtml}</div>` : ''}
  </div>`;
}

export function skeletonProductCards(count = 6) {
  return Array.from({ length: count }, () => `
    <div class="product-card product-card--skeleton" aria-hidden="true">
      <div class="sk sk-line sk-w40"></div>
      <div class="sk sk-line sk-w70 sk-tall"></div>
      <div class="sk sk-line sk-w90"></div>
      <div class="sk sk-line sk-w55"></div>
      <div class="sk-row"><div class="sk sk-line sk-w35 sk-tall"></div><div class="sk sk-btn"></div></div>
    </div>`).join('');
}

export function applyFieldErrors(form, fields = {}) {
  if (!form) return;
  form.querySelectorAll('.field.has-error').forEach((el) => el.classList.remove('has-error'));
  form.querySelectorAll('.field-error').forEach((el) => el.remove());
  let first = null;
  for (const [name, message] of Object.entries(fields || {})) {
    const input = form.querySelector(`[name="${CSS.escape(name)}"]`);
    if (!input) continue;
    const field = input.closest('.field') || input.parentElement;
    field.classList.add('has-error');
    const note = document.createElement('div');
    note.className = 'field-error';
    note.textContent = message;
    field.appendChild(note);
    if (!first) first = input;
  }
  if (first) first.focus({ preventScroll: false });
}

export function clearFieldErrors(form) {
  if (!form) return;
  form.querySelectorAll('.field.has-error').forEach((el) => el.classList.remove('has-error'));
  form.querySelectorAll('.field-error').forEach((el) => el.remove());
}

export function formToObject(form) {
  const result = {};
  const fd = new FormData(form);
  for (const [key, value] of fd.entries()) {
    result[key] = typeof value === 'string' ? value.trim() : value;
  }
  return result;
}
