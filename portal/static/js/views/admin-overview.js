// Обзор для сотрудников: KPI, последние заказы, статусы, интеграция и топ клиентов.
import { api } from '../api.js';
import { state, emit } from '../store.js';
import { icon } from '../icons.js';
import { esc, fmtMoney, fmtNumber, fmtDateTime, fmtDateLong, plural, emptyState } from '../ui.js';

const STATUS_ROWS = [
  ['new', 'Новые', 'seg-new'], ['confirmed', 'Подтверждены', 'seg-confirmed'],
  ['processing', 'В сборке', 'seg-processing'], ['ready', 'Готовы к отгрузке', 'seg-ready'],
  ['shipped', 'Отгружены', 'seg-shipped'], ['delivered', 'Доставлены', 'seg-delivered'],
  ['cancelled', 'Отменены', 'seg-cancelled'],
];

export function renderAdminOverview(root, ctx) {
  let disposed = false;
  let reqSeq = 0;

  root.innerHTML = `<div id="overview-content"></div>`;
  const content = root.querySelector('#overview-content');

  function renderLoading() {
    content.innerHTML = `
      <div class="page-head"><div><div class="sk sk-line sk-w40 sk-tall" style="height:28px;width:180px"></div><div class="sk sk-line sk-w70" style="margin-top:10px;width:380px;max-width:100%"></div></div></div>
      <div class="kpi-grid">${[1, 2, 3, 4].map(() => `<div class="kpi-card"><div class="sk sk-line sk-w55"></div><div class="sk sk-line sk-w40 sk-tall" style="height:28px;width:140px;margin:14px 0"></div><div class="sk sk-line sk-w70"></div></div>`).join('')}</div>
      <div class="dash-grid"><div class="card" style="padding:20px"><div class="sk sk-line sk-w35 sk-tall"></div><div class="sk sk-line sk-w90"></div><div class="sk sk-line sk-w90"></div><div class="sk sk-line sk-w90"></div><div class="sk sk-line sk-w70"></div></div><div class="card" style="padding:20px"><div class="sk sk-line sk-w35 sk-tall"></div><div class="sk sk-line sk-w90"></div><div class="sk sk-line sk-w90"></div><div class="sk sk-line sk-w70"></div></div></div>`;
  }

  function renderError(message) {
    content.innerHTML = `<div class="card">${emptyState({
      iconName: 'alert-triangle', title: 'Не удалось загрузить обзор', text: message || 'Попробуйте ещё раз.',
      actionHtml: `<button type="button" class="btn btn--primary" data-retry-overview>Повторить</button>`,
    })}</div>`;
  }

  function recentRows(orders) {
    if (!orders.length) return `<tr><td colspan="4"><div class="table-empty"><div class="empty-title">Заказов пока нет</div></div></td></tr>`;
    return orders.map((o) => `
      <tr class="row-clickable" data-order-link="/admin/orders/${o.id}">
        <td>
          <div class="cell-main">${esc(o.order_number)}</div>
          <div class="cell-sub">${fmtDateTime(o.created_at)}</div>
        </td>
        <td>
          <div class="cell-main" style="font-weight:600">${esc(o.company_name)}</div>
          <div class="cell-sub">${esc(o.manager_name)}</div>
        </td>
        <td class="cell-right"><span class="cell-strong">${fmtMoney(o.total_amount)}</span></td>
        <td>
          <div style="display:flex;flex-direction:column;gap:4px;align-items:flex-start">
            <span class="badge badge--${statusTone(o.status)}"><span class="badge-dot"></span>${esc(o.status_label)}</span>
            ${o.export_status !== 'sent' ? `<span class="cell-sub" style="color:${o.export_status === 'failed' ? 'var(--danger)' : 'var(--warn)'};margin:0">${o.export_status === 'failed' ? '1С: ошибка отправки' : '1С: в очереди'}</span>` : ''}
          </div>
        </td>
      </tr>`).join('');
  }

  function statusTone(status) {
    return { new: 'blue', confirmed: 'indigo', processing: 'amber', ready: 'violet', shipped: 'teal', delivered: 'green', cancelled: 'red' }[status] || 'gray';
  }

  function render(data) {
    const sc = data.status_counts || {};
    const totalOrdersAll = Object.values(sc).reduce((a, b) => a + b, 0);
    const statusSegments = STATUS_ROWS.map(([key, , cls]) => ({ key, cls, count: sc[key] || 0 })).filter((s) => s.count > 0);
    const barHtml = statusSegments.length
      ? statusSegments.map((s) => `<span class="status-seg ${s.cls}" style="width:${(s.count / totalOrdersAll * 100).toFixed(2)}%" title="${STATUS_ROWS.find((x) => x[0] === s.key)[1]}: ${s.count}"></span>`).join('')
      : '<span class="status-seg seg-new" style="width:100%;opacity:.25"></span>';
    const legendHtml = STATUS_ROWS.map(([key, label, cls]) => `
      <a class="legend-item ${sc[key] ? '' : 'is-zero'}" href="/admin/orders?status=${key}" data-link>
        <span class="legend-dot ${cls.replace('seg-', 'legend-dot--')}" style="background:${segmentColor(key)}"></span>
        <span>${label}</span><span class="legend-count">${fmtNumber(sc[key] || 0)}</span>
      </a>`).join('');
    const maxTop = Math.max(1, ...(data.top_clients || []).map((c) => c.revenue));
    const topHtml = (data.top_clients || []).length ? data.top_clients.map((c, idx) => `
      <a class="top-client" href="/admin/clients?open=${c.id}" data-link>
        <span class="avatar avatar--sm ${idx === 0 ? 'avatar--amber' : ''}">${idx + 1}</span>
        <span class="top-client-info">
          <span class="top-client-name" style="display:block">${esc(c.name)}</span>
          <span class="top-client-meta">${c.orders_count} ${plural(c.orders_count, ['заказ', 'заказа', 'заказов'])} за 30 дней</span>
          <span class="top-client-bar"><span style="width:${Math.max(6, Math.round(c.revenue / maxTop * 100))}%"></span></span>
        </span>
        <span class="top-client-sum">${fmtMoney(c.revenue)}</span>
      </a>`).join('') : '<div class="dash-empty">За последние 30 дней заказов нет</div>';

    const stock = data.stock || {};
    const syncOk = stock.sync_status === 'success';
    const integrationLink = state.user.role === 'admin' ? '/admin/integration' : '/admin/orders?export=failed';
    const issueBanner = data.export_issues > 0 ? `
      <div class="alert alert--warning" style="margin-bottom:16px">
        ${icon('alert-triangle', 18)}
        <span style="flex:1">${data.export_issues} ${plural(data.export_issues, ['заказ', 'заказа', 'заказов'])} ${plural(data.export_issues, ['не передан', 'не переданы', 'не переданы'])} в 1С:УТ. Проверьте очередь обмена и повторите отправку.</span>
        <a class="text-link" href="${integrationLink}" data-link style="white-space:nowrap">Подробнее</a>
      </div>` : '';

    content.innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="page-title">Обзор</h1>
          <p class="page-subtitle">${fmtDateLong(data.generated_at)} · сводка по заказам, клиентам и обмену с 1С:УТ${state.user.role === 'manager' ? ' по вашим клиентам' : ''}.</p>
        </div>
        <div class="page-head-actions">
          <a class="btn btn--secondary" href="/admin/orders?status=new" data-link>${icon('inbox', 17)} Новые заказы${data.new_orders ? ` · ${data.new_orders}` : ''}</a>
          <a class="btn btn--primary" href="/admin/clients" data-link>${icon('users', 17)} Клиенты</a>
        </div>
      </div>
      ${issueBanner}
      <div class="kpi-grid">
        <a class="kpi-card kpi-card--link" href="/admin/orders?status=new" data-link>
          <div class="kpi-top"><span class="kpi-label">Новые заказы</span><span class="kpi-icon kpi-icon--blue">${icon('inbox', 19)}</span></div>
          <div class="kpi-value">${fmtNumber(data.new_orders)}</div>
          <div class="kpi-sub">Ждут подтверждения · сегодня оформлено ${fmtNumber(data.orders_today)}</div>
        </a>
        <a class="kpi-card kpi-card--link" href="/admin/orders" data-link>
          <div class="kpi-top"><span class="kpi-label">Заказы в работе</span><span class="kpi-icon kpi-icon--amber">${icon('clipboard', 19)}</span></div>
          <div class="kpi-value">${fmtNumber(data.active_orders)}</div>
          <div class="kpi-sub">От новых до отгруженных · за месяц ${fmtNumber(data.orders_month)}</div>
        </a>
        <div class="kpi-card">
          <div class="kpi-top"><span class="kpi-label">Выручка за месяц</span><span class="kpi-icon kpi-icon--green">${icon('trending-up', 19)}</span></div>
          <div class="kpi-value">${fmtMoney(data.revenue_month)}</div>
          <div class="kpi-sub">Без отменённых заказов · ${fmtNumber(data.orders_month)} ${plural(data.orders_month, ['заказ', 'заказа', 'заказов'])}</div>
        </div>
        <a class="kpi-card kpi-card--link" href="/admin/clients" data-link>
          <div class="kpi-top"><span class="kpi-label">Активные клиенты</span><span class="kpi-icon kpi-icon--violet">${icon('users', 19)}</span></div>
          <div class="kpi-value">${fmtNumber(data.clients.active)}<small>из ${fmtNumber(data.clients.total)}</small></div>
          <div class="kpi-sub">${data.clients.new_month ? `<span class="accent-green">+${data.clients.new_month} ${plural(data.clients.new_month, ['новый клиент', 'новых клиента', 'новых клиентов'])}</span> в этом месяце` : 'Новых клиентов в этом месяце нет'}</div>
        </a>
      </div>

      <div class="dash-grid">
        <div class="dash-col">
          <section class="card dash-card">
            <div class="card-head">
              <div><div class="card-title">Последние заказы</div><div class="card-subtitle">Свежие поступления из личного кабинета</div></div>
              <a class="link-arrow" href="/admin/orders" data-link>Все заказы ${icon('arrow-right', 15)}</a>
            </div>
            <div class="table-scroll">
              <table class="data-table">
                <thead><tr><th>Заказ</th><th>Клиент</th><th class="cell-right">Сумма</th><th>Статус</th></tr></thead>
                <tbody>${recentRows(data.recent_orders || [])}</tbody>
              </table>
            </div>
          </section>

          <section class="card dash-card">
            <div class="card-head">
              <div><div class="card-title">Ключевые клиенты</div><div class="card-subtitle">Выручка за последние 30 дней</div></div>
              <a class="link-arrow" href="/admin/clients" data-link>Все клиенты ${icon('arrow-right', 15)}</a>
            </div>
            <div class="card-body">${topHtml}</div>
          </section>
        </div>

        <div class="dash-col">
          <section class="card dash-card">
            <div class="card-head">
              <div><div class="card-title">Интеграция с 1С:УТ</div><div class="card-subtitle">Остатки и передачи заказов</div></div>
              ${icon('database', 20, 'muted')}
            </div>
            <div class="card-body">
              <div class="integration-mini-status ${syncOk ? '' : 'is-error'}"><span class="dot"></span>${syncOk ? 'Обмен работает штатно' : 'Требуется внимание'}</div>
              <div class="integration-mini-sub">${stock.updated_at ? `Остатки обновлены ${fmtDateTime(stock.updated_at)}` : 'Синхронизация остатков ещё не выполнялась'}.</div>
              <div class="integration-mini-grid">
                <div class="integration-mini-tile"><strong>${fmtNumber(stock.in_stock)}</strong><span>в наличии</span></div>
                <div class="integration-mini-tile"><strong>${fmtNumber(stock.out_of_stock)}</strong><span>под заказ</span></div>
                <div class="integration-mini-tile"><strong style="${data.export_issues ? 'color:var(--danger)' : ''}">${fmtNumber(data.export_issues)}</strong><span>ошибок обмена</span></div>
              </div>
              <div class="integration-mini-foot">
                <span>${data.export_issues ? 'Есть заказы, не переданные в 1С' : 'Все заказы переданы в 1С'}</span>
                <a class="link-arrow" href="${integrationLink}" data-link>${state.user.role === 'admin' ? 'Открыть' : 'К заказам'} ${icon('arrow-right', 15)}</a>
              </div>
            </div>
          </section>

          <section class="card dash-card">
            <div class="card-head">
              <div><div class="card-title">Заказы по статусам</div><div class="card-subtitle">${fmtNumber(totalOrdersAll)} ${plural(totalOrdersAll, ['заказ', 'заказа', 'заказов'])} всего</div></div>
            </div>
            <div class="card-body">
              <div class="status-bar">${barHtml}</div>
              <div class="status-legend">${legendHtml}</div>
            </div>
          </section>
        </div>
      </div>`;
  }

  function segmentColor(key) {
    return { new: '#3b76f6', confirmed: '#6366f1', processing: '#f59e0b', ready: '#8b5cf6', shipped: '#14b8a6', delivered: '#22a06b', cancelled: '#f26d66' }[key] || '#98a2b3';
  }

  async function load() {
    const seq = ++reqSeq;
    renderLoading();
    try {
      const data = await api('/api/admin/overview');
      if (disposed || seq !== reqSeq) return;
      render(data);
      emit('admin:badges', { orders: data.new_orders, integration: data.export_issues });
      document.title = 'Обзор — ПромКомплект';
    } catch (err) {
      if (disposed || seq !== reqSeq) return;
      renderError(err.message);
    }
  }

  root.addEventListener('click', (event) => {
    const row = event.target.closest('[data-order-link]');
    if (row) { ctx.navigate(row.dataset.orderLink); return; }
    if (event.target.closest('[data-retry-overview]')) load();
  });

  load();
  return () => { disposed = true; };
}
