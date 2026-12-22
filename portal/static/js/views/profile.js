// Профиль клиента: реквизиты, условия работы, менеджер и статистика.
import { api } from '../api.js';
import { icon } from '../icons.js';
import {
  esc, fmtMoney, fmtNumber, fmtDateLong, fmtDateTime, initials, discountLabel,
  emptyState,
} from '../ui.js';

export function renderProfile(root, ctx) {
  let disposed = false;

  root.innerHTML = `<div class="page-container page-container--narrow" id="profile-content"></div>`;
  const content = root.querySelector('#profile-content');

  function renderLoading() {
    content.innerHTML = `
      <div class="page-head"><div><div class="sk sk-line sk-w35 sk-tall" style="height:30px;width:300px"></div><div class="sk sk-line sk-w55" style="margin-top:12px"></div></div></div>
      <div class="profile-grid">
        <div class="profile-main"><div class="card" style="padding:22px"><div class="sk sk-line sk-w35 sk-tall"></div><div class="sk sk-line sk-w90"></div><div class="sk sk-line sk-w70"></div><div class="sk sk-line sk-w55"></div></div></div>
        <div class="profile-side"><div class="summary-card"><div class="sk sk-line sk-w55 sk-tall"></div><div class="sk sk-line sk-w90"></div><div class="sk sk-line sk-w70"></div></div></div>
      </div>`;
  }

  function render(profile) {
    const c = profile.company;
    const user = profile.user;
    const manager = profile.manager;
    const pl = profile.price_list;
    const stats = profile.stats;
    const hasDiscount = pl.discount_percent > 0;
    const discountText = hasDiscount ? `−${discountLabel(pl.discount_percent)}` : '0%';
    const lastOrder = profile.last_order;
    const infoItem = (label, value) => `<div class="info-item"><div class="k">${esc(label)}</div><div class="v">${value || '—'}</div></div>`;
    const managerPhoneHref = manager?.phone ? `tel:${esc(manager.phone.replace(/[^\d+]/g, ''))}` : '#';

    content.innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="page-title">Профиль компании</h1>
          <p class="page-subtitle">Реквизиты, персональные условия работы и контакты вашего менеджера. Чтобы изменить данные, напишите менеджеру.</p>
        </div>
      </div>
      <div class="profile-grid">
        <div class="profile-main">
          <section class="card">
            <div class="card-head">
              <div><div class="card-title">Реквизиты и контакты</div><div class="card-subtitle">Данные используются в счетах и документах</div></div>
              <span class="badge badge--green"><span class="badge-dot"></span>Активный клиент</span>
            </div>
            <div class="card-body">
              <div class="profile-company-head">
                <span class="avatar avatar--dark avatar--xl">${esc(initials(c.name))}</span>
                <div>
                  <div class="profile-company-name">${esc(c.name)}</div>
                  <div class="profile-company-sub">ИНН ${esc(c.inn)}${c.kpp ? ` · КПП ${esc(c.kpp)}` : ''} · клиент с ${fmtDateLong(c.created_at)}</div>
                </div>
              </div>
              <div class="info-grid">
                ${infoItem('Юридический адрес', esc(c.legal_address || '—'))}
                ${infoItem('Адрес доставки', esc(c.delivery_address || '—'))}
                ${infoItem('Телефон', esc(c.phone || '—'))}
                ${infoItem('Email', esc(c.email || '—'))}
                ${infoItem('Контактное лицо', esc(c.contact_person || '—'))}
                ${infoItem('ОГРН', esc(c.ogrn || '—'))}
                ${infoItem('Код клиента в 1С:УТ', esc(c.onec_id || '—'))}
                ${infoItem('Форма оплаты', 'Безналичный расчёт, счёт на оплату')}
              </div>
            </div>
          </section>

          <section class="card">
            <div class="card-head">
              <div><div class="card-title">Ваша учётная запись</div><div class="card-subtitle">Под этими данными вы вошли в портал</div></div>
            </div>
            <div class="card-body">
              <div class="profile-user-row">
                <span class="avatar avatar--dark">${esc(initials(user.full_name))}</span>
                <div style="flex:1;min-width:0">
                  <div class="strong">${esc(user.full_name)}</div>
                  <div class="muted" style="font-size:12.5px;margin-top:2px">${esc(user.position || 'Пользователь портала')}</div>
                </div>
                <span class="badge badge--blue">Вы</span>
              </div>
              <div class="info-grid" style="margin-top:14px">
                ${infoItem('Email для входа', esc(user.email))}
                ${infoItem('Телефон', esc(user.phone || '—'))}
              </div>
              <div class="summary-note" style="margin-bottom:0">${icon('info', 16)}<span>Нужно добавить коллег или изменить контакты? Это сделает ваш персональный менеджер — позвоните или напишите ему.</span></div>
            </div>
          </section>
        </div>

        <aside class="profile-side">
          <div class="summary-card">
            <div class="summary-title-sm">Условия работы</div>
            <div class="pricing-highlight">
              <div>
                <div class="pricing-highlight-label">Ваш прайс-лист</div>
                <div class="pricing-highlight-name">${esc(pl.name)}</div>
              </div>
              <div class="pricing-discount">
                <strong>${esc(discountText)}</strong>
                <span>${hasDiscount ? 'скидка' : 'без скидки'}</span>
              </div>
            </div>
            <div class="muted" style="font-size:13px;line-height:1.55">${esc(pl.description || '')}</div>
            <div class="summary-note" style="margin-bottom:14px">${icon('check-circle', 16)}<span>Персональная скидка уже учтена в ценах каталога. Итоговая цена фиксируется в счёте в момент оформления заказа.</span></div>
            <a class="btn btn--primary btn--block" href="/catalog" data-link>${icon('grid', 17)} Перейти в каталог</a>
          </div>

          <div class="summary-card">
            <div class="summary-title-sm">Персональный менеджер</div>
            ${manager ? `
              <div class="manager-profile">
                <div class="manager-mini">
                  <span class="avatar avatar--amber avatar--xl">${esc(initials(manager.full_name))}</span>
                  <div>
                    <div class="manager-mini-name" style="font-size:15.5px">${esc(manager.full_name)}</div>
                    <div class="manager-mini-role">${esc(manager.position || 'Персональный менеджер')}</div>
                  </div>
                </div>
                <div class="manager-profile-contacts">
                  ${manager.phone ? `<a class="manager-profile-contact" href="${managerPhoneHref}">${icon('phone', 17)}<span>${esc(manager.phone)}</span></a>` : ''}
                  ${manager.email ? `<a class="manager-profile-contact" href="mailto:${esc(manager.email)}">${icon('mail', 17)}<span>${esc(manager.email)}</span></a>` : ''}
                </div>
                <div class="muted" style="font-size:12.5px;line-height:1.5">Ваш менеджер поможет с подбором аналогов, сроками поставки, документами и изменениями в заказах.</div>
              </div>` : '<div class="muted" style="font-size:13px">Менеджер будет назначен в ближайшее время.</div>'}
          </div>

          <div class="summary-card">
            <div class="summary-title-sm">Статистика заказов</div>
            <div class="stats-mini-row">
              <div class="stat-mini"><div class="stat-mini-val">${fmtNumber(stats.orders_total)}</div><div class="stat-mini-label">всего заказов</div></div>
              <div class="stat-mini"><div class="stat-mini-val">${fmtNumber(stats.orders_active)}</div><div class="stat-mini-label">в работе</div></div>
              <div class="stat-mini"><div class="stat-mini-val">${fmtNumber(stats.orders_delivered)}</div><div class="stat-mini-label">доставлено</div></div>
            </div>
            <div class="info-divider"></div>
            <div class="info-rows">
              <div class="info-row"><span class="k">Сумма заказов</span><span class="v">${fmtMoney(stats.total_spent)}</span></div>
              ${lastOrder ? `<div class="info-row"><span class="k">Последний заказ</span><span class="v"><a class="text-link" href="/orders/${lastOrder.id}" data-link>${esc(lastOrder.order_number)}</a><small>${fmtDateTime(lastOrder.created_at)} · ${esc(lastOrder.status_label)}</small></span></div>` : ''}
            </div>
            <a class="btn btn--secondary btn--block" href="/orders" data-link style="margin-top:14px">${icon('clipboard', 17)} Все заказы</a>
          </div>
        </aside>
      </div>`;
  }

  function renderError(message) {
    content.innerHTML = `<div class="card">${emptyState({
      iconName: 'alert-triangle', title: 'Не удалось загрузить профиль', text: message || 'Попробуйте ещё раз.',
      actionHtml: `<button type="button" class="btn btn--primary" data-retry-profile>Повторить</button>`,
    })}</div>`;
  }

  async function load() {
    renderLoading();
    try {
      const data = await api('/api/profile');
      if (disposed) return;
      render(data.profile);
      document.title = 'Профиль компании — ПромКомплект';
    } catch (err) {
      if (disposed) return;
      renderError(err.message);
    }
  }

  root.addEventListener('click', (event) => {
    if (event.target.closest('[data-retry-profile]')) load();
  });

  load();
  return () => { disposed = true; };
}
