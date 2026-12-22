// Каталог: поиск, фильтры, персональные цены, остатки, корзина.
import { api } from '../api.js';
import { state, setCart } from '../store.js';
import { icon } from '../icons.js';
import {
  esc, fmtMoney, fmtNumber, fmtDateTime, plural, toast,
  stockBadge, discountLabel, skeletonProductCards, emptyState, openModal,
} from '../ui.js';

const SORT_OPTIONS = [
  ['popular', 'По популярности'],
  ['name', 'По названию (А–Я)'],
  ['price_asc', 'Сначала дешевле'],
  ['price_desc', 'Сначала дороже'],
  ['stock_desc', 'Больше остаток'],
];
const SORTS = SORT_OPTIONS.map(([v]) => v);

function normNum(value) {
  return String(value ?? '').replace(',', '.').replace(/\s+/g, '').trim();
}

function syncTimeLabel(isoValue) {
  if (!isoValue) return 'ожидают первой синхронизации';
  const d = new Date(isoValue);
  if (Number.isNaN(d.getTime())) return 'ожидают синхронизации';
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const text = sameDay ? `обновлены сегодня в ${time}` : `обновлены ${d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })} в ${time}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function intervalLabel(minutes) {
  const m = Number(minutes || 60);
  if (m === 60) return 'обновление каждый час';
  if (m > 60 && m % 60 === 0) return `обновление каждые ${m / 60} ч`;
  return `обновление каждые ${m} мин`;
}

function stockSyncAgo(isoValue) {
  if (!isoValue) return '';
  const d = new Date(isoValue);
  if (Number.isNaN(d.getTime())) return '';
  return fmtDateTime(isoValue);
}

function sortOptionsHtml(current) {
  return SORT_OPTIONS.map(([value, label]) =>
    `<option value="${value}" ${value === current ? 'selected' : ''}>${esc(label)}</option>`).join('');
}

export function renderCatalog(root, ctx) {
  const qs = ctx.query;
  let f = {
    q: (qs.get('q') || '').trim().slice(0, 120),
    category: qs.get('category') || '',
    brands: (qs.get('brands') || '').split(',').map((s) => s.trim()).filter(Boolean),
    availability: ['in_stock', 'out_of_stock'].includes(qs.get('availability')) ? qs.get('availability') : '',
    min_price: qs.get('min_price') || '',
    max_price: qs.get('max_price') || '',
    sort: SORTS.includes(qs.get('sort')) ? qs.get('sort') : 'popular',
    page: Math.max(1, parseInt(qs.get('page') || '1', 10) || 1),
  };

  let filterData = null;
  let products = [];
  let meta = null;
  let reqSeq = 0;
  let searchTimer = null;
  let cartBusy = false;
  let currentModal = null;
  let currentModalProduct = null;
  let disposed = false;

  root.innerHTML = `
    <div class="page-container">
      <section class="catalog-hero">
        <div class="catalog-hero-inner">
          <div>
            <div class="eyebrow-light"><span class="dot"></span>Каталог комплектующих</div>
            <h1 class="hero-title" id="hero-title">Всё для производства —<br>в одном каталоге</h1>
            <p class="hero-desc" id="hero-desc">Персональные цены и актуальные остатки для вашей компании.</p>
          </div>
          <div class="hero-meta" id="hero-meta">
            <div class="hero-card">
              <span class="hero-card-label">${icon('percent', 13)} Ваш прайс-лист</span>
              <strong>Загрузка…</strong>
              <small></small>
            </div>
            <div class="hero-card">
              <span class="hero-card-label">${icon('database', 13)} Остатки из 1С:УТ</span>
              <strong>Загрузка…</strong>
              <small></small>
            </div>
          </div>
        </div>
      </section>

      <div class="catalog-search-wrap">
        <form class="catalog-search ${f.q ? 'has-query' : ''}" id="catalog-search-form" role="search" novalidate>
          ${icon('search', 21)}
          <input id="catalog-search-input" type="search" name="q" value="${esc(f.q)}" placeholder="Поиск по названию, артикулу или бренду — например, «подшипник 6205»" autocomplete="off" aria-label="Поиск по каталогу">
          <button type="button" class="icon-btn search-clear" id="search-clear" aria-label="Очистить поиск">${icon('x', 18)}</button>
          <button type="submit" class="btn btn--primary">Найти</button>
        </form>
      </div>

      <div class="catalog-layout" id="catalog-layout">
        <div class="filters-backdrop" data-filters-close></div>
        <aside class="catalog-sidebar" id="catalog-sidebar" aria-label="Фильтры каталога">
          <div class="filters-panel">
            <div class="filters-head">
              <div class="filters-title">${icon('sliders', 18)} Фильтры</div>
              <button type="button" class="icon-btn filters-close" data-filters-close aria-label="Закрыть фильтры">${icon('x', 20)}</button>
            </div>
            <div class="filter-group">
              <div class="sk sk-line sk-w40"></div>
              <div class="sk sk-line sk-w90"></div>
              <div class="sk sk-line sk-w70"></div>
              <div class="sk sk-line sk-w90"></div>
              <div class="sk sk-line sk-w55"></div>
            </div>
          </div>
        </aside>

        <section class="catalog-main" aria-label="Товары">
          <div class="catalog-toolbar">
            <div class="toolbar-left">
              <button type="button" class="btn btn--secondary filters-toggle" data-filters-open>
                ${icon('filter', 17)}<span>Фильтры</span><span class="filter-count" id="filters-count" hidden>0</span>
              </button>
              <div class="toolbar-info" id="catalog-count">Загружаем каталог…</div>
            </div>
            <div class="toolbar-right">
              <label class="sort-control" for="catalog-sort"><span>Сортировка</span>
                <select class="input" id="catalog-sort">${sortOptionsHtml(f.sort)}</select>
              </label>
            </div>
          </div>
          <div class="active-filters" id="active-filters"></div>
          <div class="product-grid" id="product-grid" aria-live="polite">${skeletonProductCards(6)}</div>
          <div id="catalog-pagination"></div>
        </section>
      </div>
    </div>`;

  const layout = root.querySelector('#catalog-layout');
  const sidebar = root.querySelector('#catalog-sidebar');
  const grid = root.querySelector('#product-grid');
  const paginationEl = root.querySelector('#catalog-pagination');
  const activeFiltersEl = root.querySelector('#active-filters');
  const countEl = root.querySelector('#catalog-count');
  const sortSelect = root.querySelector('#catalog-sort');
  const searchForm = root.querySelector('#catalog-search-form');
  const searchInput = root.querySelector('#catalog-search-input');
  const searchClear = root.querySelector('#search-clear');
  const heroMeta = root.querySelector('#hero-meta');
  const heroDesc = root.querySelector('#hero-desc');
  const filtersCount = root.querySelector('#filters-count');

  // ------------------------------------------------------------------
  // Вспомогательные функции
  // ------------------------------------------------------------------
  function cartMap() {
    const map = new Map();
    if (state.cart && Array.isArray(state.cart.items)) {
      for (const item of state.cart.items) map.set(item.product_id, item.qty);
    }
    return map;
  }

  function findProduct(id) {
    return products.find((p) => p.id === id) || (currentModalProduct && currentModalProduct.id === id ? currentModalProduct : null);
  }

  function syncUrl() {
    const p = new URLSearchParams();
    if (f.q) p.set('q', f.q);
    if (f.category) p.set('category', f.category);
    if (f.brands.length) p.set('brands', f.brands.join(','));
    if (f.availability) p.set('availability', f.availability);
    if (f.min_price) p.set('min_price', f.min_price);
    if (f.max_price) p.set('max_price', f.max_price);
    if (f.sort !== 'popular') p.set('sort', f.sort);
    if (f.page > 1) p.set('page', String(f.page));
    const query = p.toString();
    window.history.replaceState({}, '', '/catalog' + (query ? `?${query}` : ''));
  }

  function scrollToCatalog() {
    const top = layout.getBoundingClientRect().top + window.scrollY - 82;
    window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }

  function countActiveFilters() {
    let n = 0;
    if (f.category) n += 1;
    n += f.brands.length;
    if (f.availability) n += 1;
    if (f.min_price || f.max_price) n += 1;
    return n;
  }

  function updateFilterBadge() {
    const n = countActiveFilters();
    if (filtersCount) {
      filtersCount.hidden = n === 0;
      filtersCount.textContent = String(n);
    }
  }

  // ------------------------------------------------------------------
  // Hero и сайдбар
  // ------------------------------------------------------------------
  function renderHero() {
    const pl = filterData.price_list;
    const stock = filterData.stock;
    const discountText = pl.discount_percent > 0 ? `скидка ${discountLabel(pl.discount_percent)}` : 'без дополнительной скидки';
    heroDesc.textContent = `Цены и остатки персонально для ${filterData.company.name}. ${fmtNumber(filterData.total_products)} позиций от проверенных производителей.`;
    heroMeta.innerHTML = `
      <div class="hero-card">
        <span class="hero-card-label">${icon('percent', 13)} Ваш прайс-лист</span>
        <strong>${esc(pl.name)}</strong>
        <small>${esc(discountText)}</small>
      </div>
      <div class="hero-card" title="Последняя успешная синхронизация: ${esc(stockSyncAgo(stock.updated_at) || '—')}">
        <span class="hero-card-label">${icon('database', 13)} Остатки из 1С:УТ</span>
        <strong>${esc(syncTimeLabel(stock.updated_at))}</strong>
        <small>${esc(intervalLabel(filterData.stock_sync_interval_minutes))}</small>
      </div>`;
  }

  function renderSidebar() {
    if (!filterData) return;
    const { categories, brands, stock } = filterData;
    const total = stock.total;
    const categoryItems = [
      `<button type="button" class="category-item" data-category="">${icon('layers', 17)}<span>Все категории</span><span class="count">${fmtNumber(total)}</span></button>`,
      ...categories.map((cat) => `
        <button type="button" class="category-item" data-category="${esc(cat.slug)}">
          ${icon(cat.icon, 17)}<span>${esc(cat.name)}</span><span class="count">${fmtNumber(cat.count)}</span>
        </button>`),
    ].join('');
    const brandItems = brands.map((b) => `
      <label class="check-row">
        <input type="checkbox" value="${esc(b.name)}" ${f.brands.includes(b.name) ? 'checked' : ''}>
        <span>${esc(b.name)}</span><span class="count">${fmtNumber(b.count)}</span>
      </label>`).join('');
    const manager = filterData.manager;
    const managerHtml = manager ? `
      <div class="manager-card">
        <div class="manager-head"><span class="eyebrow">Ваш менеджер</span></div>
        <div class="manager-row">
          <span class="avatar avatar--amber avatar--lg">${esc(initialsLocal(manager.full_name))}</span>
          <div>
            <div class="manager-name">${esc(manager.full_name)}</div>
            <div class="manager-role">${esc(manager.position || 'Персональный менеджер')}</div>
          </div>
        </div>
        <div class="manager-contacts">
          ${manager.phone ? `<a class="manager-contact" href="tel:${esc(manager.phone.replace(/[^\d+]/g, ''))}">${icon('phone', 14)}<span>${esc(manager.phone)}</span></a>` : ''}
          ${manager.email ? `<a class="manager-contact" href="mailto:${esc(manager.email)}">${icon('mail', 14)}<span>${esc(manager.email)}</span></a>` : ''}
        </div>
      </div>` : '';

    sidebar.innerHTML = `
      <div class="filters-panel">
        <div class="filters-head">
          <div class="filters-title">${icon('sliders', 18)} Фильтры</div>
          <button type="button" class="icon-btn filters-close" data-filters-close aria-label="Закрыть фильтры">${icon('x', 20)}</button>
        </div>
        <div class="filter-group">
          <div class="filter-label">Категории</div>
          <div class="category-list" id="category-list">${categoryItems}</div>
        </div>
        <div class="filter-group">
          <div class="filter-label">Наличие</div>
          <div id="availability-list">
            <label class="filter-option"><input type="radio" name="availability" value="" ${f.availability === '' ? 'checked' : ''}><span>Все товары</span><span class="count">${fmtNumber(total)}</span></label>
            <label class="filter-option"><input type="radio" name="availability" value="in_stock" ${f.availability === 'in_stock' ? 'checked' : ''}><span>В наличии</span><span class="count">${fmtNumber(stock.in_stock + stock.low_stock)}</span></label>
            <label class="filter-option"><input type="radio" name="availability" value="out_of_stock" ${f.availability === 'out_of_stock' ? 'checked' : ''}><span>Под заказ</span><span class="count">${fmtNumber(stock.out_of_stock)}</span></label>
          </div>
        </div>
        <div class="filter-group">
          <div class="filter-label"><span>Бренд</span><button type="button" class="text-link" data-brand-clear hidden>Сбросить</button></div>
          <div class="check-list" id="brand-list">${brandItems}</div>
        </div>
        <div class="filter-group">
          <div class="filter-label">Цена, ₽</div>
          <form class="price-form" id="price-form" novalidate>
            <div class="price-inputs">
              <input class="input" id="price-min" name="min_price" type="text" inputmode="decimal" placeholder="от" value="${esc(f.min_price)}" aria-label="Цена от">
              <input class="input" id="price-max" name="max_price" type="text" inputmode="decimal" placeholder="до" value="${esc(f.max_price)}" aria-label="Цена до">
            </div>
            <div class="filter-actions">
              <button type="submit" class="btn btn--secondary btn--sm btn--block">Применить цену</button>
              <button type="button" class="text-link" data-reset-filters>Сбросить все фильтры</button>
            </div>
          </form>
        </div>
      </div>
      ${managerHtml}
      <button type="button" class="btn btn--primary filters-mobile-apply" data-filters-close>Показать товары</button>`;
    syncControls();
  }

  function initialsLocal(name) {
    return String(name || '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '—';
  }

  function syncControls({ skipSearch = false } = {}) {
    root.querySelectorAll('#category-list [data-category]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.category === f.category);
    });
    root.querySelectorAll('input[name="availability"]').forEach((inp) => { inp.checked = inp.value === f.availability; });
    root.querySelectorAll('#brand-list input[type="checkbox"]').forEach((inp) => { inp.checked = f.brands.includes(inp.value); });
    const priceMin = root.querySelector('#price-min');
    const priceMax = root.querySelector('#price-max');
    if (priceMin && document.activeElement !== priceMin) priceMin.value = f.min_price;
    if (priceMax && document.activeElement !== priceMax) priceMax.value = f.max_price;
    const clearBrandsBtn = root.querySelector('[data-brand-clear]');
    if (clearBrandsBtn) clearBrandsBtn.hidden = f.brands.length === 0;
    if (!skipSearch) {
      searchInput.value = f.q;
      searchForm.classList.toggle('has-query', !!f.q);
    }
    sortSelect.value = f.sort;
    updateFilterBadge();
  }

  function renderActiveFilters() {
    if (!filterData) {
      activeFiltersEl.innerHTML = '';
      return;
    }
    const chips = [];
    if (f.category) {
      const cat = filterData.categories.find((c) => c.slug === f.category);
      chips.push({ type: 'category', value: f.category, label: `Категория: ${cat ? cat.name : f.category}` });
    }
    for (const brand of f.brands) chips.push({ type: 'brand', value: brand, label: `Бренд: ${brand}` });
    if (f.availability === 'in_stock') chips.push({ type: 'availability', value: '', label: 'Только в наличии' });
    if (f.availability === 'out_of_stock') chips.push({ type: 'availability', value: '', label: 'Только под заказ' });
    if (f.min_price || f.max_price) {
      const min = Number(normNum(f.min_price));
      const max = Number(normNum(f.max_price));
      let label = '';
      if (f.min_price && f.max_price) label = `Цена: ${fmtNumber(min)} – ${fmtNumber(max)} ₽`;
      else if (f.min_price) label = `Цена от ${fmtNumber(min)} ₽`;
      else label = `Цена до ${fmtNumber(max)} ₽`;
      chips.push({ type: 'price', value: '', label });
    }
    if (!chips.length) {
      activeFiltersEl.innerHTML = '';
      return;
    }
    activeFiltersEl.innerHTML = chips.map((chip) =>
      `<span class="filter-chip"><span>${esc(chip.label)}</span><button type="button" data-chip="${chip.type}" data-value="${esc(chip.value)}" aria-label="Убрать фильтр «${esc(chip.label)}»">${icon('x', 14)}</button></span>`).join('')
      + `<button type="button" class="filter-chip filter-chip--reset" data-reset-filters>Сбросить всё</button>`;
  }

  // ------------------------------------------------------------------
  // Загрузка товаров
  // ------------------------------------------------------------------
  function buildQueryParams() {
    const p = new URLSearchParams();
    if (f.q) p.set('q', f.q);
    if (f.category) p.set('category', f.category);
    if (f.brands.length) p.set('brands', f.brands.join(','));
    if (f.availability) p.set('availability', f.availability);
    if (f.min_price) p.set('min_price', normNum(f.min_price));
    if (f.max_price) p.set('max_price', normNum(f.max_price));
    p.set('sort', f.sort);
    p.set('page', String(f.page));
    p.set('per_page', '24');
    return p;
  }

  async function fetchProducts({ scroll = false } = {}) {
    const seq = ++reqSeq;
    grid.innerHTML = skeletonProductCards(6);
    paginationEl.innerHTML = '';
    countEl.textContent = 'Загружаем товары…';
    try {
      const data = await api(`/api/catalog/products?${buildQueryParams().toString()}`);
      if (disposed || seq !== reqSeq) return;
      products = data.items || [];
      meta = data;
      f.page = data.page || 1;
      renderProducts();
      renderPagination();
      renderActiveFilters();
      updateFilterBadge();
      syncUrl();
      if (scroll) scrollToCatalog();
    } catch (err) {
      if (disposed || seq !== reqSeq) return;
      meta = null;
      grid.innerHTML = emptyState({
        iconName: 'alert-triangle',
        title: 'Не удалось загрузить товары',
        text: err.message || 'Проверьте подключение и попробуйте ещё раз.',
        actionHtml: `<button type="button" class="btn btn--primary" data-retry-products>Повторить</button>`,
      });
      paginationEl.innerHTML = '';
      countEl.textContent = 'Каталог временно недоступен';
      renderActiveFilters();
    }
  }

  function controlHtml(product) {
    const qty = cartMap().get(product.id) || 0;
    if (qty > 0) {
      return `<div class="qty-stepper" role="group" aria-label="Количество товара «${esc(product.name)}» в корзине">
        <button type="button" data-cart-dec="${product.id}" aria-label="Уменьшить количество">−</button>
        <span class="qty-val">${qty}</span>
        <button type="button" data-cart-inc="${product.id}" aria-label="Увеличить количество">+</button>
      </div>`;
    }
    return `<button type="button" class="btn btn--soft btn-add" data-cart-add="${product.id}">${icon('cart', 16)}<span>В корзину</span></button>`;
  }

  function productCardHtml(p) {
    const specs = Object.entries(p.specs || {}).slice(0, 2).map(([k, v]) =>
      `<span class="spec-chip" title="${esc(k)}: ${esc(String(v))}">${esc(k)}: ${esc(String(v))}</span>`).join('');
    const discount = p.discount_percent > 0 ? `<span class="discount-chip">−${discountLabel(p.discount_percent)}</span>` : '';
    return `
      <article class="product-card" data-product-card="${p.id}">
        <div class="product-top">
          <span class="product-cat">${icon(p.category.icon, 14)}<span>${esc(p.category.name)}</span></span>
          ${stockBadge(p)}
        </div>
        <div class="product-meta">
          <span class="product-brand">${esc(p.brand)}</span>
          <span class="product-sku">${esc(p.sku)}</span>
        </div>
        <h3 class="product-name"><button type="button" data-product-open="${p.id}">${esc(p.name)}</button></h3>
        ${specs ? `<div class="product-specs">${specs}</div>` : ''}
        <div class="product-foot">
          <div class="price-block">
            <div class="price-caption">Цена с НДС</div>
            <div class="price-row"><span class="price-value">${fmtMoney(p.price)}</span>${discount}</div>
          </div>
          <div class="product-control" data-control="${p.id}">${controlHtml(p)}</div>
        </div>
      </article>`;
  }

  function renderProducts() {
    if (!products.length) {
      const active = countActiveFilters() > 0 || !!f.q;
      grid.innerHTML = emptyState({
        iconName: 'search',
        title: 'Ничего не найдено',
        text: active ? 'Попробуйте изменить запрос или сбросить часть фильтров — в каталоге 2 500 позиций.' : 'В каталоге пока нет товаров.',
        actionHtml: active ? `<button type="button" class="btn btn--primary" data-reset-filters>Сбросить фильтры</button>` : '',
      });
      countEl.innerHTML = 'По вашему запросу ничего не найдено';
      return;
    }
    grid.innerHTML = products.map(productCardHtml).join('');
    const total = meta.total;
    const from = (meta.page - 1) * meta.per_page + 1;
    const to = Math.min(total, meta.page * meta.per_page);
    let html = `Найдено <strong>${fmtNumber(total)}</strong> ${plural(total, ['позиция', 'позиции', 'позиций'])}`;
    if (f.q) html += ` по запросу «${esc(f.q)}»`;
    countEl.innerHTML = html;
    if (total > meta.per_page) {
      countEl.innerHTML += ` · показано ${fmtNumber(from)}–${fmtNumber(to)}`;
    }
  }

  function renderPagination() {
    if (!meta || meta.total <= meta.per_page) {
      paginationEl.innerHTML = '';
      return;
    }
    const { page, pages } = meta;
    const nums = [];
    for (let i = 1; i <= pages; i += 1) {
      if (i === 1 || i === pages || Math.abs(i - page) <= 1) nums.push(i);
      else if (nums[nums.length - 1] !== '…') nums.push('…');
    }
    const btn = (p, label, extra = '') => `<button type="button" class="page-btn ${extra}" data-page="${p}">${label}</button>`;
    let html = '';
    html += `<button type="button" class="page-btn page-btn--nav" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>${icon('chevron-left', 16)}<span>Назад</span></button>`;
    for (const n of nums) {
      if (n === '…') html += '<span class="page-dots">…</span>';
      else html += btn(n, String(n), n === page ? 'is-active' : '');
    }
    html += `<button type="button" class="page-btn page-btn--nav" data-page="${page + 1}" ${page >= pages ? 'disabled' : ''}><span>Вперёд</span>${icon('chevron-right', 16)}</button>`;
    paginationEl.innerHTML = `<div class="pagination" role="navigation" aria-label="Страницы каталога">${html}</div>
      <div class="pagination-info">Страница ${page} из ${pages} · по ${meta.per_page} позиций на странице</div>`;
  }

  // ------------------------------------------------------------------
  // Корзина: действия и обновление контролов
  // ------------------------------------------------------------------
  function refreshControls() {
    const scopes = [root];
    if (currentModal) scopes.push(currentModal.el);
    for (const scope of scopes) {
      scope.querySelectorAll('[data-control]').forEach((el) => {
        const p = findProduct(Number(el.dataset.control));
        if (p) el.innerHTML = controlHtml(p);
      });
    }
  }

  async function runCartAction(action) {
    if (cartBusy) return;
    cartBusy = true;
    try {
      const payload = await action();
      setCart(payload);
      refreshControls();
    } catch (err) {
      toast(err.message || 'Не удалось изменить корзину', 'error');
    } finally {
      cartBusy = false;
    }
  }

  function onCartClick(event) {
    const addBtn = event.target.closest('[data-cart-add]');
    if (addBtn) {
      const id = Number(addBtn.dataset.cartAdd);
      const product = findProduct(id);
      if (!product) return true;
      runCartAction(async () => {
        const payload = await api('/api/cart/items', { method: 'POST', body: { product_id: id, qty: Math.max(1, product.min_qty || 1) } });
        toast(`«${product.name}» добавлен в корзину`, 'success');
        return payload;
      });
      return true;
    }
    const incBtn = event.target.closest('[data-cart-inc]');
    if (incBtn) {
      const id = Number(incBtn.dataset.cartInc);
      const qty = cartMap().get(id) || 0;
      runCartAction(() => api(`/api/cart/items/${id}`, { method: 'PATCH', body: { qty: qty + 1 } }));
      return true;
    }
    const decBtn = event.target.closest('[data-cart-dec]');
    if (decBtn) {
      const id = Number(decBtn.dataset.cartDec);
      const qty = cartMap().get(id) || 0;
      if (!qty) return true;
      runCartAction(() => api(`/api/cart/items/${id}`, { method: 'PATCH', body: { qty: qty - 1 } }));
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------------
  // Модальное окно товара
  // ------------------------------------------------------------------
  function openProduct(product) {
    currentModalProduct = product;
    const specs = Object.entries(product.specs || {});
    const body = `
      <div class="product-modal-top">
        <span class="product-modal-cat">${icon(product.category.icon, 15)} ${esc(product.category.name)}</span>
        <span class="tag-soft">${esc(product.brand)}</span>
        <span class="tag-soft">Артикул: ${esc(product.sku)}</span>
        ${stockBadge(product)}
      </div>
      <h2 class="product-modal-name">${esc(product.name)}</h2>
      <div class="product-modal-meta">
        <span>Отгрузочная единица: ${esc(product.unit)}</span>
        ${product.pack_qty > 1 ? `<span>·</span><span>Упаковка: ${fmtNumber(product.pack_qty)} ${esc(product.unit)}</span>` : ''}
        <span>·</span><span>Цены указаны с НДС</span>
      </div>
      ${product.stock_status === 'out' ? `<div class="alert alert--info" style="margin-bottom:16px">${icon('info', 18)}<span>Товар поставляется под заказ. Точный срок поставки подтвердит ваш персональный менеджер после оформления заказа.</span></div>` : ''}
      <p class="product-modal-desc">${esc(product.description || '')}</p>
      ${specs.length ? `
        <div class="product-modal-section">Характеристики</div>
        <div class="specs-table">
          ${specs.map(([k, v]) => `<div class="specs-row"><div class="specs-key">${esc(k)}</div><div class="specs-val">${esc(String(v))}</div></div>`).join('')}
        </div>` : ''}`;
    const discount = product.discount_percent > 0 ? `<span class="discount-chip">−${discountLabel(product.discount_percent)}</span>` : '';
    const footer = `
      <div class="product-modal-buy">
        <div>
          <div class="price-caption">Ваша цена с НДС · прайс-лист «${esc(filterData ? filterData.price_list.name : '')}»</div>
          <div class="price-row"><span class="modal-price">${fmtMoney(product.price)}</span>${discount}</div>
        </div>
        <div data-control="${product.id}">${controlHtml(product)}</div>
      </div>`;
    const modal = openModal({
      content: body, footer, size: 'lg', className: 'product-modal',
      onClose: () => {
        if (currentModal === modal) currentModal = null;
        currentModalProduct = null;
      },
    });
    currentModal = modal;
    modal.el.addEventListener('click', (event) => { onCartClick(event); });
  }

  // ------------------------------------------------------------------
  // Действия с фильтрами
  // ------------------------------------------------------------------
  function afterFilterChange({ scroll = true } = {}) {
    syncControls();
    renderActiveFilters();
    fetchProducts({ scroll });
  }

  function resetFilters({ keepQuery = false } = {}) {
    f = {
      q: keepQuery ? f.q : '',
      category: '', brands: [], availability: '', min_price: '', max_price: '',
      sort: 'popular', page: 1,
    };
    syncControls({ skipSearch: keepQuery });
    renderActiveFilters();
    fetchProducts({ scroll: true });
  }

  function removeChip(type, value) {
    if (type === 'category') f.category = '';
    else if (type === 'brand') f.brands = f.brands.filter((b) => b !== value);
    else if (type === 'availability') f.availability = '';
    else if (type === 'price') { f.min_price = ''; f.max_price = ''; }
    f.page = 1;
    afterFilterChange({ scroll: true });
  }

  function applyPrice() {
    const minInput = root.querySelector('#price-min');
    const maxInput = root.querySelector('#price-max');
    if (!minInput || !maxInput) return;
    let min = minInput.value.trim() === '' ? null : Number(normNum(minInput.value));
    let max = maxInput.value.trim() === '' ? null : Number(normNum(maxInput.value));
    if ((min !== null && (!Number.isFinite(min) || min < 0)) || (max !== null && (!Number.isFinite(max) || max < 0))) {
      toast('Укажите цену числом, например 1500', 'warning');
      return;
    }
    if (min !== null && max !== null && min > max) [min, max] = [max, min];
    f.min_price = min === null ? '' : String(min);
    f.max_price = max === null ? '' : String(max);
    f.page = 1;
    afterFilterChange({ scroll: true });
  }

  // ------------------------------------------------------------------
  // События
  // ------------------------------------------------------------------
  root.addEventListener('click', (event) => {
    if (onCartClick(event)) return;

    const productBtn = event.target.closest('[data-product-open]');
    if (productBtn) {
      const p = products.find((item) => item.id === Number(productBtn.dataset.productOpen));
      if (p) openProduct(p);
      return;
    }

    const catBtn = event.target.closest('[data-category]');
    if (catBtn && catBtn.closest('#category-list')) {
      const value = catBtn.dataset.category || '';
      f.category = f.category === value && value !== '' ? '' : value;
      f.page = 1;
      afterFilterChange({ scroll: true });
      return;
    }

    if (event.target.closest('[data-filters-open]')) {
      layout.classList.add('filters-open');
      document.body.classList.add('modal-open');
      return;
    }
    if (event.target.closest('[data-filters-close]')) {
      layout.classList.remove('filters-open');
      if (!document.querySelector('.modal-overlay.is-open')) document.body.classList.remove('modal-open');
      return;
    }

    if (event.target.closest('[data-reset-filters]')) {
      resetFilters();
      return;
    }

    const chip = event.target.closest('[data-chip]');
    if (chip) {
      removeChip(chip.dataset.chip, chip.dataset.value || '');
      return;
    }

    if (event.target.closest('#search-clear')) {
      searchInput.value = '';
      f.q = '';
      f.page = 1;
      searchForm.classList.remove('has-query');
      renderActiveFilters();
      fetchProducts({ scroll: false });
      searchInput.focus();
      return;
    }

    if (event.target.closest('[data-brand-clear]')) {
      f.brands = [];
      f.page = 1;
      afterFilterChange({ scroll: false });
      return;
    }

    const pageBtn = event.target.closest('[data-page]');
    if (pageBtn && !pageBtn.disabled) {
      const page = Number(pageBtn.dataset.page);
      if (Number.isFinite(page) && page >= 1 && page !== f.page) {
        f.page = page;
        fetchProducts({ scroll: true });
      }
      return;
    }

    if (event.target.closest('[data-retry-products]')) {
      fetchProducts({ scroll: false });
      return;
    }

    if (event.target.closest('[data-retry-init]')) {
      ctx.navigate('/catalog' + window.location.search, { replace: true });
    }
  });

  root.addEventListener('change', (event) => {
    const target = event.target;
    if (target.closest('#brand-list')) {
      f.brands = [...root.querySelectorAll('#brand-list input[type="checkbox"]:checked')].map((el) => el.value);
      f.page = 1;
      const clearBtn = root.querySelector('[data-brand-clear]');
      if (clearBtn) clearBtn.hidden = f.brands.length === 0;
      renderActiveFilters();
      updateFilterBadge();
      fetchProducts({ scroll: false });
      return;
    }
    if (target.name === 'availability') {
      f.availability = ['in_stock', 'out_of_stock'].includes(target.value) ? target.value : '';
      f.page = 1;
      afterFilterChange({ scroll: false });
      return;
    }
    if (target.id === 'catalog-sort') {
      f.sort = SORTS.includes(target.value) ? target.value : 'popular';
      f.page = 1;
      renderActiveFilters();
      fetchProducts({ scroll: false });
    }
  });

  root.addEventListener('submit', (event) => {
    if (event.target.id === 'catalog-search-form') {
      event.preventDefault();
      clearTimeout(searchTimer);
      f.q = searchInput.value.trim().slice(0, 120);
      f.page = 1;
      renderActiveFilters();
      fetchProducts({ scroll: true });
      searchInput.blur();
      return;
    }
    if (event.target.id === 'price-form') {
      event.preventDefault();
      applyPrice();
    }
  });

  root.addEventListener('input', (event) => {
    if (event.target.id === 'catalog-search-input') {
      const value = event.target.value;
      searchForm.classList.toggle('has-query', value.length > 0);
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        if (disposed) return;
        f.q = value.trim().slice(0, 120);
        f.page = 1;
        renderActiveFilters();
        fetchProducts({ scroll: false });
      }, 420);
    }
  });

  // ------------------------------------------------------------------
  // Инициализация
  // ------------------------------------------------------------------
  async function init() {
    try {
      filterData = await api('/api/catalog/filters');
      if (disposed) return;
      // Если в URL указан несуществующий фильтр — просто игнорируем его в UI
      if (f.category && !filterData.categories.some((c) => c.slug === f.category)) f.category = '';
      f.brands = f.brands.filter((b) => filterData.brands.some((x) => x.name === b));
      renderHero();
      renderSidebar();
      renderActiveFilters();
      await fetchProducts({ scroll: false });
    } catch (err) {
      if (disposed) return;
      layout.innerHTML = `<div class="card" style="grid-column: 1 / -1">${emptyState({
        iconName: 'alert-triangle',
        title: 'Не удалось открыть каталог',
        text: err.message || 'Попробуйте обновить страницу чуть позже.',
        actionHtml: `<button type="button" class="btn btn--primary" data-retry-init>Повторить</button>`,
      })}</div>`;
    }
  }

  init();

  return () => {
    disposed = true;
    clearTimeout(searchTimer);
    if (currentModal) currentModal.close();
    document.body.classList.remove('modal-open');
  };
}
