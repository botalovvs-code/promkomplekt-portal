"""Фоновая синхронизация с 1С: остатки по расписанию и очередь экспорта заказов."""
from __future__ import annotations

import threading
from datetime import timedelta

from flask import current_app

from . import orders as orders_service
from .db import get_db, get_state, immediate, set_state
from .integrations.onec import OneCError, get_adapter
from .utils import iso, parse_iso, utcnow

STOCK_LOCK = threading.Lock()
EXPORT_LOCK = threading.Lock()


def _log(db, kind: str, status: str, message: str, items_count: int = 0, changed_count: int = 0,
         order_id: int | None = None, started_at: str | None = None, finished_at: str | None = None) -> None:
    now = iso()
    db.execute(
        "INSERT INTO sync_log(kind, status, message, items_count, changed_count, order_id, started_at, finished_at) "
        "VALUES(?,?,?,?,?,?,?,?)",
        (kind, status, message[:1000], items_count, changed_count, order_id, started_at or now, finished_at or now),
    )


# ---------------------------------------------------------------------------
# Синхронизация остатков
# ---------------------------------------------------------------------------

def stock_sync_due() -> bool:
    db = get_db()
    cfg = current_app.config
    interval = int(cfg.get("ONEC_STOCK_SYNC_INTERVAL_SECONDS", 3600))
    last_success = parse_iso(get_state(db, "stock_last_sync"))
    last_attempt = parse_iso(get_state(db, "stock_last_attempt"))
    # После ошибки не долбим 1С чаще интервала: ориентируемся на более позднюю из дат.
    markers = [d for d in (last_success, last_attempt) if d is not None]
    if not markers:
        return True
    return (utcnow() - max(markers)).total_seconds() >= interval


def run_stock_sync(trigger: str = "manual", blocking: bool = True) -> dict:
    """Загружает полный срез остатков из 1С и обновляет таблицу stock.

    Возвращает {'ok': bool, 'message': str, ...}. Исключения наружу не пробрасываются:
    ошибка фиксируется в sync_log и sync_state, прежние остатки сохраняются.
    """
    if not STOCK_LOCK.acquire(blocking=blocking):
        return {"ok": False, "skipped": True, "message": "Синхронизация уже выполняется"}
    try:
        db = get_db()
        cfg = current_app.config
        started = utcnow()
        started_iso = iso(started)
        set_state(db, "stock_last_attempt", started_iso)
        try:
            records = get_adapter(cfg).fetch_stock()
            if not isinstance(records, list) or not records:
                raise OneCError("1С вернула пустой список остатков — синхронизация отменена")
            with immediate(db):
                existing = {
                    r["sku"]: (r["id"], int(r["qty"]))
                    for r in db.execute(
                        "SELECT p.id, p.sku, COALESCE(s.qty, 0) AS qty FROM products p "
                        "LEFT JOIN stock s ON s.product_id = p.id"
                    )
                }
                ts = iso(utcnow())
                changed = 0
                updated = 0
                seen: set[str] = set()
                for rec in records:
                    sku = str(rec.get("sku") or "").strip()
                    if not sku or sku in seen or sku not in existing:
                        continue
                    seen.add(sku)
                    try:
                        qty = max(0, int(rec.get("quantity", 0)))
                    except (TypeError, ValueError):
                        continue
                    product_id, old_qty = existing[sku]
                    if old_qty != qty:
                        changed += 1
                    updated += 1
                    db.execute(
                        "INSERT INTO stock(product_id, qty, updated_at) VALUES(?,?,?) "
                        "ON CONFLICT(product_id) DO UPDATE SET qty = excluded.qty, updated_at = excluded.updated_at",
                        (product_id, qty, ts),
                    )
                if updated == 0:
                    raise OneCError("Ни одна позиция из ответа 1С не найдена в каталоге портала")
            finished = utcnow()
            finished_iso = iso(finished)
            message = f"Остатки обновлены: {updated} позиций, изменено {changed}"
            _log(db, "stock", "success", message, items_count=updated, changed_count=changed,
                 started_at=started_iso, finished_at=finished_iso)
            set_state(db, "stock_last_sync", finished_iso)
            set_state(db, "stock_last_status", "success")
            set_state(db, "stock_last_error", "")
            set_state(db, "stock_last_count", updated)
            set_state(db, "stock_last_changed", changed)
            set_state(db, "stock_last_trigger", trigger)
            return {"ok": True, "message": message, "updated": updated, "changed": changed,
                    "synced_at": finished_iso, "trigger": trigger}
        except Exception as exc:  # noqa: BLE001 — ошибка 1С не должна ронять портал
            finished = utcnow()
            finished_iso = iso(finished)
            error = str(exc) or "Неизвестная ошибка синхронизации"
            current_app.logger.warning("Синхронизация остатков с 1С не удалась: %s", error)
            try:
                _log(db, "stock", "error", f"Ошибка синхронизации остатков: {error}",
                     started_at=started_iso, finished_at=finished_iso)
                set_state(db, "stock_last_status", "error")
                set_state(db, "stock_last_error", error[:500])
                set_state(db, "stock_last_trigger", trigger)
            except Exception:  # noqa: BLE001
                current_app.logger.exception("Не удалось записать ошибку синхронизации в журнал")
            return {"ok": False, "message": error, "error": error, "trigger": trigger}
    finally:
        STOCK_LOCK.release()


# ---------------------------------------------------------------------------
# Экспорт заказов в 1С
# ---------------------------------------------------------------------------

def export_order(order_id: int, manual: bool = False) -> dict:
    """Передаёт заказ в 1С. При ошибке помечает failed и планирует повтор.

    Возвращает {'ok': bool, 'message': str, ...}; не бросает исключений, связанных с 1С.
    """
    db = get_db()
    cfg = current_app.config
    max_attempts = int(cfg.get("ONEC_MAX_EXPORT_ATTEMPTS", 8))
    order = db.execute(
        "SELECT id, order_number, export_status, export_attempts, export_next_at FROM orders WHERE id = ?",
        (order_id,),
    ).fetchone()
    if not order:
        return {"ok": False, "skipped": True, "message": "Заказ не найден"}
    if order["export_status"] == "sent":
        return {"ok": True, "already": True, "message": "Заказ уже передан в 1С:УТ"}
    if not manual and int(order["export_attempts"]) >= max_attempts:
        return {"ok": False, "skipped": True, "message": "Исчерпан лимит автоматических попыток"}

    with EXPORT_LOCK:
        # Повторная проверка после получения блокировки — заказ мог быть отправлен параллельно
        order = db.execute(
            "SELECT id, order_number, export_status, export_attempts, export_next_at FROM orders WHERE id = ?",
            (order_id,),
        ).fetchone()
        if not order:
            return {"ok": False, "skipped": True, "message": "Заказ не найден"}
        if order["export_status"] == "sent":
            return {"ok": True, "already": True, "message": "Заказ уже передан в 1С:УТ"}
        if not manual:
            next_at = parse_iso(order["export_next_at"])
            if next_at and next_at > utcnow():
                return {"ok": False, "skipped": True, "message": "Повторная попытка ещё не наступила"}

        order_number = order["order_number"]
        # Увеличиваем счётчик попыток заранее, чтобы он был точен при сбое
        db.execute(
            "UPDATE orders SET export_attempts = export_attempts + 1, updated_at = ? WHERE id = ?",
            (iso(), order_id),
        )
        attempts = int(db.execute("SELECT export_attempts FROM orders WHERE id = ?", (order_id,)).fetchone()["export_attempts"])
        started_iso = iso()
        try:
            payload = orders_service.order_payload_for_1c(db, order_id)
            result = get_adapter(cfg).create_order(payload)
            onec_order_id = str(result.get("orderId") or "").strip()
            onec_number = str(result.get("number") or onec_order_id).strip()
            if not onec_order_id:
                raise OneCError("1С не вернула идентификатор заказа")
            finished = utcnow()
            finished_iso = iso(finished)
            db.execute(
                "UPDATE orders SET export_status = 'sent', onec_order_id = ?, onec_number = ?, exported_at = ?, "
                "export_error = NULL, export_next_at = NULL, updated_at = ? WHERE id = ?",
                (onec_order_id, onec_number, finished_iso, finished_iso, order_id),
            )
            message = f"Заказ {order_number} передан в 1С:УТ, номер {onec_number}"
            _log(db, "order_export", "success", message, items_count=1, order_id=order_id,
                 started_at=started_iso, finished_at=finished_iso)
            return {"ok": True, "already": False, "message": message, "onec_number": onec_number,
                    "onec_order_id": onec_order_id}
        except Exception as exc:  # noqa: BLE001
            finished = utcnow()
            finished_iso = iso(finished)
            error = (str(exc) or "Неизвестная ошибка обмена с 1С")[:500]
            delay_seconds = min(900, 30 * (2 ** min(attempts - 1, 5)))
            next_attempt = iso(finished + timedelta(seconds=delay_seconds))
            db.execute(
                "UPDATE orders SET export_status = 'failed', export_error = ?, export_next_at = ?, updated_at = ? "
                "WHERE id = ?",
                (error, next_attempt, finished_iso, order_id),
            )
            _log(db, "order_export", "error", f"Заказ {order_number} не передан в 1С: {error}",
                 order_id=order_id, started_at=started_iso, finished_at=finished_iso)
            current_app.logger.warning("Не удалось передать заказ %s в 1С: %s", order_number, error)
            return {"ok": False, "message": f"Не удалось передать заказ в 1С: {error}", "error": error,
                    "attempts": attempts}


def process_export_queue() -> dict:
    """Обрабатывает очередь: pending и failed, у которых ещё есть попытки и подошло время."""
    db = get_db()
    cfg = current_app.config
    max_attempts = int(cfg.get("ONEC_MAX_EXPORT_ATTEMPTS", 8))
    now = iso(utcnow())
    rows = db.execute(
        "SELECT id FROM orders WHERE export_status IN ('pending', 'failed') AND export_attempts < ? "
        "AND (export_next_at IS NULL OR export_next_at <= ?) ORDER BY created_at LIMIT 20",
        (max_attempts, now),
    ).fetchall()
    attempted = succeeded = failed = 0
    for row in rows:
        result = export_order(row["id"], manual=False)
        if result.get("skipped"):
            continue
        attempted += 1
        if result.get("ok"):
            succeeded += 1
        else:
            failed += 1
    return {"attempted": attempted, "succeeded": succeeded, "failed": failed}


# ---------------------------------------------------------------------------
# Фоновый планировщик
# ---------------------------------------------------------------------------

def start_scheduler(app):
    """Запускает демон-поток: проверка расписания синхронизации и очередь экспорта."""
    if not app.config.get("SCHEDULER_ENABLED", True):
        return None
    if app.extensions.get("sync_scheduler"):
        return app.extensions["sync_scheduler"]
    stop_event = threading.Event()
    worker_interval = max(5, int(app.config.get("ONEC_WORKER_INTERVAL_SECONDS", 30)))

    def loop():
        delay = 2.0
        while not stop_event.wait(delay):
            delay = worker_interval
            try:
                with app.app_context():
                    if stock_sync_due():
                        run_stock_sync(trigger="schedule", blocking=False)
                    process_export_queue()
            except Exception:  # noqa: BLE001
                app.logger.exception("Ошибка в фоновом планировщике")

    thread = threading.Thread(target=loop, name="portal-sync-scheduler", daemon=True)
    thread.start()
    handle = {"thread": thread, "stop_event": stop_event}
    app.extensions["sync_scheduler"] = handle
    return handle


def stop_scheduler(app) -> None:
    handle = app.extensions.pop("sync_scheduler", None)
    if handle:
        handle["stop_event"].set()
        handle["thread"].join(timeout=3)
