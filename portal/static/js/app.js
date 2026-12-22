// Точка входа SPA: маршрутизация, оболочки клиента и сотрудника, сессия.
import { api, setCsrfToken, setUnauthorizedHandler, ApiError } from './api.js';
import { state, on, resetSessionState, loadCart, isStaff } from './store.js';
import { icon, logoMark } from './icons.js';
import { toast, esc, initials, confirmDialog } from './ui.js';

import { renderLogin } from './views/login.js';
import { renderCatalog } from './views/catalog.js';
import { renderCart } from './views/cart.js';
import { renderCheckout } from './views/checkout.js';
import { renderClientOrders } from './views/client-orders.js';
import { renderOrderDetail } from './views/order-detail.js';
import { renderProfile } from './views/profile.js';
import { renderAdminOverview } from './views/admin-overview.js';
import { renderAdminOrders } from './views/admin-orders.js';
import { renderAdminOrder } from './views/admin-order.js';
import { renderAdminClients } from './views/admin-clients.js';
import { renderAdminStaff } from './views/admin-staff.js';
import { renderAdminIntegration } from './views/admin-integration.js';

const appEl = document.getElementById('app');

const ROUTES = [
  { path: '/catalog', role: 'client', view: renderCatalog, title: 'Каталог', nav: 'catalog' },
  { path: '/cart', role: 'client', view: renderCart, title: 'Корзина', nav: 'cart' },
  { path: '/checkout', role: 'client', view: renderCheckout, title: 'Оформление заказа', nav: 'cart' },
  { path: '/orders', role: 'client', view: renderClientOrders, title: 'Мои заказы', nav: 'orders' },
  { path: '/profile', role: 'client', view: renderProfile, title: 'Профиль компании', nav: 'profile' },
  { path: '/admin', role: 'staff', view: renderAdminOverview, title: 'Обзор', nav: 'overview', section: 'Обзор' },
  { path: '/admin/orders', role: 'staff', view: renderAdminOrders, title: 'Заказы', nav: 'admin-orders', section: 'Заказы' },
  { path: '/admin/clients', role: 'staff', view: renderAdminClients, title: 'Клиенты', nav: 'admin-clients', section: 'Клиенты' },
  { path: '/admin/staff', role: 'staff', adminOnly: true, view: renderAdminStaff, title: 'Сотрудники', nav: 'staff', section: 'Сотрудники' },
  { path: '/admin/integration', role: 'staff', adminOnly: true, view: renderAdminIntegration, title: 'Интеграция с 1С', nav: 'integration', section: 'Интеграция с 1С' },
];
const DYNAMIC_ROUTES = [
  { regex: /^\/orders\/(\d+)$/, keys: ['id'], role: 'client', view: renderOrderDetail, title: 'Заказ', nav: 'orders' },
  { regex: /^\/admin\/orders\/(\d+)$/, keys: ['id'], role: 'staff', view: renderAdminOrder, title: 'Заказ', nav: 'admin-orders', section: 'Заказы' },
];

let currentShell = null;
let currentCleanup = null;
let routeToken = 0;
let booted = false;
let adminBadges = { orders: 0, integration: 0 };

function roleHome(user = state.user) {
  return isStaff(user) ? '/admin' : '/catalog';
}

function navigate(path, { replace = false } = {}) {
  if (!path) return;
  if (replace) window.history.replaceState({}, '', path);
  else window.history.pushState({}, '', path);
  renderRoute();
}

function matchRoute(pathname) {
  const path = pathname.replace(/\/+$/, '') || '/';
  for (const route of ROUTES) {
    if (route.path === path) return { route, params: {} };
  }
  for (const route of DYNAMIC_ROUTES) {
    const match = path.match(route.regex);
    if (match) {
      const params = {};
      route.keys.forEach((key, i) => { params[key] = match[i + 1]; });
      return { route, params };
    }
  }
  return null;
}

function setTitle(title) {
  document.title = title ? `${title} — ПромКомплект` : 'ПромКомплект — B2B-портал';
}

function closeAdminSidebar() {
  const shell = document.querySelector('.admin-shell');
  if (shell) shell.classList.remove('sidebar-open');
}

function closeUserMenu() {
  const menu = document.getElementById('user-menu');
  if (!menu) return;
  menu.querySelector('.dropdown')?.classList.remove('is-open');
  menu.querySelector('.user-trigger')?.setAttribute('aria-expanded', 'false');
}

// ---------------------------------------------------------------------------
// Оболочка клиента
// ---------------------------------------------------------------------------

function buildClientShell() {
  appEl.innerHTML = `
    <div class="client-shell">
      <header class="topbar">
        <div class="topbar-inner">
          <a class="brand" href="/catalog" data-link aria-label="ПромКомплект — на главную">
            ${logoMark(34)}
            <span class="brand-text"><span class="brand-name">ПромКомплект</span><span class="brand-sub">B2B-портал</span></span>
          </a>
          <nav class="main-nav" aria-label="Основная навигация">
            <a class="nav-link" href="/catalog" data-link data-nav="catalog">${icon('grid', 19)}<span>Каталог</span></a>
            <a class="nav-link" href="/orders" data-link data-nav="orders">${icon('clipboard', 19)}<span>Заказы</span></a>
            <a class="nav-link" href="/profile" data-link data-nav="profile">${icon('user', 19)}<span>Профиль</span></a>
          </nav>
          <div class="topbar-spacer"></div>
          <a class="cart-btn" href="/cart" data-link data-nav="cart" aria-label="Корзина">
            ${icon('cart', 19)}<span class="cart-btn-label">Корзина</span><span class="cart-count" id="cart-count">0</span>
          </a>
          <div class="user-menu" id="user-menu">
            <button type="button" class="user-trigger" aria-haspopup="true" aria-expanded="false" data-action="user-menu">
              <span class="avatar avatar--dark" id="user-avatar">—</span>
              <span class="user-meta">
                <span class="user-name" id="user-name">—</span>
                <span class="user-company" id="user-company">—</span>
              </span>
              ${icon('chevron-down', 16)}
            </button>
            <div class="dropdown" id="user-dropdown">
              <div class="dropdown-head">
                <span class="avatar avatar--dark">${icon('user', 18)}</span>
                <div>
                  <div class="dropdown-head-name" id="dropdown-user-name">—</div>
                  <div class="dropdown-head-sub" id="dropdown-user-sub">—</div>
                </div>
              </div>
              <a class="dropdown-item" href="/profile" data-link>${icon('building', 17)}<span>Профиль компании</span></a>
              <a class="dropdown-item" href="/orders" data-link>${icon('clipboard', 17)}<span>История заказов</span></a>
              <a class="dropdown-item" href="/cart" data-link>${icon('cart', 17)}<span>Корзина</span></a>
              <div class="dropdown-sep"></div>
              <button type="button" class="dropdown-item dropdown-item--danger" data-action="logout">${icon('logout', 17)}<span>Выйти из портала</span></button>
            </div>
          </div>
        </div>
      </header>
      <main class="client-main" id="view"></main>
      <footer class="site-footer">
        <div class="site-footer-inner">
          <span>© 2026 ООО «ПромКомплект» · Оптовые поставки промышленных комплектующих</span>
          <span>Персональные цены, остатки из 1С:УТ и заказы — в одном окне</span>
        </div>
      </footer>
    </div>`;
  currentShell = { role: 'client', view: document.getElementById('view') };
}

function updateClientHeader(activeNav) {
  document.querySelectorAll('.client-shell [data-nav]').forEach((el) => {
    el.classList.toggle('is-active', el.dataset.nav === activeNav);
  });
  document.querySelectorAll('.nav-link').forEach((el) => {
    if (el.dataset.nav === activeNav) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
  updateClientCartBadge();
  const user = state.user;
  if (!user) return;
  const setText = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
  setText('user-name', user.full_name);
  setText('user-company', user.company_name || '');
  setText('user-avatar', initials(user.full_name));
  setText('dropdown-user-name', user.full_name);
  setText('dropdown-user-sub', `${user.company_name || 'Компания'}${user.position ? ' · ' + user.position : ''}`);
}

function updateClientCartBadge() {
  const count = document.getElementById('cart-count');
  if (!count) return;
  const cart = state.cart;
  count.textContent = String(cart ? cart.positions : 0);
  const btn = document.querySelector('.cart-btn');
  if (btn) btn.classList.toggle('is-empty', !cart || !cart.positions);
}

// ---------------------------------------------------------------------------
// Оболочка сотрудника
// ---------------------------------------------------------------------------

function buildAdminShell() {
  const user = state.user;
  const isAdminUser = user.role === 'admin';
  const roleLabel = isAdminUser ? 'Администратор' : 'Менеджер';
  appEl.innerHTML = `
    <div class="admin-shell">
      <aside class="admin-sidebar" aria-label="Навигация панели управления">
        <a class="brand admin-brand" href="/admin" data-link>
          ${logoMark(34)}
          <span class="brand-text"><span class="brand-name">ПромКомплект</span><span class="brand-sub">Кабинет сотрудника</span></span>
        </a>
        <div class="admin-nav-group">
          <div class="admin-nav-label">Рабочее пространство</div>
          <a class="admin-nav-link" href="/admin" data-link data-admin-nav="overview">${icon('grid', 19)}<span>Обзор</span></a>
          <a class="admin-nav-link" href="/admin/orders" data-link data-admin-nav="admin-orders">${icon('clipboard', 19)}<span>Заказы</span><span class="admin-nav-badge" id="badge-orders" hidden>0</span></a>
          <a class="admin-nav-link" href="/admin/clients" data-link data-admin-nav="admin-clients">${icon('users', 19)}<span>Клиенты</span></a>
        </div>
        ${isAdminUser ? `
        <div class="admin-nav-group">
          <div class="admin-nav-label">Система</div>
          <a class="admin-nav-link" href="/admin/staff" data-link data-admin-nav="staff">${icon('user-check', 19)}<span>Сотрудники</span></a>
          <a class="admin-nav-link" href="/admin/integration" data-link data-admin-nav="integration">${icon('database', 19)}<span>Интеграция с 1С</span><span class="admin-nav-badge" id="badge-integration" hidden>0</span></a>
        </div>` : ''}
        <div class="admin-sidebar-foot">
          <div class="admin-user">
            <span class="avatar avatar--sidebar">${esc(initials(user.full_name))}</span>
            <div class="admin-user-info">
              <div class="admin-user-name">${esc(user.full_name)}</div>
              <div class="admin-user-role">${esc(user.position || roleLabel)}</div>
            </div>
            <button type="button" class="icon-btn" data-action="logout" aria-label="Выйти" title="Выйти из портала">${icon('logout', 18)}</button>
          </div>
          <div class="admin-sidebar-note"><strong>B2B-портал «ПромКомплект»</strong>Заказы клиентов автоматически передаются в 1С:УТ, остатки обновляются по расписанию.</div>
        </div>
      </aside>
      <div class="admin-overlay" data-admin-overlay></div>
      <div class="admin-main">
        <header class="admin-topbar">
          <div class="admin-topbar-left">
            <button type="button" class="icon-btn icon-btn--bordered admin-mobile-menu" data-admin-menu aria-label="Открыть меню">${icon('menu', 20)}</button>
            <div class="admin-topbar-title" id="admin-topbar-title">Панель управления</div>
          </div>
          <div class="admin-topbar-right">
            <span class="role-chip">${icon(isAdminUser ? 'shield' : 'users', 15)}${roleLabel}</span>
            <span class="avatar avatar--dark" title="${esc(user.full_name)}">${esc(initials(user.full_name))}</span>
          </div>
        </header>
        <div class="admin-content" id="view"></div>
      </div>
    </div>`;
  currentShell = { role: 'staff', view: document.getElementById('view') };
  applyAdminBadges();
}

function updateAdminShell(route, pathname) {
  document.querySelectorAll('.admin-shell [data-admin-nav]').forEach((el) => {
    el.classList.toggle('is-active', el.dataset.adminNav === route.nav);
  });
  const titleEl = document.getElementById('admin-topbar-title');
  if (titleEl) titleEl.textContent = route.title || 'Панель управления';
  closeAdminSidebar();
}

function applyAdminBadges() {
  const ordersBadge = document.getElementById('badge-orders');
  if (ordersBadge) {
    ordersBadge.hidden = !adminBadges.orders;
    ordersBadge.textContent = String(adminBadges.orders || 0);
    ordersBadge.classList.remove('admin-nav-badge--alert');
  }
  const intBadge = document.getElementById('badge-integration');
  if (intBadge) {
    intBadge.hidden = !adminBadges.integration;
    intBadge.textContent = String(adminBadges.integration || 0);
    intBadge.classList.toggle('admin-nav-badge--alert', adminBadges.integration > 0);
  }
}

on('admin:badges', (payload) => {
  adminBadges = { ...adminBadges, ...payload };
  applyAdminBadges();
});

on('cart:change', () => updateClientCartBadge());

// ---------------------------------------------------------------------------
// Сессия
// ---------------------------------------------------------------------------

async function completeLogin(data) {
  state.user = data.user;
  state.csrf = data.csrf_token;
  setCsrfToken(data.csrf_token);
  if (data.user.role === 'client') {
    try { await loadCart(); } catch (err) { console.warn('cart load failed', err); }
  }
}

function dropSession() {
  state.user = null;
  state.csrf = null;
  setCsrfToken(null);
  resetSessionState();
  adminBadges = { orders: 0, integration: 0 };
  currentShell = null;
  if (currentCleanup) { try { currentCleanup(); } catch { /* noop */ } currentCleanup = null; }
}

function handleUnauthorized() {
  const hadUser = !!state.user;
  dropSession();
  if (hadUser) toast('Сессия истекла. Войдите в портал снова.', 'warning', 'Требуется вход');
  if (booted && window.location.pathname !== '/login') {
    navigate('/login', { replace: true });
  }
}

async function doLogout() {
  const confirmed = await confirmDialog({
    title: 'Выйти из портала?',
    message: 'Для продолжения работы потребуется снова ввести email и пароль.',
    confirmLabel: 'Выйти', cancelLabel: 'Остаться',
  });
  if (!confirmed) return;
  try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* сессия уже могла истечь */ }
  dropSession();
  closeUserMenu();
  navigate('/login', { replace: true });
  toast('Вы вышли из портала', 'info');
}

// ---------------------------------------------------------------------------
// Рендер маршрута
// ---------------------------------------------------------------------------

async function renderRoute() {
  const token = ++routeToken;
  const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
  const search = window.location.search || '';
  closeUserMenu();
  closeAdminSidebar();
  if (currentCleanup) {
    try { currentCleanup(); } catch { /* noop */ }
    currentCleanup = null;
  }

  // Страница входа
  if (pathname === '/login') {
    if (state.user) {
      navigate(roleHome(), { replace: true });
      return;
    }
    if (currentShell) { currentShell = null; }
    appEl.innerHTML = '<div id="login-root"></div>';
    setTitle('Вход в портал');
    try {
      const cleanup = await renderLogin(document.getElementById('login-root'), { navigate, completeLogin });
      if (typeof cleanup === 'function') currentCleanup = cleanup;
    } catch (err) {
      console.error(err);
    }
    return;
  }

  // Не авторизован
  if (!state.user) {
    navigate('/login', { replace: true });
    return;
  }

  if (pathname === '/') {
    navigate(roleHome(), { replace: true });
    return;
  }

  const match = matchRoute(pathname);
  if (!match) {
    navigate(roleHome(), { replace: true });
    return;
  }
  const { route, params } = match;
  const staff = isStaff();

  // Проверка ролей
  if (route.role === 'client' && staff) { navigate('/admin', { replace: true }); return; }
  if (route.role === 'staff' && !staff) { navigate('/catalog', { replace: true }); return; }
  if (route.adminOnly && state.user.role !== 'admin') {
    navigate('/admin', { replace: true });
    toast('Раздел доступен только администратору', 'warning');
    return;
  }

  // Оболочка
  if (route.role === 'client') {
    if (!currentShell || currentShell.role !== 'client') buildClientShell();
    updateClientHeader(route.nav);
  } else {
    if (!currentShell || currentShell.role !== 'staff') buildAdminShell();
    updateAdminShell(route, pathname);
  }

  // Каждый переход получает свежий контейнер без старых обработчиков: это предотвращает
  // накопление слушателей, повторные запросы и дублирование модальных окон при навигации.
  const previousRoot = currentShell.view;
  const viewRoot = previousRoot.cloneNode(false);
  previousRoot.replaceWith(viewRoot);
  currentShell.view = viewRoot;
  viewRoot.innerHTML = '';
  setTitle(route.title);
  window.scrollTo({ top: 0, behavior: 'auto' });

  const ctx = {
    navigate,
    params,
    query: new URLSearchParams(search),
    pathname,
    completeLogin,
  };
  try {
    const cleanup = await route.view(viewRoot, ctx);
    if (token !== routeToken) {
      if (typeof cleanup === 'function') cleanup();
      return;
    }
    if (typeof cleanup === 'function') currentCleanup = cleanup;
  } catch (err) {
    if (token !== routeToken) return;
    console.error(err);
    if (err instanceof ApiError && err.status === 401) return;
    viewRoot.innerHTML = `<div class="page-container"><div class="card"><div class="empty-state">
      <div class="empty-icon">${icon('alert-triangle', 30)}</div>
      <h3 class="empty-title">Не удалось открыть раздел</h3>
      <p class="empty-text">${esc(err.message || 'Произошла ошибка')}</p>
      <div class="empty-action"><button class="btn btn--primary" type="button" data-app-reload>Повторить</button></div>
    </div></div></div>`;
    viewRoot.querySelector('[data-app-reload]')?.addEventListener('click', () => renderRoute());
  }
}

// ---------------------------------------------------------------------------
// Глобальные обработчики
// ---------------------------------------------------------------------------

document.addEventListener('click', (event) => {
  const link = event.target.closest('a[data-link]');
  if (link) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const href = link.getAttribute('href');
    if (!href || href.startsWith('http') || href.startsWith('#')) return;
    event.preventDefault();
    if (href === window.location.pathname + window.location.search) return;
    navigate(href);
    return;
  }

  const actionEl = event.target.closest('[data-action]');
  if (actionEl) {
    const action = actionEl.dataset.action;
    if (action === 'logout') { event.preventDefault(); doLogout(); return; }
    if (action === 'user-menu') {
      event.stopPropagation();
      const dropdown = document.getElementById('user-dropdown');
      const open = !dropdown.classList.contains('is-open');
      dropdown.classList.toggle('is-open', open);
      actionEl.setAttribute('aria-expanded', open ? 'true' : 'false');
      return;
    }
  }

  if (event.target.closest('[data-admin-menu]')) {
    document.querySelector('.admin-shell')?.classList.toggle('sidebar-open');
    return;
  }
  if (event.target.closest('[data-admin-overlay]') || event.target.closest('.admin-sidebar a[data-link]')) {
    closeAdminSidebar();
  }

  if (!event.target.closest('#user-menu')) closeUserMenu();
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    closeUserMenu();
    closeAdminSidebar();
  }
});

window.addEventListener('popstate', () => renderRoute());

// ---------------------------------------------------------------------------
// Старт
// ---------------------------------------------------------------------------

async function boot() {
  setUnauthorizedHandler(handleUnauthorized);
  try {
    const data = await api('/api/auth/me');
    await completeLogin(data);
  } catch (err) {
    if (!(err instanceof ApiError) || err.status !== 401) console.warn('auth check failed', err);
    state.user = null;
    setCsrfToken(null);
  }
  booted = true;
  await renderRoute();
}

boot();
