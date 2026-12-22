// Оформление заказа: контакты, способ получения, итоги и отправка в 1С.
import { api } from '../api.js';
import { state, setCart } from '../store.js';
import { icon } from '../icons.js';
import {
  esc, fmtMoney, fmtNumber, plural, toast, errorAlert, emptyState,
  applyFieldErrors, clearFieldErrors, setBusy,
} from '../ui.js';

export function renderCheckout(root, ctx) {
  let disposed = false;
  let cart = null;
  let profile = null;
  let deliveryMethod = 'pickup';
  let deliveryAddress = '';
  let loading = true;
  let loadError = '';
  let submitting = false;

  root.innerHTML = `<div class="page-container page-container--narrow" id="checkout-content"></div>`;
  const content = root.querySelector('#checkout-content');

  function pageHead() {
    return `
      <div class="breadcrumbs">
        <a href="/cart" data-link>Корзина</a><span class="sep">/</span><span class="current">Оформление заказа</span>
      </div>
      <div class="page-head">
        <div>
          <h1 class="page-title">Оформление заказа</h1>
          <p class="page-subtitle">Проверьте контакты и способ получения. После подтверждения заказ автоматически уйдёт в 1С:УТ, а счёт в PDF появится в карточке заказа.</p>
        </div>
      </div>`;
  }

  function renderLoading() {
    content.innerHTML = `${pageHead()}
      <div class="checkout-layout">
        <div class="checkout-form">
          ${[1, 2].map(() => `<div class="form-card"><div class="form-card-head"><span class="sk sk-circle" style="width:28px;height:28px"></span><div class="sk sk-line sk-w35" style="width:220px;margin:0"></div></div><div class="form-card-body"><div class="sk sk-line sk-w90"></div><div class="sk sk-line sk-w70"></div><div class="sk sk-line sk-w55"></div></div></div>`).join('')}
        </div>
        <div class="summary-card"><div class="sk sk-line sk-w55 sk-tall"></div><div class="sk sk-line sk-w90"></div><div class="sk sk-line sk-w70"></div><div class="sk sk-line sk-w90"></div><div class="sk sk-line sk-w55 sk-tall" style="height:46px;border-radius:11px;margin-top:18px"></div></div>
      </div>`;
  }

  function renderLoadError() {
    content.innerHTML = `${pageHead()}
      <div class="card">${emptyState({
        iconName: 'alert-triangle', title: 'Не удалось подготовить заказ', text: loadError || 'Попробуйте ещё раз.',
        actionHtml: `<button type="button" class="btn btn--primary" data-checkout-retry>Повторить</button><a class="btn btn--secondary" href="/cart" data-link>Вернуться в корзину</a>`,
      })}</div>`;
  }

  function renderEmpty() {
    content.innerHTML = `${pageHead()}
      <div class="card">${emptyState({
        iconName: 'cart', title: 'Корзина пуста',
        text: 'Добавьте товары в корзину, чтобы оформить заказ. Цены и остатки рассчитаны по вашему прайс-листу.',
        actionHtml: `<a class="btn btn--primary btn--lg" href="/catalog" data-link>${icon('grid', 18)} Перейти в каталог</a>`,
      })}</div>`;
  }

  function deliveryDetailsHtml() {
    if (deliveryMethod === 'pickup') {
      return `<div class="pickup-box">${icon('map-pin', 19)}<div><strong style="color:var(--ink)">Склад отгрузки</strong><br>${esc(cart.pickup_address || 'Адрес склада уточнит менеджер')}<br><span class="muted">Отгрузка по будням 9:00–18:00. Для проезда транспорта закажите пропуск у менеджера.</span></div></div>`;
    }
    return `
      <div class="field" id="address-field">
        <label class="field-label" for="delivery_address">Адрес доставки <span class="req">*</span></label>
        <input class="input" id="delivery_address" name="delivery_address" type="text" value="${esc(deliveryAddress)}" placeholder="Город, улица, дом, корпус, офис / склад" autocomplete="street-address" maxlength="300">
        <div class="field-hint">Укажите этаж, офис или склад и необходимость пропуска на территорию — это можно добавить в комментарий.</div>
      </div>`;
  }

  function summaryHtml() {
    const deliveryCost = deliveryMethod === 'delivery' && cart.subtotal < cart.delivery.free_from ? cart.delivery.fee : 0;
    const total = cart.subtotal + deliveryCost;
    const vatRate = Number(cart.vat_rate || 20);
    const vat = Math.round((total * vatRate / (100 + vatRate)) * 100) / 100;
    const deliveryValue = deliveryCost > 0
      ? fmtMoney(deliveryCost)
      : deliveryMethod === 'pickup' ? 'Бесплатно' : '<span style="color:var(--success);font-weight:600">Бесплатно</span>';
    const discountRow = cart.discount_percent > 0 ? `
      <div class="summary-row summary-row--muted">
        <span>Скидка по прайс-листу «${esc(cart.price_list_name)}»</span>
        <span class="discount-chip">−${String(Number(Number(cart.discount_percent).toFixed(1))).replace('.', ',')}%</span>
      </div>` : '';
    const itemsHtml = cart.items.map((item) => `
      <div class="checkout-item">
        <div class="checkout-item-name">${esc(item.name)} <span class="qty">× ${fmtNumber(item.qty)} ${esc(item.unit)}</span></div>
        <div class="checkout-item-sum">${fmtMoney(item.line_total)}</div>
      </div>`).join('');
    const freeNote = deliveryMethod === 'delivery' && deliveryCost > 0
      ? `<div class="summary-row summary-row--muted"><span>До бесплатной доставки</span><span>${fmtMoney(cart.delivery.free_from - cart.subtotal)}</span></div>`
      : '';
    return `
      <div class="summary-title">Ваш заказ</div>
      <div class="checkout-items">${itemsHtml}</div>
      <div class="summary-row"><span>Товары (${cart.positions} ${plural(cart.positions, ['позиция', 'позиции', 'позиций'])})</span><span class="val">${fmtMoney(cart.subtotal)}</span></div>
      ${discountRow}
      <div class="summary-row"><span>Доставка</span><span class="val">${deliveryValue}</span></div>
      ${freeNote}
      <div class="summary-row summary-row--total"><span>Итого</span><span class="val">${fmtMoney(total)}</span></div>
      <div class="summary-row summary-row--muted"><span>В том числе НДС ${String(vatRate).replace('.', ',')}%</span><span>${fmtMoney(vat)}</span></div>
      <div class="summary-note">${icon('file-text', 16)}<span>После оформления заказ получит номер, будет передан в 1С:УТ и станет доступен для скачивания счёта в PDF.</span></div>
      <button type="submit" form="checkout-form" class="btn btn--primary btn--lg btn--block" id="place-order-btn" ${submitting ? 'disabled' : ''}>${icon('check', 19)} Подтвердить заказ</button>
      <div class="checkout-trust">${icon('lock', 14)}<span>Безопасное соединение · заказ увидит только ваша компания и менеджер</span></div>`;
  }

  function updateSummary() {
    const el = content.querySelector('#checkout-summary');
    if (el) el.innerHTML = summaryHtml();
  }

  function updateDeliveryDetails() {
    const el = content.querySelector('#delivery-details');
    if (el) el.innerHTML = deliveryDetailsHtml();
    updateSummary();
  }

  function renderForm() {
    const company = profile.company;
    const user = profile.user;
    const contactName = user.full_name || company.contact_person || '';
    const contactPhone = user.phone || company.phone || '';
    const contactEmail = user.email || company.email || '';
    content.innerHTML = `${pageHead()}
      <form id="checkout-form" novalidate autocomplete="on">
        <div id="checkout-error" style="margin-bottom:14px"></div>
        <div class="checkout-layout">
          <div class="checkout-form">
            <section class="form-card">
              <div class="form-card-head">
                <span class="step-num">1</span>
                <div><div class="form-card-title">Контактное лицо</div><div class="form-card-sub">С кем менеджеру согласовать состав и доставку</div></div>
              </div>
              <div class="form-card-body">
                <div class="form-grid">
                  <div class="field">
                    <label class="field-label" for="contact_name">Имя и фамилия <span class="req">*</span></label>
                    <input class="input" id="contact_name" name="contact_name" type="text" value="${esc(contactName)}" placeholder="Иван Петров" maxlength="120" autocomplete="name">
                  </div>
                  <div class="field">
                    <label class="field-label" for="contact_phone">Телефон <span class="req">*</span></label>
                    <input class="input" id="contact_phone" name="contact_phone" type="tel" value="${esc(contactPhone)}" placeholder="+7 (___) ___-__-__" maxlength="30" autocomplete="tel">
                  </div>
                  <div class="field">
                    <label class="field-label" for="contact_email">Email для документов</label>
                    <input class="input" id="contact_email" name="contact_email" type="email" value="${esc(contactEmail)}" placeholder="name@company.ru" maxlength="120" autocomplete="email">
                  </div>
                  <div class="field">
                    <label class="field-label" for="checkout_company">Компания</label>
                    <input class="input" id="checkout_company" type="text" value="${esc(company.name)}" readonly tabindex="-1">
                  </div>
                </div>
              </div>
            </section>

            <section class="form-card">
              <div class="form-card-head">
                <span class="step-num">2</span>
                <div><div class="form-card-title">Способ получения</div><div class="form-card-sub">Самовывоз со склада или доставка до адреса</div></div>
              </div>
              <div class="form-card-body">
                <div class="choice-grid" role="radiogroup" aria-label="Способ получения">
                  <label class="choice-card">
                    <input type="radio" name="delivery_method" value="pickup" ${deliveryMethod === 'pickup' ? 'checked' : ''}>
                    <span class="choice-icon">${icon('building', 21)}</span>
                    <span><span class="choice-title">Самовывоз со склада</span><span class="choice-desc" style="display:block">Бесплатно · г. Москва, ул. Автозаводская, 17, стр. 2</span></span>
                  </label>
                  <label class="choice-card">
                    <input type="radio" name="delivery_method" value="delivery" ${deliveryMethod === 'delivery' ? 'checked' : ''}>
                    <span class="choice-icon">${icon('truck', 21)}</span>
                    <span><span class="choice-title">Доставка до адреса</span><span class="choice-desc" style="display:block">${fmtMoney(cart.delivery.fee)} · бесплатно от ${fmtMoney(cart.delivery.free_from)}</span></span>
                  </label>
                </div>
                <div id="delivery-details">${deliveryDetailsHtml()}</div>
                <div class="field" style="margin-top:16px">
                  <label class="field-label" for="comment">Комментарий к заказу</label>
                  <textarea class="input" id="comment" name="comment" maxlength="1000" placeholder="Например: нужен пропуск на транспорт, упаковать в два места, срок поставки"></textarea>
                </div>
              </div>
            </section>
          </div>
          <aside class="checkout-side" aria-label="Итоги заказа">
            <div class="summary-card" id="checkout-summary">${summaryHtml()}</div>
          </aside>
        </div>
      </form>`;
    clearFieldErrors(content.querySelector('#checkout-form'));
  }

  function collect() {
    const form = content.querySelector('#checkout-form');
    const get = (name) => {
      const el = form.elements[name];
      return el ? String(el.value || '').trim() : '';
    };
    return {
      contact_name: get('contact_name'),
      contact_phone: get('contact_phone'),
      contact_email: get('contact_email'),
      delivery_method: deliveryMethod,
      delivery_address: deliveryMethod === 'delivery' ? get('delivery_address') : '',
      comment: get('comment'),
    };
  }

  function validate(data) {
    const errors = {};
    if (data.contact_name.length < 2) errors.contact_name = 'Укажите имя и фамилию';
    if (data.contact_phone.replace(/\D/g, '').length < 10) errors.contact_phone = 'Укажите телефон для связи';
    if (data.contact_email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(data.contact_email)) errors.contact_email = 'Проверьте email';
    if (data.delivery_method === 'delivery' && data.delivery_address.length < 5) errors.delivery_address = 'Укажите адрес доставки';
    return errors;
  }

  async function submitOrder(form) {
    if (submitting) return;
    clearFieldErrors(form);
    const errorBox = form.querySelector('#checkout-error');
    errorBox.innerHTML = '';
    const data = collect();
    const errors = validate(data);
    if (Object.keys(errors).length) {
      applyFieldErrors(form, errors);
      const first = Object.keys(errors)[0];
      toast('Проверьте выделенные поля', 'warning');
      const el = form.elements[first] || form.querySelector(`[name="${first}"]`);
      if (el) el.focus();
      return;
    }
    submitting = true;
    const btn = content.querySelector('#place-order-btn');
    setBusy(btn, true, 'Оформляем заказ…');
    const controls = [...form.querySelectorAll('input, textarea')];
    controls.forEach((el) => { el.disabled = true; });
    try {
      const result = await api('/api/orders', { method: 'POST', body: data });
      if (disposed) return;
      setCart({ items: [], positions: 0, units: 0, subtotal: 0, vat_included: 0, delivery: { fee: 0, free_from: 0, threshold_left: 0 } });
      ctx.navigate(`/orders/${result.order.id}?created=1`, { replace: true });
    } catch (err) {
      submitting = false;
      controls.forEach((el) => { el.disabled = false; });
      const currentBtn = content.querySelector('#place-order-btn');
      setBusy(currentBtn, false);
      errorBox.innerHTML = errorAlert(err.message || 'Не удалось оформить заказ');
      if (err.fields && Object.keys(err.fields).length) applyFieldErrors(form, err.fields);
      const top = errorBox.getBoundingClientRect().top + window.scrollY - 100;
      window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    }
  }

  root.addEventListener('change', (event) => {
    const target = event.target;
    if (target.name === 'delivery_method') {
      deliveryMethod = target.value === 'delivery' ? 'delivery' : 'pickup';
      const addressInput = content.querySelector('#delivery_address');
      if (addressInput) deliveryAddress = addressInput.value;
      const form = content.querySelector('#checkout-form');
      const addressError = form?.querySelector('#address-field.has-error');
      updateDeliveryDetails();
      const err = content.querySelector('#checkout-error');
      if (err) err.innerHTML = '';
      if (addressError) {
        // Ошибка адреса больше не актуальна после смены способа получения
        content.querySelector('#address-field')?.classList.remove('has-error');
      }
    }
  });

  root.addEventListener('input', (event) => {
    if (event.target.id === 'delivery_address') deliveryAddress = event.target.value;
  });

  root.addEventListener('submit', (event) => {
    if (event.target.id === 'checkout-form') {
      event.preventDefault();
      submitOrder(event.target);
    }
  });

  root.addEventListener('click', (event) => {
    if (event.target.closest('[data-checkout-retry]')) load();
  });

  async function load() {
    loading = true;
    loadError = '';
    renderLoading();
    try {
      const [cartData, profileData] = await Promise.all([api('/api/cart'), api('/api/profile')]);
      if (disposed) return;
      cart = cartData;
      profile = profileData.profile;
      setCart(cartData);
      loading = false;
      if (!cart.items.length) {
        renderEmpty();
        return;
      }
      deliveryAddress = profile.company.delivery_address || profile.company.legal_address || '';
      deliveryMethod = 'pickup';
      renderForm();
    } catch (err) {
      if (disposed) return;
      loading = false;
      loadError = err.message || 'Проверьте подключение и попробуйте ещё раз.';
      renderLoadError();
    }
  }

  load();

  return () => { disposed = true; };
}
