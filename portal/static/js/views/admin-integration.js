// Интеграция с 1С:УТ: статус обмена, остатки, очередь ошибок и журнал.
import { api } from '../api.js';
import { emit } from '../store.js';
import { icon } from '../icons.js';
import {
  esc, fmtMoney, fmtNumber, fmtDateTime, fmtDateLong, fmtTime, plural, badge, exportBadge,
  toast, emptyState, setBusy,
} from '../ui.js';

const KIND_LABEL = { stock: 'Остатки', order_export: 'Экспорт заказа', status: 'Статус заказа', system: 'Система' };
const STATUS_LABEL = { success: 'Успешно', error: 'Ошибка', info: 'Информация' };

function intervalLabel(seconds) {
  const s = Number(seconds || 3600);
  if (s === 3600) return 'каждый час';
  if (s > 3600 && s % 3600 === 0) return `каждые ${s / 3600} ч`;
  if (s % 60 === 0) return `каждые ${s / 60} мин`;
  return `каждые ${s} сек`;
}

function stockShare(value, total) {
  if (!total) return 0;
  return Math.max(0, Math.min(100, value / total * 100));
}

export function renderAdminIntegration(root, ctx) {
  let disposed = false;
  let reqSeq = 0;
  let data = null;
  let syncing = false;

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Интеграция с 1С:УТ</h1>
        <p class="page-subtitle">Остатки по расписанию, автоматическая передача заказов, повторные попытки и журнал обмена.</p>
      </div>
      <div class="page-head-actions">
        <button type="button" class="btn btn--secondary" data-refresh-integration>${icon('refresh', 17)} Обновить</button>
      </div>
    </div>
    <div id="integration-content"></div>`;
  const content = root.querySelector('#integration-content');

  function skeleton() {
    content.innerHTML = `
      <div class="sk sk-block" style="height:112px;margin-bottom:18px"></div>
      <div class="integration-tiles">${[1, 2, 3, 4].map(() => `<div class="integration-tile"><div class="sk sk-line sk-w55"></div><div class="sk sk-line sk-w45 sk-tall" style="height:24px;width:120px"></div><div class="sk sk-line sk-w70"></div></div>`).join('')}</div>
      <div class="integration-grid">
        <div class="integration-card" style="padding:20px"><div class="sk sk-line sk-w35 sk-tall"></div><div class="sk sk-line sk-w90"></div><div class="sk sk-line sk-w90"></div><div class="sk sk-line sk-w70"></div></div>
        <div class="integration-card" style="padding:20px"><div class="sk sk-line sk-w35 sk-tall"></div><div class="sk sk-line sk-w90"></div><div class="sk sk-line sk-w90"></div><div class="sk sk-line sk-w70"></div></div>
      </div>`;
  }

  function renderError(message) {
    content.innerHTML = `<div class="card">${emptyState({
      iconName: 'alert-triangle', title: 'Не удалось загрузить состояние интеграции', text: message || 'Попробуйте ещё раз.',
      actionHtml: `<button type="button" class="btn btn--primary" data-retry-integration>Повторить</button>`,
    })}</div>`;
  }

  function logRows(logs) {
    if (!logs.length) {
      return `<tr><td colspan="5"><div class="table-empty"><div class="empty-title">Событий обмена пока нет</div><div class="cell-sub" style="margin-top:4px">Синхронизируйте остатки или оформите заказ — события появятся в журнале.</div></div></td></tr>`;
    }
    return logs.map((l) => {
      const resultParts = [];
      if (l.kind === 'stock' && l.items_count) {
        resultParts.push(`${fmtNumber(l.items_count)} поз.`);
        if (l.changed_count) resultParts.push(`изм. ${fmtNumber(l.changed_count)}`);
      }
      return `
        <tr>
          <td class="cell-nowrap"><span class="cell-sub" style="margin:0">${fmtDateTime(l.started_at)}</span></td>
          <td>
            <span class="cell-main" style="font-size:13px">${KIND_LABEL[l.kind] || l.kind_label || l.kind}</span>
            ${l.order_id ? `<div class="cell-sub"><a class="text-link" href="/admin/orders/${l.order_id}" data-link>${esc(l.order_number || 'Заказ')}</a></div>` : ''}
          </td>
          <td><span class="log-status log-status--${esc(l.status)}"><span class="dot"></span>${STATUS_LABEL[l.status] || l.status}</span></td>
          <td><div class="log-message">${esc(l.message)}</div></td>
          <td class="cell-nowrap"><span class="log-result">${resultParts.length ? esc(resultParts.join(' · ')) : '—'}</span></td>
        </tr>`;
    }).join('');
  }

  function render(payload) {
    data = payload;
    const cfg = payload.config;
    const stock = payload.stock;
    const queue = payload.export_queue;
    const problems = payload.problems || [];
    const logs = payload.logs || [];
    const totalStock = stock.total || 0;
    const goodSync = stock.last_status === 'success';
    const problemCount = problems.length;
    const isMock = cfg.mode === 'mock';
    const modeDescription = isMock
      ? 'Сейчас включён демо-режим: портал обменивается данными с встроенным эмулятором 1С:УТ. Для промышленной эксплуатации переключите ONEC_MODE=http и укажите адрес HTTP-сервиса 1С.'
      : `Обмен идёт с HTTP-сервисом 1С:УТ${cfg.base_url ? ` по адресу ${cfg.base_url}` : ''}. Остатки загружаются по расписанию, заказы отправляются сразу после оформления.`;
    const triggerText = { schedule: 'по расписанию', manual: 'вручную', '': '—' }[stock.last_trigger || ''] || stock.last_trigger || '—';
    const triggerIcon = stock.last_trigger === 'manual' ? 'edit' : 'clock';
    const lastSyncText = stock.last_attempt_at ? fmtDateTime(stock.last_attempt_at) : 'ещё не выполнялась';

    const problemsHtml = problems.map((p) => `
      <div class="queue-problem">
        <span class="queue-problem-icon">${icon(p.export_status === 'failed' ? 'alert-triangle' : 'clock', 17)}</span>
        <div class="queue-problem-main">
          <div class="queue-problem-title">
            <a href="/admin/orders/${p.id}" data-link>${esc(p.order_number)}</a>
            ${exportBadge(p.export_status, p.export_label)}
            <span class="tag-soft ${p.exhausted ? 'tag-soft--red' : 'tag-soft--amber'}">попыток: ${p.export_attempts}${p.exhausted ? ' · лимит' : ''}</span>
          </div>
          ${p.export_error ? `<div class="queue-problem-error">${esc(p.export_error)}</div>` : ''}
          <div class="queue-problem-meta">${esc(p.company_name)} · ${fmtDateTime(p.created_at)} · ${fmtMoney(p.total_amount)}</div>
        </div>
        <button type="button" class="btn btn--secondary btn--sm" data-retry-one="${p.id}">${icon('refresh', 15)} Повторить</button>
      </div>`).join('');

    const queueHtml = problemCount
      ? `${problemsHtml}
         <div class="queue-stats-row">
           <div class="queue-stat"><strong>${fmtNumber(queue.pending)}</strong>в очереди</div>
           <div class="queue-stat"><strong>${fmtNumber(queue.failed)}</strong>с ошибкой</div>
           <div class="queue-stat"><strong>${fmtNumber(queue.exhausted)}</strong>лимит исчерпан</div>
           <div class="queue-stat"><strong>${fmtNumber(queue.sent_today)}</strong>передано сегодня</div>
         </div>
         <div style="margin-top:13px;display:flex;justify-content:flex-end">
           <button type="button" class="btn btn--primary btn--block" data-retry-all>${icon('send', 16)} Повторить все отправки (${problemCount})</button>
         </div>`
      : `<div class="queue-empty">
           <span class="queue-empty-icon">${icon('check', 24)}</span>
           <div class="queue-empty-title">Ошибки обмена отсутствуют</div>
           <div class="queue-empty-text">Все заказы переданы в 1С:УТ. Новые заказы отправляются автоматически сразу после оформления, а при сбое повторяются по расписанию.</div>
           <div class="queue-stats-row">
             <div class="queue-stat"><strong>${fmtNumber(queue.sent)}</strong>всего передано</div>
             <div class="queue-stat"><strong>${fmtNumber(queue.sent_today)}</strong>сегодня</div>
             <div class="queue-stat"><strong>${fmtNumber(queue.pending + queue.failed)}</strong>в очереди и ошибках</div>
           </div>
         </div>`;

    content.innerHTML = `
      <div class="integration-banner">
        <div class="integration-banner-main">
          <span class="integration-banner-icon">${icon('database', 23)}</span>
          <div>
            <div class="integration-banner-title">${esc(cfg.mode_label)}</div>
            <div class="integration-banner-sub">${esc(modeDescription)}</div>
          </div>
        </div>
        <div class="integration-banner-side">
          <button type="button" class="btn btn--secondary" data-sync-stock ${syncing ? 'disabled' : ''}>
            ${syncing ? '<span class="spinner spinner--sm"></span><span>Синхронизируем…</span>' : `${icon('refresh', 17)}<span>Синхронизировать остатки</span>`}
          </button>
        </div>
      </div>

      ${!goodSync && stock.last_error ? `<div class="alert alert--error" style="margin-bottom:16px">${icon('alert-circle', 18)}<span><strong>Последняя синхронизация завершилась ошибкой:</strong> ${esc(stock.last_error)}. Прежние остатки в каталоге сохранены.</span></div>` : ''}

      <div class="integration-tiles">
        <div class="integration-tile">
          <div class="integration-tile-label">${icon(triggerIcon, 14)} Последняя синхронизация</div>
          <div class="integration-tile-value">${stock.last_attempt_at ? fmtTime(stock.last_attempt_at) : '—'}</div>
          <div class="integration-tile-sub">${stock.last_attempt_at ? `${fmtDateLong(stock.last_attempt_at)} · ${esc(triggerText)}` : 'ещё не выполнялась'}</div>
        </div>
        <div class="integration-tile">
          <div class="integration-tile-label">${icon('clock', 14)} Следующая по расписанию</div>
          <div class="integration-tile-value">${stock.next_sync_at ? fmtTime(stock.next_sync_at) : '—'}</div>
          <div class="integration-tile-sub">${stock.next_sync_at ? fmtDateLong(stock.next_sync_at) : '—'} · ${esc(intervalLabel(cfg.stock_sync_interval_seconds))}</div>
        </div>
        <div class="integration-tile">
          <div class="integration-tile-label">${icon('package', 14)} Позиций в каталоге</div>
          <div class="integration-tile-value">${fmtNumber(totalStock)}</div>
          <div class="integration-tile-sub">в наличии ${fmtNumber(stock.in_stock)} · мало ${fmtNumber(stock.low_stock)} · под заказ ${fmtNumber(stock.out_of_stock)}</div>
        </div>
        <div class="integration-tile">
          <div class="integration-tile-label">${icon('send', 14)} Передано в 1С</div>
          <div class="integration-tile-value">${fmtNumber(queue.sent)}</div>
          <div class="integration-tile-sub">${queue.sent_today ? `сегодня — ${fmtNumber(queue.sent_today)}` : 'сегодня отправок не было'}${queue.failed ? ` · ошибок: ${fmtNumber(queue.failed)}` : ''}</div>
        </div>
      </div>

      <div class="integration-grid">
        <section class="integration-card">
          <div class="integration-card-head">
            <div class="integration-card-title">Синхронизация остатков</div>
            ${goodSync ? badge('green', 'Работает штатно') : stock.last_attempt_at ? badge('red', 'Ошибка обмена') : badge('gray', 'Нет данных')}
          </div>
          <div class="integration-card-body">
            <div class="stock-breakdown-bar" title="Структура остатков">
              <span style="width:${stockShare(stock.in_stock, totalStock)}%;background:#22a06b"></span>
              <span style="width:${stockShare(stock.low_stock, totalStock)}%;background:#f59e0b"></span>
              <span style="width:${stockShare(stock.out_of_stock, totalStock)}%;background:#cbd5e1"></span>
            </div>
            <div class="stock-legend">
              <div class="stock-legend-item"><strong>${fmtNumber(stock.in_stock)}</strong><span><i class="stock-dot stock-dot--green"></i>в наличии</span></div>
              <div class="stock-legend-item"><strong>${fmtNumber(stock.low_stock)}</strong><span><i class="stock-dot stock-dot--amber"></i>мало на складе</span></div>
              <div class="stock-legend-item"><strong>${fmtNumber(stock.out_of_stock)}</strong><span><i class="stock-dot stock-dot--gray"></i>под заказ</span></div>
            </div>
            <div class="kv-list">
              <div class="kv-row"><span class="k">Последняя успешная синхронизация</span><span class="v">${stock.updated_at ? fmtDateTime(stock.updated_at) : '—'}</span></div>
              <div class="kv-row"><span class="k">Последняя попытка</span><span class="v">${lastSyncText}</span></div>
              <div class="kv-row"><span class="k">Обновлено позиций</span><span class="v">${stock.last_count ? `${fmtNumber(stock.last_count)} · изменено ${fmtNumber(stock.last_changed)}` : '—'}</span></div>
              <div class="kv-row"><span class="k">Расписание</span><span class="v">${esc(intervalLabel(cfg.stock_sync_interval_seconds))}</span></div>
              <div class="kv-row"><span class="k">Фоновый планировщик</span><span class="v">${cfg.scheduler_running ? 'запущен' : 'остановлен'}</span></div>
              <div class="kv-row"><span class="k">Точка обмена остатками</span><span class="v mono">${esc(cfg.stock_path)}</span></div>
              <div class="kv-row"><span class="k">Точка приёма заказов</span><span class="v mono">${esc(cfg.order_path)}</span></div>
              <div class="kv-row"><span class="k">Webhook статусов из 1С</span><span class="v">${cfg.webhook_enabled ? 'настроен' : 'не настроен'} <span class="mono">${esc(cfg.webhook_endpoint)}</span></span></div>
            </div>
            <div class="integration-callout">
              ${icon(isMock ? 'info' : 'shield', 17)}
              <div>${isMock
                ? 'Демо-режим: остатки и заказы эмулируются внутри портала (таблицы mock_1c_*). Контракт HTTP-обмена и примеры запросов описаны в docs/1C_INTEGRATION.md.'
                : `Запросы к 1С идут с Basic-авторизацией. Повторные отправки идемпотентны по номеру заказа. Статусы из 1С принимаются на ${esc(cfg.webhook_endpoint)} с токеном X-1C-Token.`}</div>
            </div>
          </div>
        </section>

        <section class="integration-card">
          <div class="integration-card-head">
            <div class="integration-card-title">Очередь передачи заказов</div>
            ${problemCount ? badge('red', `Требуют внимания: ${problemCount}`) : badge('green', 'Очередь пуста')}
          </div>
          <div class="integration-card-body">
            ${queueHtml}
          </div>
        </section>
      </div>

      <section class="integration-card">
        <div class="integration-card-head">
          <div>
            <div class="integration-card-title">Журнал обмена</div>
            <div class="cell-sub" style="margin-top:3px">Последние ${(logs || []).length} событий: синхронизация остатков, экспорт заказов и смена статусов</div>
          </div>
          <span class="tag-soft">${logs.length} ${plural(logs.length, ['запись', 'записи', 'записей'])}</span>
        </div>
        <div class="table-scroll">
          <table class="data-table">
            <thead><tr><th>Время</th><th>Событие</th><th>Статус</th><th>Сообщение</th><th>Результат</th></tr></thead>
            <tbody>${logRows(logs)}</tbody>
          </table>
        </div>
      </section>`;
  }

  async function load({ showSkeleton = true } = {}) {
    const seq = ++reqSeq;
    if (showSkeleton) skeleton();
    try {
      const payload = await api('/api/admin/integration');
      if (disposed || seq !== reqSeq) return;
      render(payload);
      emit('admin:badges', { integration: payload.export_queue.pending + payload.export_queue.failed });
      document.title = 'Интеграция с 1С — ПромКомплект';
    } catch (err) {
      if (disposed || seq !== reqSeq) return;
      renderError(err.message);
    }
  }

  root.addEventListener('click', async (event) => {
    if (event.target.closest('[data-refresh-integration]') || event.target.closest('[data-retry-integration]')) {
      load();
      return;
    }
    const syncBtn = event.target.closest('[data-sync-stock]');
    if (syncBtn) {
      if (syncing) return;
      syncing = true;
      setBusy(syncBtn, true, 'Синхронизируем…');
      try {
        const res = await api('/api/admin/integration/sync-stock', { method: 'POST' });
        if (disposed) return;
        syncing = false;
        render(res.integration);
        emit('admin:badges', { integration: res.integration.export_queue.pending + res.integration.export_queue.failed });
        toast(res.result.message || (res.result.ok ? 'Остатки обновлены' : 'Не удалось обновить остатки'), res.result.ok ? 'success' : 'error');
      } catch (err) {
        if (disposed) return;
        syncing = false;
        setBusy(syncBtn, false);
        toast(err.message || 'Не удалось запустить синхронизацию', 'error');
      }
      return;
    }

    const retryOne = event.target.closest('[data-retry-one]');
    if (retryOne) {
      const orderId = Number(retryOne.dataset.retryOne);
      setBusy(retryOne, true, 'Отправляем…');
      try {
        const res = await api(`/api/admin/orders/${orderId}/export`, { method: 'POST' });
        if (disposed) return;
        toast(res.message || (res.ok ? 'Заказ передан в 1С' : 'Не удалось передать заказ'), res.ok ? 'success' : 'error');
        await load({ showSkeleton: false });
      } catch (err) {
        if (disposed) return;
        toast(err.message || 'Не удалось выполнить отправку', 'error');
        setBusy(retryOne, false);
        load({ showSkeleton: false });
      }
      return;
    }

    const retryAll = event.target.closest('[data-retry-all]');
    if (retryAll) {
      setBusy(retryAll, true, 'Отправляем…');
      try {
        const res = await api('/api/admin/integration/retry-problems', { method: 'POST' });
        if (disposed) return;
        render(res.integration);
        emit('admin:badges', { integration: res.integration.export_queue.pending + res.integration.export_queue.failed });
        const r = res.result;
        toast(r.failed
          ? `Передано: ${r.succeeded}, не удалось: ${r.failed}. ${r.errors[0] || ''}`.trim()
          : `Все заказы переданы в 1С: ${r.succeeded} из ${r.attempted}`, r.failed ? 'warning' : 'success');
      } catch (err) {
        if (disposed) return;
        toast(err.message || 'Не удалось выполнить повторную отправку', 'error');
        load({ showSkeleton: false });
      }
    }
  });

  load();
  return () => { disposed = true; };
}
