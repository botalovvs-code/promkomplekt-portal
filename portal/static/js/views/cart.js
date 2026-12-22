// Корзина: серверное состояние, изменение количества, итоги и переход к оформлению.
import { api } from '../api.js';
import { state, setCart } from '../store.js';
import { icon } from '../icons.js';
import {
  esc, fmtMoney, fmtNumber, plural, toast, stockBadge, discountLabel,
  emptyState, confirmDialog,
} from '../ui.js';

export function renderCart(root, ctx) {
  let cart = state.cart;
  let loading = !cart;
  let busy = false;
  let disposed = false;
  let errorMessage = '';

  root.innerHTML = `<div class="page-container page-container--narrow"><div id="cart-content"></div></div>`;
  const content = root.querySelector('#cart-content');

  function setSubtitle(text) {
    const el = root.querySelector('#cart-subtitle');
    if (el) el.textContent = text;
  }

  function itemHtml(item) {
    const stockNote = item.stock_qty > 0 && item.qty > item.stock_qty
      ? `<div class="cart-item-warning">В наличии ${fmtNumber(item.stock_qty)} шт — остальное оформим под заказ</div>`
      : item.stock_qty <= 0
        ? `<div class="cart-item-warning">Под заказ — срок поставки уточнит менеджер</div>`
        : '';
    return `
      <div class="cart-item" data-product-id="${item.product_id}">
        <div class="cart-item-icon">${icon(item.category_icon || 'package', 22)}</div>
        <div class="cart-item-main">
          <div class="cart-item-name">${esc(item.name)}</div>
          <div class="cart-item-meta"><span class="strong">${esc(item.brand)}</span><span>·</span><span>Артикул ${esc(item.sku)}</span></div>
          <div class="cart-item-stock">${stockBadge(item)}</div>
          ${stockNote}
        </div>
        <div class="cart-item-price">${fmtMoney(item.price)}</div>
        <div class="cart-item-stepper">
          <div class="qty-stepper" role="group" aria-label="Количество: ${esc(item.name)}">
            <button type="button" data-qty-minus="${item.product_id}" ${item.qty <= 1 ? 'disabled' : ''} aria-label="Уменьшить количество">−</button>
            <span class="qty-val">${fmtNumber(item.qty)}</span>
            <button type="button" data-qty-plus="${item.product_id}" aria-label="Увеличить количество">+</button>
          </div>
        </div>
        <div class="cart-item-total">${fmtMoney(item.line_total)}</div>
        <button type="button" class="icon-btn icon-btn--danger cart-item-remove" data-remove-item="${item.product_id}" aria-label="Удалить «${esc(item.name)}» из корзины" title="Удалить из корзины">${icon('trash', 18)}</button>
      </div>`;
  }

  function summaryHtml(c) {
    const threshold = c.delivery.threshold_left;
    const pct = threshold > 0 && c.delivery.free_from > 0
      ? Math.max(4, Math.min(100, Math.round((c.subtotal / c.delivery.free_from) * 100)))
      : 100;
    const deliveryText = threshold > 0
      ? `До бесплатной доставки — <strong>${fmtMoney(threshold)}</strong>`
      : 'Доставка по адресу — <strong>бесплатно</strong>';
    const discountRow = c.discount_percent > 0 ? `
      <div class="summary-row summary-row--muted">
        <span>Скидка по прайс-листу «${esc(c.price_list_name)}»</span>
        <span class="discount-chip">−${discountLabel(c.discount_percent)}</span>
      </div>` : '';
    return `
      <aside class="cart-summary" aria-label="Итоги заказа">
        <div class="summary-card">
          <div class="summary-title">Ваш заказ</div>
          <div class="summary-row"><span>Товары (${c.positions} ${plural(c.positions, ['позиция', 'позиции', 'позиций'])})</span><span class="val">${fmtMoney(c.subtotal)}</span></div>
          ${discountRow}
          <div class="summary-row"><span>Доставка</span><span class="val" style="font-weight:500;color:var(--muted)">при оформлении</span></div>
          <div class="delivery-progress">
            <div class="delivery-progress-text">${deliveryText}</div>
            <div class="delivery-progress-bar"><div class="delivery-progress-fill ${threshold <= 0 ? 'is-free' : ''}" style="width:${pct}%"></div></div>
          </div>
          <div class="summary-row summary-row--total"><span>Итого</span><span class="val">${fmtMoney(c.subtotal)}</span></div>
          <div class="summary-row summary-row--muted"><span>В том числе НДС ${String(c.vat_rate ?? 20).replace('.', ',')}%</span><span>${fmtMoney(c.vat_included)}</span></div>
          <div class="summary-actions">
            <button type="button" class="btn btn--primary btn--lg btn--block" data-checkout ${busy ? 'disabled' : ''}>Оформить заказ ${icon('arrow-right', 18)}</button>
            <a class="btn btn--secondary btn--block" href="/catalog" data-link>Продолжить покупки</a>
          </div>
          <div class="summary-perks">
            <div class="summary-perk">${icon('file-text', 15)}<span>Счёт на оплату в PDF — сразу после оформления</span></div>
            <div class="summary-perk">${icon('database', 15)}<span>Заказ автоматически передаётся в 1С:УТ</span></div>
            <div class="summary-perk">${icon('shield', 15)}<span>Цены и остатки пересчитываются на момент оформления</span></div>
          </div>
          <div style="text-align:center;margin-top:14px">
            <button type="button" class="text-link" data-clear-cart ${busy ? 'disabled' : ''} style="color:var(--muted);font-weight:500;font-size:12.5px">Очистить корзину</button>
          </div>
        </div>
      </aside>`;
  }

  function render() {
    if (loading) {
      content.innerHTML = `
        <div class="page-head"><div><h1 class="page-title">Корзина</h1><p class="page-subtitle" id="cart-subtitle">Загружаем выбранные позиции…</p></div></div>
        <div class="cart-layout">
          <div class="card">
            ${[1, 2, 3].map(() => `<div class="cart-skeleton"><div class="sk sk-circle" style="width:44px;height:44px;flex-shrink:0"></div><div style="flex:1"><div class="sk sk-line sk-w55 sk-tall"></div><div class="sk sk-line sk-w35"></div></div><div class="sk sk-line" style="width:86px;height:34px;margin:0"></div></div>`).join('')}
          </div>
          <div class="summary-card"><div class="sk sk-line sk-w55 sk-tall"></div><div class="sk sk-line sk-w90"></div><div class="sk sk-line sk-w70"></div><div class="sk sk-line sk-w90"></div><div class="sk sk-line sk-w55 sk-tall" style="height:44px;border-radius:10px;margin-top:18px"></div></div>
        </div>`;
      return;
    }
    if (errorMessage) {
      content.innerHTML = `
        <div class="page-head"><div><h1 class="page-title">Корзина</h1></div></div>
        <div class="card">${emptyState({ iconName: 'alert-triangle', title: 'Не удалось загрузить корзину', text: errorMessage, actionHtml: `<button type="button" class="btn btn--primary" data-reload-cart>Повторить</button>` })}</div>`;
      return;
    }
    if (!cart || !cart.items.length) {
      content.innerHTML = `
        <div class="page-head"><div><h1 class="page-title">Корзина</h1><p class="page-subtitle">Здесь появятся выбранные комплектующие.</p></div></div>
        <div class="card">${emptyState({
          iconName: 'cart',
          title: 'Корзина пока пуста',
          text: 'Найдите нужные позиции в каталоге — цены и остатки уже рассчитаны по вашему прайс-листу.',
          actionHtml: `<a class="btn btn--primary btn--lg" href="/catalog" data-link>${icon('grid', 18)} Перейти в каталог</a>`,
        })}</div>`;
      return;
    }
    content.innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="page-title">Корзина</h1>
          <p class="page-subtitle" id="cart-subtitle">${cart.positions} ${plural(cart.positions, ['позиция', 'позиции', 'позиций'])} · ${fmtNumber(cart.units)} ${plural(cart.units, ['единица', 'единицы', 'единиц'])} товара · цены по прайс-листу «${esc(cart.price_list_name)}»</p>
        </div>
        <div class="page-head-actions"><a class="btn btn--ghost" href="/catalog" data-link>${icon('arrow-left', 17)} В каталог</a></div>
      </div>
      <div class="cart-layout">
        <div class="card cart-list">${cart.items.map(itemHtml).join('')}</div>
        ${summaryHtml(cart)}
      </div>`;
  }

  function applyCart(payload) {
    cart = payload;
    loading = false;
    errorMessage = '';
    setCart(payload);
    if (!disposed) render();
  }

  async function load({ silent = false } = {}) {
    if (!silent) { loading = true; render(); }
    try {
      const data = await api('/api/cart');
      if (disposed) return;
      applyCart(data);
    } catch (err) {
      if (disposed) return;
      loading = false;
      errorMessage = err.message || 'Проверьте подключение и попробуйте ещё раз.';
      render();
    }
  }

  async function mutate(action) {
    if (busy) return;
    busy = true;
    try {
      const data = await action();
      if (disposed) return;
      busy = false;
      applyCart(data);
    } catch (err) {
      busy = false;
      toast(err.message || 'Не удалось изменить корзину', 'error');
      if (err.status === 404 || err.code === 'not_found') load({ silent: true });
    }
  }

  function changeQty(productId, delta) {
    const item = cart?.items.find((i) => i.product_id === productId);
    if (!item) return;
    const next = Math.min(99999, item.qty + delta);
    if (next < 1) return;
    mutate(() => api(`/api/cart/items/${productId}`, { method: 'PATCH', body: { qty: next } }));
  }

  root.addEventListener('click', async (event) => {
    if (event.target.closest('[data-reload-cart]')) { load(); return; }

    const plus = event.target.closest('[data-qty-plus]');
    if (plus) { changeQty(Number(plus.dataset.qtyPlus), 1); return; }
    const minus = event.target.closest('[data-qty-minus]');
    if (minus) { changeQty(Number(minus.dataset.qtyMinus), -1); return; }

    const removeBtn = event.target.closest('[data-remove-item]');
    if (removeBtn) {
      const productId = Number(removeBtn.dataset.removeItem);
      const item = cart?.items.find((i) => i.product_id === productId);
      if (!item) return;
      mutate(async () => {
        const data = await api(`/api/cart/items/${productId}`, { method: 'DELETE' });
        toast(`«${item.name}» удалён из корзины`, 'info');
        return data;
      });
      return;
    }

    if (event.target.closest('[data-clear-cart]')) {
      if (busy) return;
      const ok = await confirmDialog({
        title: 'Очистить корзину?',
        message: 'Все выбранные позиции будут удалены из корзины. Каталог и история заказов останутся доступны.',
        confirmLabel: 'Очистить', cancelLabel: 'Отмена', danger: true,
      });
      if (!ok) return;
      mutate(async () => {
        const data = await api('/api/cart', { method: 'DELETE' });
        toast('Корзина очищена', 'info');
        return data;
      });
      return;
    }

    if (event.target.closest('[data-checkout]')) {
      if (busy || !cart?.items.length) return;
      ctx.navigate('/checkout');
    }
  });

  render();
  load({ silent: !!state.cart });

  return () => { disposed = true; };
}
