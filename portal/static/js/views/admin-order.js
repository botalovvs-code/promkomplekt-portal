// Карточка заказа для сотрудника: статусы, передача в 1С, клиент и документы.
import { api } from '../api.js';
import { icon } from '../icons.js';
import {
  esc, fmtMoney, fmtNumber, fmtDateTime, fmtDateLong, initials, statusBadge, exportBadge,
  plural, toast, emptyState, errorAlert, setBusy, discountLabel,
} from '../ui.js';
import { timelineHtml } from './order-detail.js';

export function renderAdminOrder(root, ctx) {
  const orderId = Number(ctx.params.id);
  let disposed = false;
  let reqSeq = 0;
  let order = null;
  let busyAction = null; // 'status' | 'export' | null

  root.innerHTML = `<div id="admin-order-content"></div>`;
  const content = root.querySelector('#admin-order-content');

  function skeleton() {
    content.innerHTML = `
      <div class="sk sk-line sk-w35" style="width:320px;margin-bottom:16px"></div>
      <div class="sk sk-line sk-w55 sk-tall" style="height:32px;max-width:420px;margin-bottom:22px"></div>
      <div class="admin-detail-grid">
        <div class="admin-detail-main">
          <div class="card" style="padding:22px"><div class="sk sk-line sk-w40 sk-tall"></div><div class="sk sk-line sk-w90"></div><div class="sk sk-line sk-w70"></div><div class="sk sk-line sk-w55"></div></div>
          <div class="card" style="padding:22px"><div class="sk sk-line sk-w40 sk-tall"></div><div class="sk sk-line sk-w70"></div><div class="sk sk-line sk-w55"></div></div>
        </div>
        <div class="admin-detail-side">
          <div class="manage-card"><div class="sk sk-line sk-w55 sk-tall"></div><div class="sk sk-line sk-w90"></div><div class="sk sk-line sk-w55" style="height:38px;border-radius:9px"></div></div>
        </div>
      </div>`;
  }

  function renderError(message) {
    content.innerHTML = `
      <div class="breadcrumbs"><a href="/admin/orders" data-link>Заказы</a><span class="sep">/</span><span class="current">Заказ</span></div>
      <div class="card">${emptyState({
        iconName: 'inbox', title: 'Заказ не найден', text: message || 'Возможно, заказ относится к клиентам другого менеджера.',
        actionHtml: `<a class="btn btn--primary" href="/admin/orders" data-link>К списку заказов</a>`,
      })}</div>`;
  }

  function renderOrder() {
    const o = order;
    const company = o.company;
    const ex = o.export;
    const exClass = ex.status === 'sent' ? 'export-box--success' : ex.status === 'failed' ? 'export-box--error' : 'export-box--pending';
    const attemptsExhausted = ex.status === 'failed' && ex.attempts >= (ex.max_attempts || 8);
    const retryNote = ex.status === 'sent'
      ? 'Заказ создан в 1С:УТ. Повторная отправка не требуется.'
      : attemptsExhausted
        ? 'Автоматические попытки исчерпаны. Проверьте соединение с 1С и повторите отправку вручную.'
        : 'Если 1С недоступна, портал повторит отправку автоматически. Можно повторить вручную сейчас.';
    const statusOptions = (o.allowed_transitions || []).map((t) => `<option value="${t.value}">${esc(t.label)}</option>`).join('');
    const canChange = (o.allowed_transitions || []).length > 0;
    const itemsRows = o.items.map((it) => `
      <div class="order-item-row">
        <div>
          <div class="oi-name">${esc(it.name)}</div>
          <div class="oi-meta">Артикул: ${esc(it.sku)}${it.brand ? ` · ${esc(it.brand)}` : ''} · было на складе: ${fmtNumber(it.stock_qty_at_order)} ${esc(it.unit)}</div>
        </div>
        <div class="oi-qty">${fmtNumber(it.qty)} ${esc(it.unit)}</div>
        <div class="oi-price">${fmtMoney(it.price)}</div>
        <div class="oi-sum">${fmtMoney(it.line_total)}</div>
      </div>`).join('');

    content.innerHTML = `
      <div class="breadcrumbs">
        <a href="/admin/orders" data-link>Заказы</a><span class="sep">/</span><span class="current">${esc(o.order_number)}</span>
      </div>
      <div class="detail-head">
        <div>
          <div class="detail-title-row">
            <h1 class="detail-title">Заказ ${esc(o.order_number)}</h1>
            ${statusBadge(o.status, o.status_label)}
            ${exportBadge(ex.status, ex.label)}
          </div>
          <div class="detail-meta">
            <span>${icon('calendar', 15)} ${fmtDateLong(o.created_at)} в ${new Date(o.created_at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</span>
            <span>${icon('file-text', 15)} Счёт ${esc(o.invoice_number)}</span>
            <span>${icon('percent', 15)} ${esc(o.price_list_name)}${o.discount_percent > 0 ? ` · скидка ${discountLabel(o.discount_percent)}` : ''}</span>
          </div>
        </div>
        <div class="detail-actions">
          <a class="btn btn--secondary" href="/api/orders/${o.id}/invoice.pdf" title="Скачать счёт в PDF">${icon('download', 17)} Счёт PDF</a>
          <a class="btn btn--ghost" href="/admin/orders" data-link>${icon('arrow-left', 17)} К списку</a>
        </div>
      </div>

      <div class="admin-detail-grid">
        <div class="admin-detail-main">
          <section class="card">
            <div class="card-head">
              <div><div class="card-title">Состав заказа</div><div class="card-subtitle">${o.items_count} ${plural(o.items_count, ['позиция', 'позиции', 'позиций'])} · ${fmtNumber(o.total_units)} ${plural(o.total_units, ['единица', 'единицы', 'единиц'])}</div></div>
            </div>
            <div class="order-items-scroll">
              <div class="order-items-inner">
                <div class="order-items-head"><span>Товар</span><span style="text-align:center">Кол-во</span><span style="text-align:right">Цена</span><span style="text-align:right">Сумма</span></div>
                ${itemsRows}
              </div>
            </div>
            <div class="order-items-foot"><span>Цены с НДС ${String(o.vat_rate).replace('.', ',')}% · скидка компании ${discountLabel(o.discount_percent)}</span><span>Прайс-лист «${esc(o.price_list_name)}»</span></div>
          </section>

          <section class="card">
            <div class="card-head">
              <div><div class="card-title">История статусов</div><div class="card-subtitle">Кто и когда менял статус заказа</div></div>
            </div>
            <div class="card-body">${timelineHtml(o.status_history || [])}</div>
          </section>
        </div>

        <aside class="admin-detail-side">
          <section class="manage-card">
            <div class="manage-title">${icon('sliders', 18)} Управление заказом</div>
            ${canChange ? `
              <form id="status-form" class="manage-form" novalidate>
                <div id="status-error"></div>
                <div class="field">
                  <label class="field-label" for="new-status">Новый статус</label>
                  <select class="input" id="new-status" name="status">${statusOptions}</select>
                  <div class="field-hint">Текущий статус: «${esc(o.status_label)}». Доступны только следующие шаги по процессу.</div>
                </div>
                <div class="field">
                  <label class="field-label" for="status-comment">Комментарий для истории</label>
                  <textarea class="input" id="status-comment" name="comment" maxlength="500" placeholder="Например: согласовано с клиентом, отгрузка в четверг"></textarea>
                </div>
                <button type="submit" class="btn btn--primary btn--block" id="status-submit" ${busyAction ? 'disabled' : ''}>${icon('check', 17)} Сохранить статус</button>
              </form>` : `
              <div class="manage-note">Заказ находится в финальном статусе «${esc(o.status_label)}». Дальнейшее изменение статуса недоступно.</div>`}
          </section>

          <section class="manage-card">
            <div class="manage-title">${icon('database', 18)} Передача в 1С:УТ</div>
            <div class="export-box ${exClass}">
              <div class="export-box-top">
                <span class="export-box-title">${esc(ex.label)}</span>
                ${exportBadge(ex.status, ex.label)}
              </div>
              <div class="export-box-text">${esc(ex.status === 'failed' && ex.error ? ex.error : ex.description)}</div>
              <div class="export-meta">
                <div class="export-meta-row"><span>Номер в 1С</span><strong>${ex.onec_number ? esc(ex.onec_number) : '—'}</strong></div>
                <div class="export-meta-row"><span>ID заказа в 1С</span><strong>${ex.onec_order_id ? esc(ex.onec_order_id) : '—'}</strong></div>
                <div class="export-meta-row"><span>Попыток отправки</span><strong>${ex.attempts}</strong></div>
                <div class="export-meta-row"><span>Передан</span><strong>${ex.exported_at ? fmtDateTime(ex.exported_at) : '—'}</strong></div>
                ${ex.status !== 'sent' && ex.next_attempt_at ? `<div class="export-meta-row"><span>${attemptsExhausted ? 'Автоповтор' : 'Следующая попытка'}</span><strong>${attemptsExhausted ? 'исчерпан' : fmtDateTime(ex.next_attempt_at)}</strong></div>` : ''}
              </div>
            </div>
            <div class="manage-note" style="margin-bottom:10px">${esc(retryNote)}</div>
            ${ex.status !== 'sent' ? `<button type="button" class="btn btn--primary btn--block" data-retry-export ${busyAction ? 'disabled' : ''}>${icon('refresh', 17)} Повторить отправку</button>` : ''}
          </section>

          <section class="manage-card">
            <div class="manage-title">${icon('building', 18)} Клиент</div>
            <a class="client-link-card" href="/admin/clients?open=${company.id}" data-link>
              <span class="avatar avatar--dark">${esc(initials(company.name))}</span>
              <span style="min-width:0;flex:1">
                <span class="client-link-name" style="display:block">${esc(company.name)}</span>
                <span class="client-link-sub" style="display:block">ИНН ${esc(company.inn)}${company.kpp ? ` · КПП ${esc(company.kpp)}` : ''}</span>
              </span>
              <span class="client-link-arrow">${icon('chevron-right', 18)}</span>
            </a>
            <div class="info-rows">
              <div class="info-row"><span class="k">Контактное лицо</span><span class="v">${esc(o.customer.contact_name)}<small>${esc(o.customer.contact_phone)}${o.customer.contact_email ? ` · ${esc(o.customer.contact_email)}` : ''}</small></span></div>
              <div class="info-row"><span class="k">Персональный менеджер</span><span class="v">${o.manager ? esc(o.manager.full_name) : '—'}<small>${o.manager?.email ? esc(o.manager.email) : ''}</small></span></div>
              <div class="info-row"><span class="k">Реквизиты</span><span class="v" style="font-weight:500;font-size:12.5px">${esc(company.legal_address || '—')}</span></div>
            </div>
          </section>

          <section class="manage-card">
            <div class="manage-title">${icon('truck', 18)} Доставка и оплата</div>
            <div class="info-rows">
              <div class="info-row"><span class="k">Способ получения</span><span class="v">${esc(o.customer.delivery_label)}${o.customer.delivery_address ? `<small>${esc(o.customer.delivery_address)}</small>` : ''}</span></div>
              ${o.customer.delivery_method === 'pickup' ? `<div class="info-row"><span class="k">Адрес склада</span><span class="v" style="font-weight:500;font-size:12.5px">${esc(o.pickup_address)}</span></div>` : ''}
              ${o.customer.comment ? `<div class="info-row"><span class="k">Комментарий клиента</span><span class="v" style="font-weight:500;font-size:12.5px">${esc(o.customer.comment)}</span></div>` : ''}
              <div class="info-row"><span class="k">Товары</span><span class="v">${fmtMoney(o.subtotal)}</span></div>
              <div class="info-row"><span class="k">Доставка</span><span class="v">${o.delivery_cost > 0 ? fmtMoney(o.delivery_cost) : 'Бесплатно'}</span></div>
              <div class="info-row"><span class="k" style="font-weight:700;color:var(--ink)">Итого</span><span class="v" style="font-size:15px">${fmtMoney(o.total_amount)}</span></div>
              <div class="info-row"><span class="k">В том числе НДС ${String(o.vat_rate).replace('.', ',')}%</span><span class="v">${fmtMoney(o.vat_included)}</span></div>
            </div>
          </section>
        </aside>
      </div>`;
  }

  async function load() {
    const seq = ++reqSeq;
    skeleton();
    try {
      const data = await api(`/api/admin/orders/${orderId}`);
      if (disposed || seq !== reqSeq) return;
      order = data.order;
      renderOrder();
      document.title = `Заказ ${order.order_number} — ПромКомплект`;
    } catch (err) {
      if (disposed || seq !== reqSeq) return;
      renderError(err.message);
    }
  }

  root.addEventListener('submit', async (event) => {
    if (event.target.id !== 'status-form') return;
    event.preventDefault();
    if (busyAction || !order) return;
    const form = event.target;
    const status = form.elements.status.value;
    const comment = form.elements.comment.value.trim();
    const errorBox = form.querySelector('#status-error');
    const btn = form.querySelector('#status-submit');
    errorBox.innerHTML = '';
    if (!status) {
      errorBox.innerHTML = errorAlert('Выберите новый статус');
      return;
    }
    // Проверяем, что статус действительно доступен (защита от устаревшей формы)
    if (!(order.allowed_transitions || []).some((t) => t.value === status)) {
      errorBox.innerHTML = errorAlert('Этот переход статуса недоступен. Обновите страницу.');
      return;
    }
    busyAction = 'status';
    setBusy(btn, true, 'Сохраняем…');
    try {
      const data = await api(`/api/admin/orders/${orderId}/status`, { method: 'PATCH', body: { status, comment } });
      if (disposed) return;
      busyAction = null;
      order = data.order;
      renderOrder();
      const label = order.status_history[order.status_history.length - 1]?.status_label || '';
      toast(data.changed ? `Статус заказа изменён на «${label}»` : 'Статус заказа уже был установлен', data.changed ? 'success' : 'info');
    } catch (err) {
      if (disposed) return;
      busyAction = null;
      setBusy(btn, false);
      errorBox.innerHTML = errorAlert(err.message || 'Не удалось изменить статус');
    }
  });

  root.addEventListener('click', async (event) => {
    const retryBtn = event.target.closest('[data-retry-export]');
    if (!retryBtn) return;
    if (busyAction) return;
    busyAction = 'export';
    setBusy(retryBtn, true, 'Отправляем в 1С…');
    try {
      const data = await api(`/api/admin/orders/${orderId}/export`, { method: 'POST' });
      if (disposed) return;
      busyAction = null;
      order = data.order;
      renderOrder();
      toast(data.message || (data.ok ? 'Заказ передан в 1С' : 'Не удалось передать заказ'), data.ok ? 'success' : 'error');
    } catch (err) {
      if (disposed) return;
      busyAction = null;
      toast(err.message || 'Не удалось выполнить отправку в 1С', 'error');
      renderOrder();
    }
  });

  load();
  return () => { disposed = true; };
}
