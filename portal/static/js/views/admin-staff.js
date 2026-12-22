// Сотрудники (только администратор): создание менеджеров и администраторов, доступы, пароли.
import { api } from '../api.js';
import { state } from '../store.js';
import { icon } from '../icons.js';
import {
  esc, fmtNumber, fmtDateTime, initials, badge, emptyState, toast, errorAlert,
  applyFieldErrors, clearFieldErrors, setBusy, openModal,
} from '../ui.js';

const ROLE_LABELS = { manager: 'Менеджер', admin: 'Администратор' };
const ROLE_OPTIONS = [['manager', 'Менеджер'], ['admin', 'Администратор']];
const STATUS_OPTIONS = [['all', 'Все сотрудники'], ['active', 'Активные'], ['inactive', 'Отключённые']];

function norm(value) {
  return String(value || '').toLowerCase().replace(/ё/g, 'е').trim();
}

export function renderAdminStaff(root, ctx) {
  let staff = [];
  let disposed = false;
  let reqSeq = 0;
  let activeModal = null;
  const filters = { q: '', role: 'all', status: 'all' };

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Сотрудники</h1>
        <p class="page-subtitle" id="staff-subtitle">Персональные менеджеры и администраторы портала. Добавлять и редактировать сотрудников может только администратор.</p>
      </div>
      <div class="page-head-actions">
        <button type="button" class="btn btn--secondary" data-refresh-staff>${icon('refresh', 17)} Обновить</button>
        <button type="button" class="btn btn--primary" data-add-staff>${icon('plus', 18)} Добавить сотрудника</button>
      </div>
    </div>

    <div class="staff-guide">
      <span class="staff-guide-icon">${icon('user-check', 23)}</span>
      <div class="staff-guide-body">
        <div class="staff-guide-title">Как добавить нового менеджера</div>
        <ol class="staff-guide-steps">
          <li><strong>Администратор</strong> нажимает «Добавить сотрудника» и создаёт учётную запись с ролью «Менеджер».</li>
          <li>Передаёт сотруднику email и пароль. Менеджер входит в портал и видит только своих клиентов и их заказы.</li>
          <li>В разделе <a class="text-link" href="/admin/clients" data-link>«Клиенты»</a> откройте карточку клиента и выберите нового менеджера в поле «Персональный менеджер».</li>
        </ol>
      </div>
    </div>

    <div class="filter-bar">
      <div class="field field--wide">
        <label class="field-label" for="staff-search">Поиск</label>
        <div class="input-wrap">${icon('search', 17)}<input class="input" id="staff-search" type="search" placeholder="ФИО, email, телефон или должность" autocomplete="off"></div>
      </div>
      <div class="field">
        <label class="field-label" for="staff-role">Роль</label>
        <select class="input" id="staff-role">
          <option value="all">Все роли</option>
          ${ROLE_OPTIONS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label class="field-label" for="staff-status">Статус</label>
        <select class="input" id="staff-status">
          ${STATUS_OPTIONS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}
        </select>
      </div>
      <div class="filter-bar-actions">
        <button type="button" class="btn btn--ghost" data-reset-staff-filters>Сбросить</button>
      </div>
    </div>

    <div class="table-card">
      <div class="table-scroll">
        <table class="data-table staff-table">
          <thead>
            <tr><th>Сотрудник</th><th>Роль</th><th>Контакты</th><th>Клиенты</th><th>Последний вход</th><th>Статус</th><th></th></tr>
          </thead>
          <tbody id="staff-body">
            ${[1, 2, 3].map(() => `<tr class="table-skeleton-row"><td colspan="7"><div class="sk sk-line sk-w90" style="margin:0"></div></td></tr>`).join('')}
          </tbody>
        </table>
      </div>
      <div class="table-foot" id="staff-foot"></div>
    </div>`;

  const tbody = root.querySelector('#staff-body');
  const foot = root.querySelector('#staff-foot');
  const subtitle = root.querySelector('#staff-subtitle');
  const searchInput = root.querySelector('#staff-search');
  const roleSelect = root.querySelector('#staff-role');
  const statusSelect = root.querySelector('#staff-status');

  function skeleton(content = 4) {
    tbody.innerHTML = Array.from({ length: content }, () => `
      <tr class="table-skeleton-row">
        <td><div class="ref-cell"><div class="sk sk-circle" style="width:32px;height:32px"></div><div style="flex:1"><div class="sk sk-line sk-w55" style="margin:0 0 7px"></div><div class="sk sk-line sk-w40" style="margin:0;height:9px"></div></div></div></td>
        <td><div class="sk sk-line sk-w60" style="margin:0;height:24px;border-radius:999px"></div></td>
        <td><div class="sk sk-line sk-w70" style="margin:0 0 7px"></div><div class="sk sk-line sk-w45" style="margin:0;height:9px"></div></td>
        <td><div class="sk sk-line sk-w55" style="margin:0"></div></td>
        <td><div class="sk sk-line sk-w65" style="margin:0"></div></td>
        <td><div class="sk sk-line sk-w65" style="margin:0;height:24px;border-radius:999px"></div></td>
        <td></td>
      </tr>`).join('');
    foot.innerHTML = '';
  }

  function filteredStaff() {
    const tokens = norm(filters.q).split(/\s+/).filter(Boolean);
    return staff.filter((s) => {
      if (filters.role !== 'all' && s.role !== filters.role) return false;
      if (filters.status === 'active' && !s.is_active) return false;
      if (filters.status === 'inactive' && s.is_active) return false;
      if (tokens.length) {
        const haystack = norm(`${s.full_name} ${s.email} ${s.phone || ''} ${s.position || ''}`);
        if (!tokens.every((t) => haystack.includes(t))) return false;
      }
      return true;
    });
  }

  function roleBadge(s) {
    return s.role === 'admin'
      ? `<span class="tag-soft tag-soft--blue">${icon('shield', 13)} Администратор</span>`
      : `<span class="tag-soft tag-soft--violet">${icon('user-check', 13)} Менеджер</span>`;
  }

  function rowHtml(s) {
    const clientsCell = s.role === 'manager'
      ? (s.clients_count > 0
          ? `<a class="staff-clients-link" href="/admin/clients?manager_id=${s.id}" data-link title="Открыть клиентов менеджера">${fmtNumber(s.clients_count)} ${s.clients_count === 1 ? 'клиент' : (s.clients_count >= 2 && s.clients_count <= 4 ? 'клиента' : 'клиентов')} ${icon('arrow-right', 14)}</a>`
          : '<span class="cell-sub" style="margin:0">клиентов пока нет</span>')
      : '<span class="cell-sub" style="margin:0">—</span>';
    return `
      <tr class="row-clickable" data-staff-edit="${s.id}" tabindex="0" aria-label="Открыть сотрудника ${esc(s.full_name)}">
        <td>
          <div class="ref-cell">
            <span class="avatar ${s.role === 'admin' ? 'avatar--dark' : 'avatar--amber'} avatar--sm">${esc(initials(s.full_name))}</span>
            <div class="ref-cell-text">
              <div class="cell-main">${esc(s.full_name)} ${s.is_self ? '<span class="tag-soft tag-soft--gray" style="margin-left:4px">это вы</span>' : ''}</div>
              <div class="cell-sub">${esc(s.email)}</div>
            </div>
          </div>
        </td>
        <td>${roleBadge(s)}</td>
        <td>
          <div class="cell-main" style="font-weight:600;font-size:13px">${esc(s.position || '—')}</div>
          <div class="cell-sub">${s.phone ? esc(s.phone) : 'телефон не указан'}</div>
        </td>
        <td>${clientsCell}</td>
        <td><span class="cell-sub" style="margin:0">${s.last_login_at ? fmtDateTime(s.last_login_at) : 'ещё не входил'}</span></td>
        <td>${s.is_active ? badge('green', 'Активен') : badge('gray', 'Отключён')}</td>
        <td class="cell-actions">${icon('chevron-right', 18, 'muted')}</td>
      </tr>`;
  }

  function renderTable() {
    const rows = filteredStaff();
    const managers = staff.filter((s) => s.role === 'manager').length;
    const admins = staff.length - managers;
    subtitle.innerHTML = `Всего сотрудников: <strong>${staff.length}</strong> · менеджеров: <strong>${managers}</strong> · администраторов: <strong>${admins}</strong>. Добавлять и редактировать сотрудников может только администратор.`;
    if (!rows.length) {
      const hasFilters = filters.q || filters.role !== 'all' || filters.status !== 'all';
      tbody.innerHTML = `<tr><td colspan="7">${emptyState({
        iconName: 'user-check', title: hasFilters ? 'Сотрудники не найдены' : 'Сотрудников пока нет',
        text: hasFilters ? 'Попробуйте изменить запрос или сбросить фильтры.' : 'Добавьте первого менеджера, чтобы закреплять за ним клиентов.',
        actionHtml: hasFilters
          ? '<button type="button" class="btn btn--secondary" data-reset-staff-filters>Сбросить фильтры</button>'
          : `<button type="button" class="btn btn--primary" data-add-staff>${icon('plus', 17)} Добавить сотрудника</button>`,
      })}</td></tr>`;
      foot.innerHTML = `<span class="table-foot-info">Показано 0 сотрудников</span>`;
      return;
    }
    tbody.innerHTML = rows.map(rowHtml).join('');
    foot.innerHTML = `<span class="table-foot-info">Показано ${rows.length} из ${staff.length} ${staff.length === 1 ? 'сотрудника' : 'сотрудников'}</span>`;
  }

  async function load({ showSkeleton = true } = {}) {
    const seq = ++reqSeq;
    if (showSkeleton) {
      skeleton();
      foot.innerHTML = '';
    }
    try {
      const data = await api('/api/admin/staff');
      if (disposed || seq !== reqSeq) return;
      staff = data.items || [];
      renderTable();
    } catch (err) {
      if (disposed || seq !== reqSeq) return;
      if (err.status === 403 || err.status === 401) {
        tbody.innerHTML = `<tr><td colspan="7">${emptyState({ iconName: 'lock', title: 'Раздел доступен только администратору', text: 'Обратитесь к администратору портала.' })}</td></tr>`;
        foot.innerHTML = '';
      } else {
        tbody.innerHTML = `<tr><td colspan="7">${emptyState({
          iconName: 'alert-triangle', title: 'Не удалось загрузить сотрудников', text: err.message || 'Попробуйте ещё раз.',
          actionHtml: '<button type="button" class="btn btn--primary" data-retry-staff>Повторить</button>',
        })}</td></tr>`;
        foot.innerHTML = '';
      }
    }
  }

  function applyFiltersFromInputs() {
    filters.q = searchInput.value.trim().slice(0, 120);
    filters.role = roleSelect.value;
    filters.status = statusSelect.value;
    renderTable();
  }

  function resetFilters() {
    filters.q = '';
    filters.role = 'all';
    filters.status = 'all';
    searchInput.value = '';
    roleSelect.value = 'all';
    statusSelect.value = 'all';
    renderTable();
  }

  // ------------------------------------------------------------------
  // Модальное окно сотрудника
  // ------------------------------------------------------------------
  function fieldHtml({ label, name, value = '', type = 'text', required = false, placeholder = '', maxlength = 120, hint = '', full = false, disabled = false, autocomplete = 'off' }) {
    return `<div class="field ${full ? 'field--full' : ''}">
      <label class="field-label" for="sf-${name}">${esc(label)}${required ? ' <span class="req">*</span>' : ''}</label>
      <input class="input" id="sf-${name}" name="${name}" type="${type}" value="${esc(value ?? '')}" placeholder="${esc(placeholder)}" maxlength="${maxlength}" autocomplete="${autocomplete}" ${disabled ? 'disabled' : ''}>
      ${hint ? `<div class="field-hint">${esc(hint)}</div>` : ''}
    </div>`;
  }

  function staffModalContent(s) {
    const isEdit = !!s;
    const role = isEdit ? s.role : 'manager';
    const position = isEdit ? (s.position || '') : '';
    const isSelf = isEdit && s.id === state.user.id;
    const lockedByClients = isEdit && s.role === 'manager' && s.clients_count > 0;
    const canToggle = isEdit && !isSelf && !lockedByClients;
    const switchChecked = isEdit ? s.is_active : true;
    let switchHint = '';
    if (isSelf) switchHint = 'Это ваша учётная запись — отключить её нельзя.';
    else if (lockedByClients) switchHint = `За сотрудником закреплено клиентов: ${s.clients_count}. Чтобы отключить доступ, сначала передайте клиентов другому менеджеру в разделе «Клиенты».`;

    const roleField = isEdit
      ? `<div class="field">
          <label class="field-label" for="sf-role">Роль</label>
          <input class="input" id="sf-role" type="text" value="${ROLE_LABELS[s.role] || s.role}" disabled>
          <div class="field-hint">Роль нельзя изменить после создания.</div>
        </div>`
      : `<div class="field">
          <label class="field-label" for="sf-role">Роль <span class="req">*</span></label>
          <select class="input" id="sf-role" name="role">
            <option value="manager" selected>Менеджер</option>
            <option value="admin">Администратор</option>
          </select>
          <div class="field-hint">Менеджер работает только со своими клиентами; администратор видит все разделы, включая сотрудников и 1С.</div>
        </div>`;

    return `
      <div class="staff-modal-error" id="staff-modal-error"></div>
      ${lockedByClients ? `<div class="alert alert--info" style="margin-bottom:16px">${icon('info', 18)}<span>За сотрудником закреплено клиентов: <strong>${s.clients_count}</strong>. Пока они не переданы другому менеджеру, отключить доступ нельзя.</span></div>` : ''}
      <form id="staff-form" novalidate autocomplete="off">
        <div class="form-grid">
          ${fieldHtml({ label: 'ФИО сотрудника', name: 'full_name', value: isEdit ? s.full_name : '', required: true, placeholder: 'Анна Смирнова', full: true, maxlength: 120 })}
          ${fieldHtml({ label: 'Email для входа', name: 'email', value: isEdit ? s.email : '', type: 'email', required: true, placeholder: 'manager@promkomplekt.ru', maxlength: 120 })}
          ${fieldHtml({ label: 'Телефон', name: 'phone', value: isEdit ? s.phone || '' : '', type: 'tel', placeholder: '+7 (495) 120-45-11', maxlength: 30 })}
          ${fieldHtml({ label: 'Должность', name: 'position', value: position, placeholder: role === 'admin' ? 'Администратор' : 'Персональный менеджер', maxlength: 100, hint: isEdit ? '' : 'Если оставить пустым, подставится по роли.' })}
          ${roleField}
          <div class="field field--full">
            <label class="field-label" for="sf-password">${isEdit ? 'Новый пароль' : 'Пароль'}${isEdit ? '' : ' <span class="req">*</span>'}</label>
            <input class="input" id="sf-password" name="password" type="text" value="" placeholder="${isEdit ? 'Оставьте пустым, чтобы не менять' : 'Минимум 8 символов'}" maxlength="128" autocomplete="new-password">
            <div class="field-hint">${isEdit ? 'Заполните, только если сотрудник забыл пароль. Новый пароль сразу заменит старый.' : 'Минимум 8 символов. Передайте email и пароль сотруднику лично или по защищённому каналу.'}</div>
          </div>
          ${isEdit ? `
          <div class="field field--full">
            <div class="cm-access-row">
              <div>
                <div class="cm-access-title">Доступ к порталу активен</div>
                <div class="cm-access-text">${esc(switchHint || 'Отключённый сотрудник не сможет войти в портал. Назначенные клиенты и история сохранятся.')}</div>
              </div>
              <label class="switch" aria-label="Доступ сотрудника активен">
                <input type="checkbox" name="is_active" ${switchChecked ? 'checked' : ''} ${canToggle ? '' : 'disabled'}>
                <span class="switch-slider"></span>
              </label>
            </div>
          </div>` : ''}
        </div>
      </form>`;
  }

  function openStaffModal(staffId) {
    if (activeModal) return;
    const s = staffId == null ? null : staff.find((x) => x.id === staffId);
    if (staffId != null && !s) { toast('Сотрудник не найден в списке — обновите страницу', 'warning'); return; }
    const isEdit = !!s;
    const modal = openModal({
      title: isEdit ? 'Редактировать сотрудника' : 'Новый сотрудник',
      subtitle: isEdit ? `${ROLE_LABELS[s.role]} · ${s.email}` : 'Учётная запись для входа в кабинет сотрудника',
      size: 'md', className: 'staff-modal',
      content: staffModalContent(s),
      footer: `<span class="foot-note">${isEdit ? 'Изменения вступают в силу сразу' : 'Сотрудник сможет войти сразу'}</span>
        <button type="button" class="btn btn--ghost" data-staff-cancel>Отмена</button>
        <button type="submit" form="staff-form" class="btn btn--primary" data-staff-save>${isEdit ? 'Сохранить изменения' : 'Создать сотрудника'}</button>`,
      onClose: () => { activeModal = null; },
    });
    activeModal = modal;

    modal.el.addEventListener('click', (event) => {
      if (event.target.closest('[data-staff-cancel]')) modal.close();
    });

    modal.el.addEventListener('submit', async (event) => {
      if (event.target.id !== 'staff-form') return;
      event.preventDefault();
      const form = event.target;
      clearFieldErrors(form);
      const errorBox = modal.el.querySelector('#staff-modal-error');
      if (errorBox) errorBox.innerHTML = '';
      const val = (name) => String(form.elements[name]?.value ?? '').trim();
      const payload = {
        full_name: val('full_name'), email: val('email'), phone: val('phone'), position: val('position'),
      };
      if (isEdit) {
        const password = val('password');
        if (password) payload.password = password;
        const activeInput = form.elements.is_active;
        if (activeInput && !activeInput.disabled) payload.is_active = activeInput.checked;
      } else {
        payload.role = val('role') || 'manager';
        payload.password = val('password');
      }
      const saveBtn = modal.el.querySelector('[data-staff-save]');
      setBusy(saveBtn, true, isEdit ? 'Сохраняем…' : 'Создаём…');
      try {
        const data = await api(isEdit ? `/api/admin/staff/${s.id}` : '/api/admin/staff', {
          method: isEdit ? 'PATCH' : 'POST', body: payload,
        });
        const employee = data.employee;
        modal.close();
        toast(
          isEdit
            ? `Данные сотрудника «${employee.full_name}» сохранены`
            : `Сотрудник «${employee.full_name}» добавлен. Теперь его можно выбрать персональным менеджером в карточке клиента.`,
          'success',
        );
        if (employee.id === state.user.id) {
          // Администратор отредактировал себя — обновляем данные в шапке и сайдбаре без перезагрузки.
          state.user.full_name = employee.full_name;
          state.user.email = employee.email;
          state.user.phone = employee.phone;
          state.user.position = employee.position;
          const ini = initials(employee.full_name);
          document.querySelectorAll('.admin-user-name').forEach((el) => { el.textContent = employee.full_name; });
          document.querySelectorAll('.admin-user-role').forEach((el) => { el.textContent = employee.position || ROLE_LABELS[employee.role] || ''; });
          document.querySelectorAll('.admin-user .avatar--sidebar, .admin-topbar-right .avatar').forEach((el) => { el.textContent = ini; });
        }
        if (!disposed) await load({ showSkeleton: false });
      } catch (err) {
        setBusy(saveBtn, false);
        if (errorBox) errorBox.innerHTML = errorAlert(err.message || 'Не удалось сохранить сотрудника');
        if (err.fields && Object.keys(err.fields).length) applyFieldErrors(form, err.fields);
        if (errorBox) {
          const top = errorBox.getBoundingClientRect().top + modal.body.scrollTop - 12;
          modal.body.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
        }
      }
    });
  }

  // ------------------------------------------------------------------
  // События страницы
  // ------------------------------------------------------------------
  root.addEventListener('input', (event) => {
    if (event.target.id === 'staff-search') applyFiltersFromInputs();
  });
  root.addEventListener('change', (event) => {
    if (event.target.id === 'staff-role' || event.target.id === 'staff-status') applyFiltersFromInputs();
  });

  root.addEventListener('click', (event) => {
    if (event.target.closest('a')) return; // ссылки обрабатывает роутер
    if (event.target.closest('[data-add-staff]')) { openStaffModal(null); return; }
    if (event.target.closest('[data-refresh-staff]')) { load(); return; }
    if (event.target.closest('[data-reset-staff-filters]')) { resetFilters(); return; }
    if (event.target.closest('[data-retry-staff]')) { load(); return; }
    const row = event.target.closest('[data-staff-edit]');
    if (row) openStaffModal(Number(row.dataset.staffEdit));
  });

  root.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.matches && event.target.matches('[data-staff-edit]')) {
      openStaffModal(Number(event.target.dataset.staffEdit));
    }
  });

  load();

  return () => {
    disposed = true;
    if (activeModal) activeModal.close();
  };
}
