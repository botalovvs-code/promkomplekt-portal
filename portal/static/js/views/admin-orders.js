// Заказы для сотрудников: поиск, фильтры, таблица и переход в карточку.
import { api } from '../api.js';
import { emit } from '../store.js';
import { icon } from '../icons.js';
import {
  esc, fmtMoney, fmtNumber, fmtDateTime, initials, statusBadge, exportBadge,
  plural, debounce, emptyState,
} from '../ui.js';

const STATUS_OPTIONS = [
  ['new', 'Новый'], ['confirmed', 'Подтверждён'], ['processing', 'В сборке'], ['ready', 'Готов к отгрузке'],
  ['shipped', 'Отгружен'], ['delivered', 'Доставлен'], ['cancelled', 'Отменён'],
];
const STATUS_VALUES = STATUS_OPTIONS.map(([v]) => v);
const EXPORT_OPTIONS = [['pending', 'В очереди'], ['sent', 'Передан в 1С'], ['failed', 'Ошибка отправки']];
const EXPORT_VALUES = EXPORT_OPTIONS.map(([v]) => v);

export function renderAdminOrders(root, ctx) {
  const qs = ctx.query;
  const initStatus = STATUS_VALUES.includes(qs.get('status')) ? qs.get('status') : '';
  const initExport = EXPORT_VALUES.includes(qs.get('export')) ? qs.get('export') : '';
  const filters = {
    q: (qs.get('q') || '').trim().slice(0, 120),
    status: initStatus,
    export: initExport,
    page: Math.max(1, parseInt(qs.get('page') || '1', 10) || 1),
  };
  let reqSeq = 0;
  let disposed = false;

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Заказы</h1>
        <p class="page-subtitle" id="admin-orders-subtitle">Заказы клиентов, статусы обработки и передача в 1С:УТ. Нажмите на строку, чтобы открыть карточку.</p>
      </div>
      <div class="page-head-actions">
        <button type="button" class="btn btn--secondary" data-refresh-orders>${icon('refresh', 16)} Обновить</button>
      </div>
    </div>

    <div class="filter-bar">
      <div class="field field--wide">
        <label class="field-label" for="orders-search">Поиск</label>
        <div class="input-wrap">${icon('search', 17)}<input class="input" id="orders-search" type="search" placeholder="Номер заказа, название клиента или ИНН" value="${esc(filters.q)}" autocomplete="off"></div>
      </div>
      <div class="field">
        <label class="field-label" for="orders-status">Статус заказа</label>
        <select class="input" id="orders-status">
          <option value="">Все статусы</option>
          ${STATUS_OPTIONS.map(([v, l]) => `<option value="${v}" ${filters.status === v ? 'selected' : ''}>${l}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label class="field-label" for="orders-export">Передача в 1С</label>
        <select class="input" id="orders-export">
          <option value="">Любой статус</option>
          ${EXPORT_OPTIONS.map(([v, l]) => `<option value="${v}" ${filters.export === v ? 'selected' : ''}>${l}</option>`).join('')}
        </select>
      </div>
      <div class="filter-bar-actions">
        <button type="button" class="btn btn--ghost" data-reset-order-filters>Сбросить</button>
      </div>
    </div>

    <div class="table-card">
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>Заказ</th><th>Клиент</th><th>Состав</th><th class="cell-right">Сумма</th>
              <th>Статус</th><th>1С:УТ</th><th></th>
            </tr>
          </thead>
          <tbody id="admin-orders-body">
            ${[1, 2, 3, 4, 5].map(() => `<tr class="table-skeleton-row"><td colspan="7"><div class="sk sk-line sk-w90" style="margin:0"></div></td></tr>`).join('')}
          </tbody>
        </table>
      </div>
      <div class="table-foot" id="admin-orders-foot"></div>
    </div>`;

  const tbody = root.querySelector('#admin-orders-body');
  const foot = root.querySelector('#admin-orders-foot');
  const subtitle = root.querySelector('#admin-orders-subtitle');
  const searchInput = root.querySelector('#orders-search');
  const statusSelect = root.querySelector('#orders-status');
  const exportSelect = root.querySelector('#orders-export');

  function syncUrl() {
    const p = new URLSearchParams();
    if (filters.q) p.set('q', filters.q);
    if (filters.status) p.set('status', filters.status);
    if (filters.export) p.set('export', filters.export);
    if (filters.page > 1) p.set('page', String(filters.page));
    const q = p.toString();
    window.history.replaceState({}, '', '/admin/orders' + (q ? `?${q}` : ''));
  }

  function rowsSkeleton() {
    tbody.innerHTML = [1, 2, 3, 4, 5, 6].map(() => `
      <tr class="table-skeleton-row">
        <td><div class="sk sk-line sk-w55" style="margin:0 0 7px"></div><div class="sk sk-line sk-w40" style="margin:0;height:9px"></div></td>
        <td><div class="sk sk-line sk-w70" style="margin:0 0 7px"></div><div class="sk sk-line sk-w45" style="margin:0;height:9px"></div></td>
        <td><div class="sk sk-line sk-w60" style="margin:0"></div></td>
        <td><div class="sk sk-line sk-w70" style="margin:0 0 0 auto"></div></td>
        <td><div class="sk sk-line sk-w65" style="margin:0;height:24px;border-radius:999px"></div></td>
        <td><div class="sk sk-line sk-w65" style="margin:0;height:24px;border-radius:999px"></div></td>
        <td></td>
      </tr>`).join('');
    foot.innerHTML = '';
  }

  function rowHtml(o) {
    return `
      <tr class="row-clickable" data-order-link="/admin/orders/${o.id}" tabindex="0">
        <td><div class="cell-main">${esc(o.order_number)}</div><div class="cell-sub">${fmtDateTime(o.created_at)}</div></td>
        <td>
          <div class="ref-cell">
            <span class="avatar avatar--sm">${esc(initials(o.company.name))}</span>
            <div class="ref-cell-text"><div class="cell-main">${esc(o.company.name)}</div><div class="cell-sub">Менеджер: ${esc(o.manager.full_name)}</div></div>
          </div>
        </td>
        <td><span class="cell-sub" style="margin:0">${o.items_count} ${plural(o.items_count, ['позиция', 'позиции', 'позиций'])}<br>${fmtNumber(o.total_units)} ед.</span></td>
        <td class="cell-right"><span class="cell-strong">${fmtMoney(o.total_amount)}</span></td>
        <td>${statusBadge(o.status, o.status_label)}</td>
        <td>
          ${exportBadge(o.export_status, o.export_label)}
          ${o.export_status !== 'sent' && o.export_attempts ? `<div class="cell-sub">попыток: ${o.export_attempts}</div>` : ''}
        </td>
        <td class="cell-actions">${icon('chevron-right', 18, 'muted')}</td>
      </tr>`;
  }

  function paginationHtml(page, pages) {
    if (pages <= 1) return '';
    const nums = [];
    for (let i = 1; i <= pages; i += 1) {
      if (i === 1 || i === pages || Math.abs(i - page) <= 1) nums.push(i);
      else if (nums[nums.length - 1] !== '…') nums.push('…');
    }
    return `<div class="pagination">
      <button type="button" class="page-btn page-btn--nav" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''} aria-label="Предыдущая страница">${icon('chevron-left', 16)}</button>
      ${nums.map((n) => n === '…' ? '<span class="page-dots">…</span>' : `<button type="button" class="page-btn ${n === page ? 'is-active' : ''}" data-page="${n}">${n}</button>`).join('')}
      <button type="button" class="page-btn page-btn--nav" data-page="${page + 1}" ${page >= pages ? 'disabled' : ''} aria-label="Следующая страница">${icon('chevron-right', 16)}</button>
    </div>`;
  }

  async function load() {
    const seq = ++reqSeq;
    rowsSkeleton();
    try {
      const p = new URLSearchParams();
      if (filters.q) p.set('q', filters.q);
      if (filters.status) p.set('status', filters.status);
      if (filters.export) p.set('export', filters.export);
      p.set('page', String(filters.page));
      const data = await api(`/api/admin/orders?${p.toString()}`);
      if (disposed || seq !== reqSeq) return;
      filters.page = data.page || 1;
      emit('admin:badges', { orders: data.summary.new, integration: data.summary.export_issues });
      const s = data.summary;
      subtitle.innerHTML = `Всего заказов: <strong>${fmtNumber(s.total)}</strong> · новых: <strong>${fmtNumber(s.new)}</strong> · в обработке: <strong>${fmtNumber(s.processing)}</strong>${s.export_issues ? ` · <span style="color:var(--danger);font-weight:600">ошибок обмена: ${fmtNumber(s.export_issues)}</span>` : ''}`;
      if (!data.items.length) {
        tbody.innerHTML = `<tr><td colspan="7">${emptyState({
          iconName: 'inbox', title: 'Заказы не найдены',
          text: 'Попробуйте изменить условия поиска или сбросить фильтры.',
          actionHtml: `<button type="button" class="btn btn--secondary" data-reset-order-filters>Сбросить фильтры</button>`,
        })}</td></tr>`;
        foot.innerHTML = `<span class="table-foot-info">Показано 0 заказов</span>`;
      } else {
        tbody.innerHTML = data.items.map(rowHtml).join('');
        const from = (data.page - 1) * data.per_page + 1;
        const to = Math.min(data.total, data.page * data.per_page);
        foot.innerHTML = `<span class="table-foot-info">Показано ${fmtNumber(from)}–${fmtNumber(to)} из ${fmtNumber(data.total)} ${plural(data.total, ['заказа', 'заказов', 'заказов'])}</span>${paginationHtml(data.page, data.pages)}`;
      }
      syncUrl();
    } catch (err) {
      if (disposed || seq !== reqSeq) return;
      tbody.innerHTML = `<tr><td colspan="7">${emptyState({
        iconName: 'alert-triangle', title: 'Не удалось загрузить заказы', text: err.message || 'Попробуйте ещё раз.',
        actionHtml: `<button type="button" class="btn btn--primary" data-retry-orders-list>Повторить</button>`,
      })}</td></tr>`;
      foot.innerHTML = '';
    }
  }

  function resetFilters() {
    filters.q = '';
    filters.status = '';
    filters.export = '';
    filters.page = 1;
    searchInput.value = '';
    statusSelect.value = '';
    exportSelect.value = '';
    load();
  }

  const debouncedSearch = debounce(() => {
    const value = searchInput.value.trim().slice(0, 120);
    if (value === filters.q) return;
    filters.q = value;
    filters.page = 1;
    load();
  }, 380);

  root.addEventListener('input', (event) => {
    if (event.target.id === 'orders-search') debouncedSearch();
  });

  root.addEventListener('change', (event) => {
    if (event.target.id === 'orders-status') {
      filters.status = STATUS_VALUES.includes(event.target.value) ? event.target.value : '';
      filters.page = 1;
      load();
    } else if (event.target.id === 'orders-export') {
      filters.export = EXPORT_VALUES.includes(event.target.value) ? event.target.value : '';
      filters.page = 1;
      load();
    }
  });

  root.addEventListener('click', (event) => {
    if (event.target.closest('[data-reset-order-filters]')) { resetFilters(); return; }
    if (event.target.closest('[data-refresh-orders]')) { load(); return; }
    if (event.target.closest('[data-retry-orders-list]')) { load(); return; }
    const pageBtn = event.target.closest('[data-page]');
    if (pageBtn && !pageBtn.disabled) {
      const page = Number(pageBtn.dataset.page);
      if (Number.isFinite(page) && page >= 1 && page !== filters.page) {
        filters.page = page;
        load();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
      return;
    }
    const row = event.target.closest('[data-order-link]');
    if (row) ctx.navigate(row.dataset.orderLink);
  });

  root.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.matches && event.target.matches('[data-order-link]')) {
      ctx.navigate(event.target.dataset.orderLink);
    }
  });

  load();
  return () => { disposed = true; };
}
