// Карточка заказа клиента: состав, статусы, доставка, счёт PDF и повтор заказа.
import { api } from '../api.js';
import { setCart } from '../store.js';
import { icon } from '../icons.js';
import {
  esc, fmtMoney, fmtNumber, fmtDateTime, plural, statusBadge, toast, emptyState, setBusy,
} from '../ui.js';

const TONES = { new: 'blue', confirmed: 'indigo', processing: 'amber', ready: 'violet', shipped: 'teal', delivered: 'green', cancelled: 'red' };
const SOURCE_ICONS = { portal: 'send', manager: 'user', '1c': 'database', system: 'sliders' };

export function timelineHtml(history) {
  return `<div class="timeline">${history.map((h, idx) => {
    const current = idx === history.length - 1;
    const tone = TONES[h.status] || 'blue';
    const iconName = h.status === 'cancelled' ? 'x' : 'check';
    return `
      <div class="timeline-item ${current ? 'is-current' : ''} tone-${tone}">
        <div class="timeline-rail">
          <span class="timeline-dot">${icon(iconName, 15)}</span>
          ${idx < history.length - 1 ? '<span class="timeline-line"></span>' : ''}
        </div>
        <div class="timeline-content">
          <div class="timeline-top">
            <span class="timeline-title">${esc(h.status_label)}</span>
            <span class="timeline-date">${fmtDateTime(h.created_at)}</span>
          </div>
          ${h.comment ? `<div class="timeline-comment">${esc(h.comment)}</div>` : ''}
          <div class="timeline-source">${icon(SOURCE_ICONS[h.source] || 'info', 13)} ${esc(h.source_label)}${h.changed_by_name ? ` · ${esc(h.changed_by_name)}` : ''}</div>
        </div>
      </div>`;
  }).join('')}</div>`;
}

export function renderOrderDetail(root, ctx) {
  const orderId = Number(ctx.params.id);
  let disposed = false;
  let order = null;
  let reordering = false;
  let reqSeq = 0;
  const wasCreated = ctx.query.get('created') === '1';

  root.innerHTML = `<div class="page-container page-container--narrow" id="order-detail-content"></div>`;
  const content = root.querySelector('#order-detail-content');

  function renderLoading() {
    content.innerHTML = `
      <div class="breadcrumbs"><a href="/orders" data-link>Мои заказы</a><span class="sep">/</span><span class="current">Заказ</span></div>
      <div class="sk sk-line sk-w35 sk-tall" style="height:32px;max-width:360px;margin-bottom:22px"></div>
      <div class="detail-layout">
        <div class="detail-main">
          <div class="card" style="padding:22px"><div class="sk sk-line sk-w40 sk-tall"></div><div class="sk sk-line sk-w90"></div><div class="sk sk-line sk-w70"></div><div class="sk sk-line sk-w55"></div></div>
          <div class="card" style="padding:22px"><div class="sk sk-line sk-w40 sk-tall"></div><div class="sk sk-line sk-w70"></div><div class="sk sk-line sk-w55"></div></div>
        </div>
        <div class="summary-card"><div class="sk sk-line sk-w55 sk-tall"></div><div class="sk sk-line sk-w90"></div><div class="sk sk-line sk-w70"></div><div class="sk sk-line sk-w90"></div></div>
      </div>`;
  }

  function renderError(message, isNotFound = false) {
    content.innerHTML = `
      <div class="breadcrumbs"><a href="/orders" data-link>Мои заказы</a><span class="sep">/</span><span class="current">Заказ</span></div>
      <div class="card">${emptyState({
        iconName: isNotFound ? 'inbox' : 'alert-triangle',
        title: isNotFound ? 'Заказ не найден' : 'Не удалось загрузить заказ',
        text: isNotFound ? 'Возможно, ссылка устарела или заказ относится к другой компании.' : (message || 'Попробуйте ещё раз.'),
        actionHtml: `<a class="btn btn--primary" href="/orders" data-link>К списку заказов</a>${isNotFound ? '' : '<button type="button" class="btn btn--secondary" data-retry-order>Повторить</button>'}`,
      })}</div>`;
  }

  function renderOrder() {
    const o = order;
    const itemsRows = o.items.map((it) => `
      <div class="order-item-row">
        <div>
          <div class="oi-name">${esc(it.name)}</div>
          <div class="oi-meta">Артикул: ${esc(it.sku)}${it.brand ? ` · ${esc(it.brand)}` : ''}</div>
        </div>
        <div class="oi-qty">${fmtNumber(it.qty)} ${esc(it.unit)}</div>
        <div class="oi-price">${fmtMoney(it.price)}</div>
        <div class="oi-sum">${fmtMoney(it.line_total)}</div>
      </div>`).join('');
    const deliveryCostText = o.delivery_cost > 0 ? fmtMoney(o.delivery_cost) : 'Бесплатно';
    const manager = o.manager;
    const managerHtml = manager ? `
      <div class="summary-card">
        <div class="summary-title-sm">Ваш менеджер</div>
        <div class="manager-mini">
          <span class="avatar avatar--amber avatar--lg">${esc((manager.full_name || '').split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase())}</span>
          <div>
            <div class="manager-mini-name">${esc(manager.full_name)}</div>
            <div class="manager-mini-role">${esc(manager.position || 'Персональный менеджер')}</div>
          </div>
        </div>
        <div class="manager-mini-contacts">
          ${manager.phone ? `<a class="manager-mini-contact" href="tel:${esc(manager.phone.replace(/[^\d+]/g, ''))}">${icon('phone', 14)}<span>${esc(manager.phone)}</span></a>` : ''}
          ${manager.email ? `<a class="manager-mini-contact" href="mailto:${esc(manager.email)}">${icon('mail', 14)}<span>${esc(manager.email)}</span></a>` : ''}
        </div>
      </div>` : '';
    const helpNote = ['delivered', 'cancelled'].includes(o.status)
      ? (o.status === 'cancelled' ? 'Заказ отменён. Если это произошло по ошибке — свяжитесь с менеджером.' : 'Заказ закрыт. Счёт и состав заказа остаются доступными для скачивания.')
      : 'Статус обновляется по мере обработки заказа. Если нужны изменения — напишите или позвоните менеджеру.';

    content.innerHTML = `
      <div class="breadcrumbs"><a href="/orders" data-link>Мои заказы</a><span class="sep">/</span><span class="current">${esc(o.order_number)}</span></div>
      ${wasCreated ? `
        <div class="success-banner" role="status">
          <span class="success-banner-icon">${icon('check', 19)}</span>
          <div><div class="success-banner-title">Заказ оформлен и принят в работу</div>
          <div class="success-banner-text">Заказ ${esc(o.order_number)} автоматически передаётся в 1С:УТ. Счёт в PDF уже доступен для скачивания.</div></div>
        </div>` : ''}
      <div class="detail-head">
        <div>
          <div class="detail-title-row">
            <h1 class="detail-title">Заказ ${esc(o.order_number)}</h1>
            ${statusBadge(o.status, o.status_label)}
          </div>
          <div class="detail-meta">
            <span>${icon('calendar', 15)} ${fmtDateTime(o.created_at)}</span>
            <span>${icon('file-text', 15)} Счёт ${esc(o.invoice_number)}</span>
            <span>${icon('percent', 15)} ${esc(o.price_list_name)}${o.discount_percent > 0 ? ` · скидка ${String(Number(o.discount_percent.toFixed(1))).replace('.', ',')}%` : ''}</span>
          </div>
        </div>
        <div class="detail-actions">
          <a class="btn btn--secondary" href="/api/orders/${o.id}/invoice.pdf" title="Скачать счёт на оплату в PDF">${icon('download', 17)} Скачать счёт PDF</a>
          <button type="button" class="btn btn--primary" data-reorder ${reordering ? 'disabled' : ''}>${icon('rotate-ccw', 17)} Повторить заказ</button>
        </div>
      </div>

      <div class="detail-layout">
        <div class="detail-main">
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
            <div class="order-items-foot"><span>Цены указаны с НДС ${String(o.vat_rate).replace('.', ',')}%${o.discount_percent > 0 ? ' и с учётом вашей скидки' : ''}</span><span>${esc(o.price_list_name)}</span></div>
          </section>

          <section class="card">
            <div class="card-head"><div><div class="card-title">Статус заказа</div><div class="card-subtitle">${esc(o.status_description || '')}</div></div></div>
            <div class="card-body">
              ${timelineHtml(o.status_history || [])}
              <div class="summary-note" style="margin:16px 0 0">${icon('info', 16)}<span>${esc(helpNote)}</span></div>
            </div>
          </section>
        </div>

        <aside class="detail-side">
          <div class="summary-card">
            <div class="summary-title-sm">Итоги заказа</div>
            <div class="summary-row"><span>Товары</span><span class="val">${fmtMoney(o.subtotal)}</span></div>
            <div class="summary-row"><span>Доставка</span><span class="val">${deliveryCostText}</span></div>
            <div class="summary-row summary-row--total"><span>Итого</span><span class="val">${fmtMoney(o.total_amount)}</span></div>
            <div class="summary-row summary-row--muted"><span>В том числе НДС ${String(o.vat_rate).replace('.', ',')}%</span><span>${fmtMoney(o.vat_included)}</span></div>
            <div class="info-divider"></div>
            <div class="info-rows">
              <div class="info-row"><span class="k">Способ получения</span><span class="v">${esc(o.customer.delivery_label)}${o.customer.delivery_address ? `<small>${esc(o.customer.delivery_address)}</small>` : ''}</span></div>
              ${o.customer.delivery_method === 'pickup' ? `<div class="info-row"><span class="k">Адрес склада</span><span class="v" style="font-weight:500">${esc(o.pickup_address)}</span></div>` : ''}
              <div class="info-row"><span class="k">Контактное лицо</span><span class="v">${esc(o.customer.contact_name)}<small>${esc(o.customer.contact_phone)}${o.customer.contact_email ? ` · ${esc(o.customer.contact_email)}` : ''}</small></span></div>
              ${o.customer.comment ? `<div class="info-row"><span class="k">Комментарий</span><span class="v" style="font-weight:500">${esc(o.customer.comment)}</span></div>` : ''}
              <div class="info-row"><span class="k">Покупатель</span><span class="v">${esc(o.company.name)}<small>ИНН ${esc(o.company.inn)}${o.company.kpp ? ` · КПП ${esc(o.company.kpp)}` : ''}</small></span></div>
            </div>
          </div>
          ${managerHtml}
        </aside>
      </div>`;

    if (wasCreated) {
      // Убираем ?created=1 из адресной строки, чтобы баннер не повторялся при обновлении
      window.history.replaceState({}, '', `/orders/${o.id}`);
    }
  }

  async function load() {
    const seq = ++reqSeq;
    renderLoading();
    try {
      const data = await api(`/api/orders/${orderId}`);
      if (disposed || seq !== reqSeq) return;
      order = data.order;
      renderOrder();
    } catch (err) {
      if (disposed || seq !== reqSeq) return;
      renderError(err.message, err.status === 404);
    }
  }

  root.addEventListener('click', async (event) => {
    if (event.target.closest('[data-retry-order]')) { load(); return; }
    const reorderBtn = event.target.closest('[data-reorder]');
    if (reorderBtn) {
      if (reordering) return;
      reordering = true;
      setBusy(reorderBtn, true, 'Добавляем…');
      try {
        const data = await api(`/api/orders/${orderId}/reorder`, { method: 'POST' });
        if (disposed) return;
        setCart(data.cart);
        const skipped = data.skipped || [];
        if (data.added > 0) {
          toast(skipped.length
            ? `В корзину добавлено позиций: ${data.added}. Недоступны: ${skipped.join(', ')}`
            : `В корзину добавлено позиций: ${data.added}`, skipped.length ? 'warning' : 'success');
          ctx.navigate('/cart');
        } else {
          reordering = false;
          setBusy(reorderBtn, false);
          toast('Позиции этого заказа сейчас недоступны к заказу', 'warning');
        }
      } catch (err) {
        reordering = false;
        if (!disposed) {
          setBusy(reorderBtn, false);
          toast(err.message || 'Не удалось повторить заказ', 'error');
        }
      }
    }
  });

  load();
  return () => { disposed = true; };
}
