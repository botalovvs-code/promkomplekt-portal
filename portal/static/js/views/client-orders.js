// История заказов клиента: вкладки по группам статусов, карточки и пагинация.
import { api } from '../api.js';
import { icon } from '../icons.js';
import {
  esc, fmtMoney, fmtNumber, fmtDateLong, fmtTime, plural, statusBadge, emptyState,
} from '../ui.js';

const GROUPS = [
  ['all', 'Все'],
  ['active', 'В работе'],
  ['delivered', 'Доставлены'],
  ['cancelled', 'Отменены'],
];
const GROUP_VALUES = GROUPS.map(([v]) => v);

export function renderClientOrders(root, ctx) {
  const qs = ctx.query;
  let group = GROUP_VALUES.includes(qs.get('group')) ? qs.get('group') : 'all';
  let page = Math.max(1, parseInt(qs.get('page') || '1', 10) || 1);
  let reqSeq = 0;
  let disposed = false;
  let loading = true;

  root.innerHTML = `
    <div class="page-container page-container--narrow">
      <div class="page-head">
        <div>
          <h1 class="page-title">История заказов</h1>
          <p class="page-subtitle">Все заказы вашей компании, их статусы и счета на оплату. Из любого заказа можно повторить покупку.</p>
        </div>
        <div class="page-head-actions">
          <a class="btn btn--secondary" href="/catalog" data-link>${icon('grid', 17)} В каталог</a>
        </div>
      </div>
      <div class="orders-toolbar">
        <div class="tabs" id="orders-tabs" role="tablist" aria-label="Фильтр заказов по статусу"></div>
        <div class="toolbar-info" id="orders-summary"></div>
      </div>
      <div id="orders-content"></div>
    </div>`;

  const tabsEl = root.querySelector('#orders-tabs');
  const summaryEl = root.querySelector('#orders-summary');
  const contentEl = root.querySelector('#orders-content');

  function skeletonHtml() {
    return `<div class="orders-skeleton">${[1, 2, 3].map(() => `
      <div class="order-skel">
        <div style="flex:1"><div class="sk sk-line sk-w35 sk-tall"></div><div class="sk sk-line sk-w40"></div><div class="sk sk-line sk-w70"></div></div>
        <div style="width:150px"><div class="sk sk-line sk-w70 sk-tall" style="margin-left:auto"></div><div class="sk sk-line" style="width:100%;height:32px;border-radius:9px;margin-top:12px"></div></div>
      </div>`).join('')}</div>`;
  }

  function syncUrl() {
    const p = new URLSearchParams();
    if (group !== 'all') p.set('group', group);
    if (page > 1) p.set('page', String(page));
    const q = p.toString();
    window.history.replaceState({}, '', '/orders' + (q ? `?${q}` : ''));
  }

  function renderTabs(counts) {
    tabsEl.innerHTML = GROUPS.map(([value, label]) => `
      <button type="button" class="tab ${group === value ? 'is-active' : ''}" role="tab" aria-selected="${group === value}" data-group="${value}">
        ${label}${counts ? `<span class="tab-count">${fmtNumber(counts[value] || 0)}</span>` : ''}
      </button>`).join('');
  }

  function orderHtml(o) {
    const previewNames = (o.preview_items || []).map((it) => `${it.name} — ${fmtNumber(it.qty)} ${it.unit}`).join(' · ');
    const rest = o.items_count - (o.preview_items || []).length;
    const itemsWord = plural(o.items_count, ['позиция', 'позиции', 'позиций']);
    return `
      <article class="order-row" data-order-id="${o.id}">
        <div>
          <div class="order-row-top">
            <a class="order-num" href="/orders/${o.id}" data-link>${esc(o.order_number)}</a>
            ${statusBadge(o.status, o.status_label)}
          </div>
          <div class="order-date">от ${fmtDateLong(o.created_at)} · ${fmtTime(o.created_at)}</div>
        </div>
        <div class="order-row-main">
          <div class="order-preview-count">${o.items_count} ${itemsWord} · ${fmtNumber(o.total_units)} ${plural(o.total_units, ['единица', 'единицы', 'единиц'])} · ${esc(o.delivery_label)}</div>
          <div class="order-preview-items">${esc(previewNames)}${rest > 0 ? ` · ещё ${rest} ${plural(rest, ['позиция', 'позиции', 'позиций'])}` : ''}</div>
        </div>
        <div class="order-row-side">
          <div class="order-amount">${fmtMoney(o.total_amount)}</div>
          <div class="order-row-actions">
            <a class="btn btn--secondary btn--sm" href="/api/orders/${o.id}/invoice.pdf" title="Скачать счёт в PDF">${icon('download', 15)} Счёт PDF</a>
            <a class="btn btn--primary btn--sm" href="/orders/${o.id}" data-link>Подробнее ${icon('arrow-right', 15)}</a>
          </div>
        </div>
      </article>`;
  }

  function paginationHtml(pageNum, pages) {
    if (pages <= 1) return '';
    const nums = [];
    for (let i = 1; i <= pages; i += 1) {
      if (i === 1 || i === pages || Math.abs(i - pageNum) <= 1) nums.push(i);
      else if (nums[nums.length - 1] !== '…') nums.push('…');
    }
    return `<div class="pagination">
      <button type="button" class="page-btn page-btn--nav" data-page="${pageNum - 1}" ${pageNum <= 1 ? 'disabled' : ''} aria-label="Предыдущая страница">${icon('chevron-left', 16)}</button>
      ${nums.map((n) => n === '…' ? '<span class="page-dots">…</span>' : `<button type="button" class="page-btn ${n === pageNum ? 'is-active' : ''}" data-page="${n}">${n}</button>`).join('')}
      <button type="button" class="page-btn page-btn--nav" data-page="${pageNum + 1}" ${pageNum >= pages ? 'disabled' : ''} aria-label="Следующая страница">${icon('chevron-right', 16)}</button>
    </div>`;
  }

  function renderError(message) {
    tabsEl.innerHTML = '';
    summaryEl.textContent = '';
    contentEl.innerHTML = `<div class="card">${emptyState({
      iconName: 'alert-triangle', title: 'Не удалось загрузить заказы', text: message || 'Попробуйте ещё раз.',
      actionHtml: `<button type="button" class="btn btn--primary" data-retry-orders>Повторить</button>`,
    })}</div>`;
  }

  async function load({ scroll = false } = {}) {
    const seq = ++reqSeq;
    loading = true;
    if (!tabsEl.children.length) renderTabs(null);
    tabsEl.querySelectorAll('.tab').forEach((t) => { t.classList.toggle('is-active', t.dataset.group === group); });
    contentEl.innerHTML = skeletonHtml();
    summaryEl.textContent = '';
    try {
      const params = new URLSearchParams({ group, page: String(page) });
      const data = await api(`/api/orders?${params.toString()}`);
      if (disposed || seq !== reqSeq) return;
      loading = false;
      page = data.page || 1;
      renderTabs(data.counts);
      const totalLabel = group === 'all' ? data.counts.all : data.counts[group];
      summaryEl.innerHTML = `${fmtNumber(totalLabel)} ${plural(totalLabel, ['заказ', 'заказа', 'заказов'])}`;
      if (!data.orders.length) {
        if (group === 'all') {
          contentEl.innerHTML = `<div class="card">${emptyState({
            iconName: 'clipboard', title: 'У вас пока нет заказов',
            text: 'Оформите первый заказ в каталоге — он появится здесь, а счёт можно будет скачать в PDF.',
            actionHtml: `<a class="btn btn--primary btn--lg" href="/catalog" data-link>${icon('grid', 18)} Перейти в каталог</a>`,
          })}</div>`;
        } else {
          contentEl.innerHTML = `<div class="card">${emptyState({
            iconName: 'inbox', title: 'В этой группе заказов нет',
            text: 'Попробуйте выбрать другой статус или посмотрите все заказы компании.',
            actionHtml: `<button type="button" class="btn btn--secondary" data-group="all">Показать все заказы</button>`,
          })}</div>`;
        }
      } else {
        contentEl.innerHTML = `<div class="orders-list">${data.orders.map(orderHtml).join('')}</div>${paginationHtml(data.page, data.pages)}`;
      }
      syncUrl();
      if (scroll) {
        const top = root.querySelector('.orders-toolbar').getBoundingClientRect().top + window.scrollY - 84;
        window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
      }
    } catch (err) {
      if (disposed || seq !== reqSeq) return;
      loading = false;
      renderError(err.message);
    }
  }

  tabsEl.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-group]');
    if (!btn) return;
    const next = btn.dataset.group;
    if (!GROUP_VALUES.includes(next)) return;
    if (next === group && page === 1) return;
    group = next;
    page = 1;
    load({ scroll: false });
  });

  root.addEventListener('click', (event) => {
    const cardGroupBtn = event.target.closest('[data-group]');
    if (cardGroupBtn && !cardGroupBtn.closest('#orders-tabs')) {
      group = 'all';
      page = 1;
      load({ scroll: false });
      return;
    }
    const pageBtn = event.target.closest('[data-page]');
    if (pageBtn && !pageBtn.disabled) {
      const next = Number(pageBtn.dataset.page);
      if (Number.isFinite(next) && next >= 1 && next !== page) {
        page = next;
        load({ scroll: true });
      }
      return;
    }
    if (event.target.closest('[data-retry-orders]')) load({ scroll: false });
  });

  renderTabs(null);
  load();

  return () => { disposed = true; };
}
