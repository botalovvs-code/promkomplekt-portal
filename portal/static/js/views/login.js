// Страница входа: форма, демо-доступы (если включены на сервере).
import { api } from '../api.js';
import { state } from '../store.js';
import { icon, logoMark } from '../icons.js';
import { esc, setBusy, toast, errorAlert } from '../ui.js';

export async function renderLogin(root, ctx) {
  root.innerHTML = `
    <div class="login-page">
      <section class="login-visual" aria-label="О портале">
        <a class="login-brand" href="/login" data-link>
          ${logoMark(38)}
          <span class="brand-text">
            <span class="brand-name">ПромКомплект</span>
            <span class="brand-sub">B2B-портал</span>
          </span>
        </a>
        <div class="login-hero">
          <div class="login-eyebrow"><span class="dot"></span>Личный кабинет оптового клиента</div>
          <h1>Закупки комплектующих — <span>без писем и Excel</span></h1>
          <p>Персональные цены, актуальные остатки и заказы, которые сами уходят в 1С:УТ. Всё, что нужно отделу закупок, — в одном окне.</p>
          <div class="login-benefits">
            <div class="login-benefit">
              <span class="login-benefit-icon">${icon('percent', 20)}</span>
              <div>
                <div class="login-benefit-title">Ваш прайс-лист и скидка</div>
                <div class="login-benefit-text">Цены рассчитываются автоматически по закреплённым условиям работы.</div>
              </div>
            </div>
            <div class="login-benefit">
              <span class="login-benefit-icon">${icon('database', 20)}</span>
              <div>
                <div class="login-benefit-title">Остатки из 1С:УТ — каждый час</div>
                <div class="login-benefit-text">Видно, что есть на складе, а что придётся заказывать под поставку.</div>
              </div>
            </div>
            <div class="login-benefit">
              <span class="login-benefit-icon">${icon('file-text', 20)}</span>
              <div>
                <div class="login-benefit-title">Заказ в 1С и счёт в PDF</div>
                <div class="login-benefit-text">Оформляйте заказ в пару кликов и следите за статусами без звонков.</div>
              </div>
            </div>
          </div>
        </div>
        <div class="login-visual-foot">
          <div class="login-stats">
            <div class="login-stat"><strong>2 500</strong><span>позиций в каталоге</span></div>
            <div class="login-stat"><strong>100</strong><span>юрлиц на обслуживании</span></div>
            <div class="login-stat"><strong>24/7</strong><span>приём заказов</span></div>
          </div>
          <span>© 2026 ООО «ПромКомплект»</span>
        </div>
      </section>

      <section class="login-panel">
        <div class="login-card">
          <a class="login-mobile-brand brand" href="/login" data-link>
            ${logoMark(36)}
            <span class="brand-text"><span class="brand-name">ПромКомплект</span><span class="brand-sub">B2B-портал</span></span>
          </a>
          <h2>Вход в личный кабинет</h2>
          <p class="login-lead">Введите рабочий email и пароль, чтобы перейти к каталогу и заказам.</p>

          <form class="login-form" id="login-form" novalidate>
            <div id="login-error" class="login-error"></div>
            <div class="field">
              <label class="field-label" for="login-email">Email</label>
              <input class="input" id="login-email" name="email" type="email" autocomplete="username" placeholder="name@company.ru" required data-autofocus>
            </div>
            <div class="field">
              <label class="field-label" for="login-password">Пароль</label>
              <input class="input" id="login-password" name="password" type="password" autocomplete="current-password" placeholder="Введите пароль" required>
            </div>
            <button class="btn btn--primary btn--lg btn--block login-submit" type="submit" id="login-submit">Войти в портал ${icon('arrow-right', 18)}</button>
          </form>
          <div class="login-hint">${icon('lock', 14)}<span>Доступ выдаёт персональный менеджер. Не получается войти? Напишите ему.</span></div>

          <div class="demo-block" id="demo-block" hidden>
            <div class="demo-head">
              <div class="demo-title">Демо-доступ</div>
              <div class="demo-hint">Нажмите на роль, чтобы войти</div>
            </div>
            <div class="demo-list" id="demo-list"></div>
          </div>
          <p class="login-legal">Продолжая работу, вы соглашаетесь с правилами обработки данных B2B-портала. Данные защищены и доступны только вашей компании и персональному менеджеру.</p>
        </div>
      </section>
    </div>`;

  const form = root.querySelector('#login-form');
  const emailInput = form.querySelector('#login-email');
  const passwordInput = form.querySelector('#login-password');
  const submitBtn = form.querySelector('#login-submit');
  const errorBox = form.querySelector('#login-error');
  const demoBlock = root.querySelector('#demo-block');
  const demoList = root.querySelector('#demo-list');

  function showError(message) {
    errorBox.innerHTML = message ? errorAlert(message) : '';
  }

  async function doLogin(email, password, btn = submitBtn) {
    showError('');
    if (!email || !password) {
      showError('Введите email и пароль');
      return;
    }
    setBusy(btn, true, 'Входим…');
    if (btn !== submitBtn) setBusy(submitBtn, true, 'Входим…');
    try {
      const data = await api('/api/auth/login', { method: 'POST', body: { email, password } });
      await ctx.completeLogin(data);
      const target = ['manager', 'admin'].includes(data.user.role) ? '/admin' : '/catalog';
      toast(`Добро пожаловать, ${data.user.full_name.split(' ')[0]}!`, 'success', 'Вход выполнен');
      ctx.navigate(target, { replace: true });
    } catch (err) {
      showError(err.message || 'Не удалось войти');
      if (btn !== submitBtn) setBusy(btn, false);
      setBusy(submitBtn, false);
      passwordInput.focus();
      passwordInput.select();
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    doLogin(emailInput.value.trim(), passwordInput.value);
  });

  // Демо-аккаунты
  try {
    const data = await api('/api/auth/demo-accounts');
    const items = data.items || [];
    state.demo = items.length > 0;
    if (items.length) {
      const roleIcons = { client: 'building', manager: 'users', admin: 'shield' };
      const roleLabels = { client: 'Клиент', manager: 'Менеджер', admin: 'Администратор' };
      demoList.innerHTML = items.map((acc, idx) => `
        <button type="button" class="demo-account" data-demo-idx="${idx}">
          <span class="demo-avatar">${icon(roleIcons[acc.role] || 'user', 18)}</span>
          <span class="demo-info">
            <span class="demo-role">${esc(roleLabels[acc.role] || acc.title)} <span class="company">· ${esc(acc.company)}</span></span>
            <span class="demo-creds">${esc(acc.email)} · ${esc(acc.password)}</span>
          </span>
          <span class="demo-arrow">${icon('arrow-right', 17)}</span>
        </button>`).join('');
      demoBlock.hidden = false;
      demoList.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-demo-idx]');
        if (!btn || btn.disabled) return;
        const acc = items[Number(btn.dataset.demoIdx)];
        if (!acc) return;
        emailInput.value = acc.email;
        passwordInput.value = acc.password;
        demoList.querySelectorAll('.demo-account').forEach((b) => { b.disabled = true; });
        doLogin(acc.email, acc.password, btn).finally(() => {
          demoList.querySelectorAll('.demo-account').forEach((b) => { b.disabled = false; });
        });
      });
    }
  } catch {
    demoBlock.hidden = true;
  }

  return () => { /* слушатели удаляются вместе с DOM */ };
}
