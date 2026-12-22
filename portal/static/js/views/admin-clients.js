// Клиенты для сотрудников: список, фильтры, создание/редактирование, цены и пользователи.
import { api } from '../api.js';
import { state } from '../store.js';
import { icon } from '../icons.js';
import {
  esc, fmtMoney, fmtNumber, fmtDateLong, fmtDateTime, initials, badge, emptyState,
  toast, errorAlert, applyFieldErrors, clearFieldErrors, setBusy, debounce, discountLabel, plural, openModal,
} from '../ui.js';

const STATUS_OPTIONS = [['all', 'Все клиенты'], ['active', 'Активные'], ['inactive', 'Отключённые']];
const STATUS_VALUES = STATUS_OPTIONS.map(([v]) => v);

export function renderAdminClients(root, ctx) {
  const qs = ctx.query;
  const isAdmin = state.user.role === 'admin';
  const openParam = parseInt(qs.get('open') || '', 10);
  const filters = {
    q: (qs.get('q') || '').trim().slice(0, 120),
    manager_id: isAdmin && qs.get('manager_id') ? qs.get('manager_id') : '',
    price_list_id: qs.get('price_list_id') || '',
    status: STATUS_VALUES.includes(qs.get('status')) ? qs.get('status') : 'all',
    page: Math.max(1, parseInt(qs.get('page') || '1', 10) || 1),
  };
  let managers = [];
  let priceLists = [];
  let lookupsLoaded = false;
  let reqSeq = 0;
  let disposed = false;
  let activeModal = null;

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Клиенты</h1>
        <p class="page-subtitle" id="admin-clients-subtitle">Юридические лица, закреплённые прайс-листы, скидки и персональные менеджеры.</p>
      </div>
      <div class="page-head-actions">
        <button type="button" class="btn btn--primary" data-add-client>${icon('plus', 18)} Добавить клиента</button>
      </div>
    </div>

    <div class="filter-bar">
      <div class="field field--wide">
        <label class="field-label" for="clients-search">Поиск</label>
        <div class="input-wrap">${icon('search', 17)}<input class="input" id="clients-search" type="search" placeholder="Название, ИНН, контакт или email" value="${esc(filters.q)}" autocomplete="off"></div>
      </div>
      ${isAdmin ? `
      <div class="field">
        <label class="field-label" for="clients-manager">Менеджер</label>
        <select class="input" id="clients-manager"><option value="">Все менеджеры</option></select>
      </div>` : ''}
      <div class="field">
        <label class="field-label" for="clients-pricelist">Прайс-лист</label>
        <select class="input" id="clients-pricelist"><option value="">Все прайс-листы</option></select>
      </div>
      <div class="field">
        <label class="field-label" for="clients-status">Статус</label>
        <select class="input" id="clients-status">
          ${STATUS_OPTIONS.map(([v, l]) => `<option value="${v}" ${filters.status === v ? 'selected' : ''}>${l}</option>`).join('')}
        </select>
      </div>
      <div class="filter-bar-actions">
        <button type="button" class="btn btn--ghost" data-reset-client-filters>Сбросить</button>
      </div>
    </div>

    <div class="table-card">
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr><th>Клиент</th><th>Контакты</th><th>Менеджер</th><th>Условия</th><th>Заказы</th><th>Статус</th><th></th></tr>
          </thead>
          <tbody id="clients-body">
            ${[1, 2, 3, 4, 5].map(() => `<tr class="table-skeleton-row"><td colspan="7"><div class="sk sk-line sk-w90" style="margin:0"></div></td></tr>`).join('')}
          </tbody>
        </table>
      </div>
      <div class="table-foot" id="clients-foot"></div>
    </div>`;

  const tbody = root.querySelector('#clients-body');
  const foot = root.querySelector('#clients-foot');
  const subtitle = root.querySelector('#admin-clients-subtitle');
  const searchInput = root.querySelector('#clients-search');
  const managerSelect = root.querySelector('#clients-manager');
  const priceListSelect = root.querySelector('#clients-pricelist');
  const statusSelect = root.querySelector('#clients-status');

  function syncUrl() {
    const p = new URLSearchParams();
    if (filters.q) p.set('q', filters.q);
    if (filters.manager_id) p.set('manager_id', filters.manager_id);
    if (filters.price_list_id) p.set('price_list_id', filters.price_list_id);
    if (filters.status !== 'all') p.set('status', filters.status);
    if (filters.page > 1) p.set('page', String(filters.page));
    const q = p.toString();
    window.history.replaceState({}, '', '/admin/clients' + (q ? `?${q}` : ''));
  }

  async function loadLookups() {
    try {
      const [m, p] = await Promise.all([api('/api/admin/managers'), api('/api/admin/price-lists')]);
      managers = m.items || [];
      priceLists = p.items || [];
      lookupsLoaded = true;
      if (managerSelect) {
        managerSelect.innerHTML = '<option value="">Все менеджеры</option>' + managers.map((mgr) =>
          `<option value="${mgr.id}" ${String(filters.manager_id) === String(mgr.id) ? 'selected' : ''}>${esc(mgr.full_name)}</option>`).join('');
      }
      priceListSelect.innerHTML = '<option value="">Все прайс-листы</option>' + priceLists.map((pl) =>
        `<option value="${pl.id}" ${String(filters.price_list_id) === String(pl.id) ? 'selected' : ''}>${esc(pl.name)}</option>`).join('');
    } catch (err) {
      lookupsLoaded = false;
      toast(err.message || 'Не удалось загрузить справочники менеджеров и прайс-листов', 'error');
    }
  }

  function rowsSkeleton() {
    tbody.innerHTML = [1, 2, 3, 4, 5, 6].map(() => `
      <tr class="table-skeleton-row">
        <td><div class="ref-cell"><div class="sk sk-circle" style="width:30px;height:30px"></div><div style="flex:1"><div class="sk sk-line sk-w60" style="margin:0 0 7px"></div><div class="sk sk-line sk-w40" style="margin:0;height:9px"></div></div></div></td>
        <td><div class="sk sk-line sk-w65" style="margin:0 0 7px"></div><div class="sk sk-line sk-w45" style="margin:0;height:9px"></div></td>
        <td><div class="sk sk-line sk-w60" style="margin:0"></div></td>
        <td><div class="sk sk-line sk-w55" style="margin:0 0 7px"></div><div class="sk sk-line sk-w35" style="margin:0;height:18px;border-radius:6px"></div></td>
        <td><div class="sk sk-line sk-w55" style="margin:0 0 7px"></div><div class="sk sk-line sk-w45" style="margin:0;height:9px"></div></td>
        <td><div class="sk sk-line sk-w65" style="margin:0;height:24px;border-radius:999px"></div></td>
        <td></td>
      </tr>`).join('');
    foot.innerHTML = '';
  }

  function rowHtml(c) {
    return `
      <tr class="row-clickable" data-client-open="${c.id}" tabindex="0">
        <td>
          <div class="ref-cell">
            <span class="avatar avatar--dark avatar--sm">${esc(initials(c.name))}</span>
            <div class="ref-cell-text">
              <div class="cell-main">${esc(c.name)}</div>
              <div class="cell-sub">ИНН ${esc(c.inn)}${c.kpp ? ` · КПП ${esc(c.kpp)}` : ''}</div>
            </div>
          </div>
        </td>
        <td>
          <div class="cell-main" style="font-weight:600">${esc(c.contact_person || '—')}</div>
          <div class="cell-sub">${c.email ? esc(c.email) : '—'}${c.phone ? `<br>${esc(c.phone)}` : ''}</div>
        </td>
        <td><span style="font-size:13px">${esc(c.manager.full_name)}</span></td>
        <td>
          <div class="cell-main" style="font-size:13px">${esc(c.price_list.name)}</div>
          <div class="cell-sub" style="display:flex;align-items:center;gap:6px;margin-top:4px">${c.discount_percent > 0
            ? `<span class="discount-chip">−${discountLabel(c.discount_percent)}</span><span>скидка</span>`
            : `<span class="tag-soft tag-soft--gray">0%</span><span>без скидки</span>`}</div>
        </td>
        <td>
          <div class="cell-strong">${fmtNumber(c.orders_count)} ${plural(c.orders_count, ['заказ', 'заказа', 'заказов'])}</div>
          <div class="cell-sub">${fmtMoney(c.revenue)}</div>
        </td>
        <td>${c.is_active ? badge('green', 'Активен') : badge('gray', 'Отключён')}</td>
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

  async function loadList() {
    const seq = ++reqSeq;
    rowsSkeleton();
    const p = new URLSearchParams();
    if (filters.q) p.set('q', filters.q);
    if (filters.manager_id && isAdmin) p.set('manager_id', filters.manager_id);
    if (filters.price_list_id) p.set('price_list_id', filters.price_list_id);
    if (filters.status !== 'all') p.set('status', filters.status);
    p.set('page', String(filters.page));
    try {
      const data = await api(`/api/admin/clients?${p.toString()}`);
      if (disposed || seq !== reqSeq) return;
      filters.page = data.page || 1;
      subtitle.innerHTML = `Найдено клиентов: <strong>${fmtNumber(data.total)}</strong>${filters.q || filters.status !== 'all' || filters.price_list_id || filters.manager_id ? ' по выбранным фильтрам' : ` · всего в базе ${fmtNumber(data.total)}`}. Нажмите на строку, чтобы открыть карточку.`;
      if (!data.items.length) {
        tbody.innerHTML = `<tr><td colspan="7">${emptyState({
          iconName: 'users', title: 'Клиенты не найдены', text: 'Попробуйте изменить запрос или сбросить фильтры.',
          actionHtml: `<button type="button" class="btn btn--secondary" data-reset-client-filters>Сбросить фильтры</button>`,
        })}</td></tr>`;
        foot.innerHTML = '<span class="table-foot-info">Показано 0 клиентов</span>';
      } else {
        tbody.innerHTML = data.items.map(rowHtml).join('');
        const from = (data.page - 1) * data.per_page + 1;
        const to = Math.min(data.total, data.page * data.per_page);
        foot.innerHTML = `<span class="table-foot-info">Показано ${fmtNumber(from)}–${fmtNumber(to)} из ${fmtNumber(data.total)}</span>${paginationHtml(data.page, data.pages)}`;
      }
      syncUrl();
    } catch (err) {
      if (disposed || seq !== reqSeq) return;
      tbody.innerHTML = `<tr><td colspan="7">${emptyState({
        iconName: 'alert-triangle', title: 'Не удалось загрузить клиентов', text: err.message || 'Попробуйте ещё раз.',
        actionHtml: `<button type="button" class="btn btn--primary" data-retry-clients-list>Повторить</button>`,
      })}</td></tr>`;
      foot.innerHTML = '';
    }
  }

  function resetFilters() {
    filters.q = '';
    filters.manager_id = '';
    filters.price_list_id = '';
    filters.status = 'all';
    filters.page = 1;
    searchInput.value = '';
    if (managerSelect) managerSelect.value = '';
    priceListSelect.value = '';
    statusSelect.value = 'all';
    loadList();
  }

  // ------------------------------------------------------------------
  // Модальное окно клиента
  // ------------------------------------------------------------------
  function fieldInput(label, name, value, opts = {}) {
    const { required = false, placeholder = '', maxlength = 255, type = 'text', hint = '', autocomplete = 'off' } = opts;
    return `<div class="field">
      <label class="field-label" for="cf-${name}">${esc(label)}${required ? ' <span class="req">*</span>' : ''}</label>
      <input class="input" id="cf-${name}" name="${name}" type="${type}" value="${esc(value ?? '')}" placeholder="${esc(placeholder)}" maxlength="${maxlength}" autocomplete="${autocomplete}" ${required ? 'data-required="1"' : ''}>
      ${hint ? `<div class="field-hint">${esc(hint)}</div>` : ''}
    </div>`;
  }

  function usersHtml() {
    const users = client.users || [];
    if (!users.length) return '<div class="manage-note">У компании пока нет пользователей с доступом в портал.</div>';
    return users.map((u) => `
      <div class="cm-user-row">
        <span class="avatar avatar--sm">${esc(initials(u.full_name))}</span>
        <div class="cm-user-info">
          <div class="cm-user-name">${esc(u.full_name)} ${u.is_active ? '' : badge('gray', 'Отключён')}</div>
          <div class="cm-user-meta">${esc(u.email)}${u.phone ? ` · ${esc(u.phone)}` : ''}${u.position ? ` · ${esc(u.position)}` : ''} · вход: ${u.last_login_at ? fmtDateTime(u.last_login_at) : 'ещё не выполнялся'}</div>
        </div>
        <button type="button" class="btn ${u.is_active ? 'btn--secondary' : 'btn--soft'} btn--xs" data-toggle-user="${u.id}" data-user-active="${u.is_active ? '1' : '0'}">${u.is_active ? 'Отключить' : 'Включить'}</button>
      </div>`).join('');
  }

  function previewPlaceholder(text) {
    return `<div class="cm-preview-title"><span>Пример цен для клиента</span></div><div class="muted" style="font-size:12.5px;line-height:1.5">${esc(text)}</div>`;
  }

  function modalBodyHtml() {
    const c = client;
    const isEdit = !!c;
    const selectedPlId = isEdit ? c.price_list.id : ((priceLists.find((p) => p.name === 'Оптовый') || priceLists[0] || {}).id);
    const selectedPl = priceLists.find((p) => p.id === Number(selectedPlId)) || priceLists[0] || {};
    const selectedDiscount = isEdit ? c.discount_percent : (selectedPl.default_discount_percent ?? 0);
    const selectedManagerId = isEdit ? c.manager.id : ((managers[0] || {}).id);
    const managerField = isAdmin
      ? `<div class="field">
          <label class="field-label" for="cf-manager_id">Персональный менеджер <span class="req">*</span></label>
          <select class="input" id="cf-manager_id" name="manager_id">
            ${managers.map((m) => `<option value="${m.id}" ${Number(selectedManagerId) === m.id ? 'selected' : ''}>${esc(m.full_name)}${m.position ? ` — ${esc(m.position)}` : ''}</option>`).join('')}
          </select>
        </div>`
      : `<div class="field">
          <label class="field-label" for="cf-manager-readonly">Персональный менеджер</label>
          <input class="input" id="cf-manager-readonly" type="text" value="${esc(isEdit ? c.manager.full_name : state.user.full_name)}" disabled>
          <div class="field-hint">${isEdit ? 'Сменить менеджера может только администратор.' : 'Новый клиент будет закреплён за вами.'}</div>
        </div>`;

    const summaryHtml = isEdit ? `
      <div class="cm-summary">
        <div class="cm-summary-item"><div class="cm-summary-k">Заказов всего</div><div class="cm-summary-v">${fmtNumber(c.stats.orders_count)}</div></div>
        <div class="cm-summary-item"><div class="cm-summary-k">В работе</div><div class="cm-summary-v">${fmtNumber(c.stats.active_orders)}</div></div>
        <div class="cm-summary-item"><div class="cm-summary-k">Выручка</div><div class="cm-summary-v">${fmtMoney(c.stats.revenue)}</div></div>
        <div class="cm-summary-item"><div class="cm-summary-k">Средний заказ</div><div class="cm-summary-v">${fmtMoney(c.stats.avg_order)}</div></div>
        <div class="cm-summary-item"><div class="cm-summary-k">Последний заказ</div><div class="cm-summary-v">${c.stats.last_order_at ? fmtDateLong(c.stats.last_order_at) : '—'}</div></div>
        <div class="cm-summary-item" style="margin-left:auto">${c.is_active ? badge('green', 'Доступ активен') : badge('gray', 'Доступ отключён')}</div>
      </div>` : '';

    return `
      <div class="cm-form-error" id="cm-form-error"></div>
      ${summaryHtml}
      <form id="client-form" novalidate autocomplete="off">
        <div class="cm-section">
          <div class="cm-section-head">
            <div class="cm-section-title">${icon('building', 18)} Реквизиты и контакты</div>
            <div class="cm-section-sub">Данные используются в счетах и документах</div>
          </div>
          <div class="form-grid">
            <div class="field field--full">
              <label class="field-label" for="cf-name">Название компании <span class="req">*</span></label>
              <input class="input" id="cf-name" name="name" type="text" value="${esc(c?.name || '')}" placeholder="ООО «Название компании»" maxlength="200" data-autofocus>
            </div>
            ${fieldInput('ИНН', 'inn', c?.inn || '', { required: true, placeholder: '10 или 12 цифр', maxlength: 12 })}
            ${fieldInput('КПП', 'kpp', c?.kpp || '', { placeholder: '9 цифр', maxlength: 9 })}
            ${fieldInput('ОГРН', 'ogrn', c?.ogrn || '', { placeholder: '13 или 15 цифр', maxlength: 15 })}
            ${fieldInput('Контактное лицо', 'contact_person', c?.contact_person || '', { placeholder: 'Фамилия и имя', maxlength: 120 })}
            <div class="field field--full">
              <label class="field-label" for="cf-legal_address">Юридический адрес</label>
              <input class="input" id="cf-legal_address" name="legal_address" type="text" value="${esc(c?.legal_address || '')}" placeholder="Индекс, город, улица, дом, офис" maxlength="300">
            </div>
            <div class="field field--full">
              <label class="field-label" for="cf-delivery_address">Адрес доставки по умолчанию</label>
              <input class="input" id="cf-delivery_address" name="delivery_address" type="text" value="${esc(c?.delivery_address || '')}" placeholder="Склад или офис получателя" maxlength="300">
            </div>
            ${fieldInput('Телефон компании', 'phone', c?.phone || '', { placeholder: '+7 (___) ___-__-__', maxlength: 30, type: 'tel' })}
            ${fieldInput('Email компании', 'email', c?.email || '', { placeholder: 'info@company.ru', maxlength: 120, type: 'email' })}
          </div>
        </div>

        <div class="cm-section">
          <div class="cm-section-head">
            <div class="cm-section-title">${icon('percent', 18)} Цены и условия</div>
            <div class="cm-section-sub">Прайс-лист и индивидуальная скидка</div>
          </div>
          <div class="cm-pricing-grid">
            <div class="cm-pricing-fields">
              ${managerField}
              <div class="field">
                <label class="field-label" for="cf-price_list_id">Прайс-лист <span class="req">*</span></label>
                <select class="input" id="cf-price_list_id" name="price_list_id">
                  ${priceLists.map((pl) => `<option value="${pl.id}" ${Number(selectedPlId) === pl.id ? 'selected' : ''}>${esc(pl.name)} — коэффициент ${String(pl.price_multiplier).replace('.', ',')}</option>`).join('')}
                </select>
                <div class="field-hint" id="cf-pl-hint">${esc(selectedPl.description || '')}</div>
              </div>
              <div class="field">
                <label class="field-label" for="cf-discount_percent">Индивидуальная скидка, % <span class="req">*</span></label>
                <input class="input" id="cf-discount_percent" name="discount_percent" type="number" min="0" max="50" step="0.5" value="${esc(String(selectedDiscount))}" placeholder="0–50">
                <div class="field-hint">Итоговая цена = цена прайс-листа × (1 − скидка). Допустимо от 0 до 50%.</div>
              </div>
            </div>
            <div class="cm-preview" id="pricing-preview">${previewPlaceholder('Считаем пример цен…')}</div>
          </div>
        </div>

        ${isEdit ? `
        <div class="cm-section">
          <div class="cm-section-head">
            <div class="cm-section-title">${icon('users', 18)} Пользователи с доступом</div>
            <div class="cm-section-sub">${(c.users || []).length} ${plural((c.users || []).length, ['учётная запись', 'учётные записи', 'учётных записей'])}</div>
          </div>
          <div class="cm-users" id="client-users">${usersHtml()}</div>
          <div class="cm-add-user" id="add-user-form">
            <div class="cm-add-user-title">Добавить пользователя</div>
            <div id="add-user-error"></div>
            <div class="cm-add-user-grid">
              <div class="field"><label class="field-label" for="au-full_name">Имя и фамилия <span class="req">*</span></label><input class="input" id="au-full_name" name="au_full_name" type="text" placeholder="Иван Петров" maxlength="120"></div>
              <div class="field"><label class="field-label" for="au-email">Email для входа <span class="req">*</span></label><input class="input" id="au-email" name="au_email" type="email" placeholder="user@company.ru" maxlength="120"></div>
              <div class="field"><label class="field-label" for="au-phone">Телефон</label><input class="input" id="au-phone" name="au_phone" type="tel" placeholder="+7 (___) ___-__-__" maxlength="30"></div>
              <div class="field"><label class="field-label" for="au-password">Пароль <span class="req">*</span></label><input class="input" id="au-password" name="au_password" type="text" placeholder="Минимум 8 символов" maxlength="128" autocomplete="new-password"></div>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:10px;flex-wrap:wrap">
              <span class="field-hint">Передайте сотруднику клиента email и пароль для входа в портал.</span>
              <button type="button" class="btn btn--primary btn--sm" id="add-user-submit">${icon('plus', 15)} Добавить пользователя</button>
            </div>
          </div>
        </div>` : `
        <div class="cm-section">
          <div class="cm-section-head">
            <div class="cm-section-title">${icon('lock', 18)} Доступ в портал</div>
            <div class="cm-section-sub">Первый пользователь компании</div>
          </div>
          <div class="form-grid">
            ${fieldInput('Имя и фамилия пользователя', 'user_full_name', '', { required: true, placeholder: 'Иван Петров', maxlength: 120 })}
            ${fieldInput('Email для входа', 'user_email', '', { required: true, placeholder: 'user@company.ru', maxlength: 120, type: 'email' })}
            ${fieldInput('Телефон пользователя', 'user_phone', '', { placeholder: '+7 (___) ___-__-__', maxlength: 30, type: 'tel' })}
            ${fieldInput('Пароль', 'user_password', '', { required: true, placeholder: 'Минимум 8 символов', maxlength: 128, hint: 'Передайте клиенту email и пароль для первого входа.' })}
          </div>
        </div>`}

        ${isEdit && isAdmin ? `
        <div class="cm-section">
          <div class="cm-section-head"><div class="cm-section-title">${icon('shield', 18)} Доступ компании</div></div>
          <div class="cm-access-row">
            <div>
              <div class="cm-access-title">Компания активна</div>
              <div class="cm-access-text">Если отключить доступ, все пользователи компании не смогут войти в портал и увидеть каталог. История заказов и данные сохранятся.</div>
            </div>
            <label class="switch" aria-label="Доступ компании активен">
              <input type="checkbox" name="is_active" ${c.is_active ? 'checked' : ''}>
              <span class="switch-slider"></span>
            </label>
          </div>
        </div>` : ''}
      </form>`;
  }

  function modalFooterHtml() {
    return `<span class="foot-note">${client ? `Клиент с ${fmtDateLong(client.created_at)}` : 'После создания клиент сможет войти в портал с указанным email и паролем.'}</span>
      <button type="button" class="btn btn--ghost" data-modal-cancel>Отмена</button>
      <button type="submit" form="client-form" class="btn btn--primary" data-client-save>${client ? 'Сохранить изменения' : 'Создать клиента'}</button>`;
  }

  async function openClientModal(clientId) {
    if (activeModal) return;
    if (!lookupsLoaded) {
      if (!priceLists.length || !managers.length) await loadLookups();
      if (!priceLists.length || !managers.length) {
        toast('Справочники не загружены — обновите страницу и попробуйте снова', 'error');
        return;
      }
    }
    const isEdit = clientId != null;
    let clientData = null;
    const modal = openModal({
      title: isEdit ? 'Загрузка клиента…' : 'Новый клиент',
      subtitle: isEdit ? '' : 'Заполните реквизиты, условия цен и доступ в портал',
      size: 'xl', className: 'client-modal', dismissible: true,
      content: isEdit ? `<div style="display:flex;align-items:center;justify-content:center;gap:12px;padding:44px 10px;color:var(--muted)"><span class="spinner spinner--lg"></span><span>Загружаем карточку клиента…</span></div>` : '',
      footer: '<span></span>',
      onClose: () => { activeModal = null; },
    });
    activeModal = modal;

    if (isEdit) {
      try {
        const data = await api(`/api/admin/clients/${clientId}`);
        clientData = data.client;
      } catch (err) {
        modal.close();
        toast(err.message || 'Не удалось открыть карточку клиента', 'error');
        return;
      }
    }
    client = clientData;
    const heading = modal.el.querySelector('.modal-heading');
    if (heading) {
      heading.innerHTML = `<h2 class="modal-title">${esc(isEdit ? client.name : 'Новый клиент')}</h2>
        <p class="modal-subtitle">${isEdit ? `ИНН ${esc(client.inn)}${client.kpp ? ` · КПП ${esc(client.kpp)}` : ''} · клиент с ${fmtDateLong(client.created_at)}` : 'Заполните реквизиты, условия цен и доступ в портал'}</p>`;
    }
    modal.body.innerHTML = modalBodyHtml();
    modal.foot.innerHTML = modalFooterHtml();
    bindModalHandlers(modal, isEdit);
    modal.body.scrollTop = 0;
    loadPreview();
  }

  let client = null;
  let previewSeq = 0;

  function currentPreviewInput() {
    const plSelect = activeModal?.el.querySelector('#cf-price_list_id');
    const discInput = activeModal?.el.querySelector('#cf-discount_percent');
    if (!plSelect || !discInput) return null;
    return { priceListId: Number(plSelect.value), discountRaw: discInput.value.trim(), plId: plSelect.value };
  }

  function renderPreview(data) {
    const box = activeModal?.el.querySelector('#pricing-preview');
    if (!box) return;
    const rows = (data.items || []).map((it) => `
      <div class="cm-preview-row">
        <div class="cm-preview-name" title="${esc(it.name)}">${esc(it.name)}</div>
        <div class="cm-preview-list">Прайс: <s>${fmtMoney(it.list_price)}</s></div>
        <div class="cm-preview-final">${fmtMoney(it.price)}</div>
      </div>`).join('');
    const hasDiscount = data.discount_percent > 0;
    box.innerHTML = `<div class="cm-preview-title"><span>Пример цен для клиента</span><span class="tag-soft ${hasDiscount ? 'tag-soft--blue' : 'tag-soft--gray'}">${hasDiscount ? `−${discountLabel(data.discount_percent)}` : '0%'}</span></div>
      ${rows || '<div class="muted" style="font-size:12.5px">Нет данных для примера</div>'}
      <div class="field-hint" style="margin-top:9px">Прайс-лист «${esc(data.price_list_name)}», ${hasDiscount ? `скидка ${discountLabel(data.discount_percent)}` : 'без дополнительной скидки'}. Так цены увидят клиенты в каталоге.</div>`;
  }

  async function loadPreview() {
    if (!activeModal) return;
    const input = currentPreviewInput();
    const box = activeModal.el.querySelector('#pricing-preview');
    if (!input || !box) return;
    const discount = Number(input.discountRaw.replace(',', '.'));
    if (input.discountRaw === '' || !Number.isFinite(discount) || discount < 0 || discount > 50) {
      previewSeq += 1;
      box.innerHTML = previewPlaceholder('Укажите скидку от 0 до 50%, чтобы увидеть пример цен для клиента.');
      return;
    }
    const seq = ++previewSeq;
    box.innerHTML = previewPlaceholder('Считаем пример цен…');
    try {
      const data = await api(`/api/admin/pricing-preview?price_list_id=${encodeURIComponent(input.plId)}&discount=${encodeURIComponent(discount)}&limit=3`);
      if (seq !== previewSeq || !activeModal) return;
      renderPreview(data);
    } catch (err) {
      if (seq !== previewSeq || !activeModal) return;
      box.innerHTML = previewPlaceholder(err.message || 'Не удалось рассчитать пример цен');
    }
  }

  const previewDebounced = debounce(loadPreview, 320);

  function bindModalHandlers(modal, isEdit) {
    const el = modal.el;
    const discountInput = el.querySelector('#cf-discount_percent');
    if (discountInput) {
      discountInput.addEventListener('input', () => {
        discountInput.dataset.touched = '1';
        previewDebounced();
      });
    }
    const plSelect = el.querySelector('#cf-price_list_id');
    if (plSelect) {
      plSelect.addEventListener('change', () => {
        const selected = priceLists.find((p) => p.id === Number(plSelect.value));
        const hint = el.querySelector('#cf-pl-hint');
        if (hint && selected) hint.textContent = selected.description || '';
        if (!isEdit && discountInput && !discountInput.dataset.touched && selected) {
          discountInput.value = String(selected.default_discount_percent ?? 0);
        }
        loadPreview();
      });
    }

    const addUserBlock = el.querySelector('#add-user-form');
    if (addUserBlock) {
      addUserBlock.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          el.querySelector('#add-user-submit')?.click();
        }
      });
    }

    el.addEventListener('click', async (event) => {
      if (event.target.closest('[data-modal-cancel]')) { modal.close(); return; }
      if (event.target.closest('#add-user-submit')) {
        const addBlock = el.querySelector('#add-user-form');
        if (addBlock) await addUser(modal, addBlock);
        return;
      }
      const toggleBtn = event.target.closest('[data-toggle-user]');
      if (toggleBtn) {
        const userId = Number(toggleBtn.dataset.toggleUser);
        const user = (client?.users || []).find((u) => u.id === userId);
        if (!user) return;
        const next = user.is_active !== true && toggleBtn.dataset.userActive !== '1';
        toggleBtn.disabled = true;
        try {
          const data = await api(`/api/admin/users/${userId}`, { method: 'PATCH', body: { is_active: next } });
          user.is_active = data.user.is_active;
          const box = el.querySelector('#client-users');
          if (box) box.innerHTML = usersHtml();
          toast(`${user.full_name}: доступ ${user.is_active ? 'включён' : 'отключён'}`, 'success');
        } catch (err) {
          toggleBtn.disabled = false;
          toast(err.message || 'Не удалось изменить доступ пользователя', 'error');
        }
      }
    });

    el.addEventListener('submit', async (event) => {
      if (event.target.id === 'client-form') {
        event.preventDefault();
        await saveClient(modal, isEdit, event.target);
      }
    });
  }

  async function saveClient(modal, isEdit, form) {
    clearFieldErrors(form);
    const errorBox = modal.el.querySelector('#cm-form-error');
    if (errorBox) errorBox.innerHTML = '';
    const fd = new FormData(form);
    const val = (name) => String(fd.get(name) ?? '').trim();
    const payload = {
      name: val('name'), inn: val('inn'), kpp: val('kpp'), ogrn: val('ogrn'),
      legal_address: val('legal_address'), delivery_address: val('delivery_address'),
      phone: val('phone'), email: val('email'), contact_person: val('contact_person'),
      price_list_id: Number(val('price_list_id')), discount_percent: val('discount_percent'),
    };
    if (isAdmin && val('manager_id')) payload.manager_id = Number(val('manager_id'));
    if (isEdit) {
      if (isAdmin) payload.is_active = !!form.elements.is_active?.checked;
    } else {
      payload.user_full_name = val('user_full_name');
      payload.user_email = val('user_email');
      payload.user_phone = val('user_phone');
      payload.user_password = val('user_password');
    }

    const saveBtn = modal.el.querySelector('[data-client-save]');
    setBusy(saveBtn, true, isEdit ? 'Сохраняем…' : 'Создаём…');
    try {
      const data = await api(isEdit ? `/api/admin/clients/${client.id}` : '/api/admin/clients', {
        method: isEdit ? 'PATCH' : 'POST', body: payload,
      });
      modal.close();
      toast(isEdit ? `Данные клиента «${data.client.name}» сохранены` : `Клиент «${data.client.name}» создан. Пользователь может войти в портал.`, 'success');
      loadList();
    } catch (err) {
      setBusy(saveBtn, false);
      if (errorBox) errorBox.innerHTML = errorAlert(err.message || 'Не удалось сохранить клиента');
      if (err.fields && Object.keys(err.fields).length) applyFieldErrors(form, err.fields);
      const top = errorBox ? errorBox.getBoundingClientRect().top + modal.body.scrollTop - 12 : 0;
      if (errorBox) modal.body.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    }
  }

  async function addUser(modal, block) {
    clearFieldErrors(block);
    const errorBox = block.querySelector('#add-user-error');
    if (errorBox) errorBox.innerHTML = '';
    const getVal = (name) => String(block.querySelector(`[name="${name}"]`)?.value ?? '').trim();
    const payload = {
      full_name: getVal('au_full_name'),
      email: getVal('au_email'),
      phone: getVal('au_phone'),
      password: String(block.querySelector('[name="au_password"]')?.value ?? ''),
    };
    const btn = block.querySelector('#add-user-submit');
    if (btn?.disabled) return;
    setBusy(btn, true, 'Добавляем…');
    try {
      const data = await api(`/api/admin/clients/${client.id}/users`, { method: 'POST', body: payload });
      client.users = client.users || [];
      client.users.push(data.user);
      block.querySelectorAll('input').forEach((input) => { input.value = ''; });
      clearFieldErrors(block);
      const box = modal.el.querySelector('#client-users');
      if (box) box.innerHTML = usersHtml();
      // Обновляем счётчик пользователей в заголовке секции
      modal.el.querySelectorAll('.cm-section').forEach((section) => {
        const subEl = section.querySelector('.cm-section-sub');
        if (subEl && /учётн/.test(subEl.textContent)) {
          const n = client.users.length;
          subEl.textContent = `${n} ${plural(n, ['учётная запись', 'учётные записи', 'учётных записей'])}`;
        }
      });
      toast(`Пользователь ${data.user.full_name} добавлен`, 'success');
    } catch (err) {
      if (errorBox) errorBox.innerHTML = errorAlert(err.message || 'Не удалось добавить пользователя');
      if (err.fields && Object.keys(err.fields).length) applyFieldErrors(block, err.fields);
    } finally {
      if (btn && btn.isConnected) setBusy(btn, false);
    }
  }

  // ------------------------------------------------------------------
  // События страницы
  // ------------------------------------------------------------------
  const debouncedSearch = debounce(() => {
    const value = searchInput.value.trim().slice(0, 120);
    if (value === filters.q) return;
    filters.q = value;
    filters.page = 1;
    loadList();
  }, 380);

  root.addEventListener('input', (event) => {
    if (event.target.id === 'clients-search') debouncedSearch();
  });

  root.addEventListener('change', (event) => {
    if (event.target.id === 'clients-manager') {
      filters.manager_id = event.target.value;
      filters.page = 1;
      loadList();
    } else if (event.target.id === 'clients-pricelist') {
      filters.price_list_id = event.target.value;
      filters.page = 1;
      loadList();
    } else if (event.target.id === 'clients-status') {
      filters.status = STATUS_VALUES.includes(event.target.value) ? event.target.value : 'all';
      filters.page = 1;
      loadList();
    }
  });

  root.addEventListener('click', (event) => {
    if (event.target.closest('[data-add-client]')) { openClientModal(null); return; }
    if (event.target.closest('[data-reset-client-filters]')) { resetFilters(); return; }
    if (event.target.closest('[data-retry-clients-list]')) { loadList(); return; }
    const pageBtn = event.target.closest('[data-page]');
    if (pageBtn && !pageBtn.disabled) {
      const page = Number(pageBtn.dataset.page);
      if (Number.isFinite(page) && page >= 1 && page !== filters.page) {
        filters.page = page;
        loadList();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
      return;
    }
    const row = event.target.closest('[data-client-open]');
    if (row) openClientModal(Number(row.dataset.clientOpen));
  });

  root.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.matches && event.target.matches('[data-client-open]')) {
      openClientModal(Number(event.target.dataset.clientOpen));
    }
  });

  (async () => {
    await loadLookups();
    await loadList();
    if (Number.isFinite(openParam) && openParam > 0) {
      syncUrl();
      openClientModal(openParam);
    }
  })();

  return () => { disposed = true; if (activeModal) activeModal.close(); };
}
