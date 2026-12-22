"""Входящий webhook от 1С:УТ: смена статуса заказа."""
from __future__ import annotations

import hmac

from flask import Blueprint, current_app, jsonify, request

from .. import orders as orders_service
from ..db import get_db
from ..utils import ApiError

bp = Blueprint("onec_webhook", __name__, url_prefix="/api/integrations/onec")


@bp.post("/status")
def status_webhook():
    secret = current_app.config.get("ONEC_WEBHOOK_SECRET") or ""
    if not secret:
        raise ApiError("Приём статусов из 1С не настроен (не задан ONEC_WEBHOOK_SECRET)", 503, "webhook_disabled")
    provided = request.headers.get("X-1C-Token", "")
    if not provided or not hmac.compare_digest(secret.encode("utf-8"), provided.encode("utf-8")):
        raise ApiError("Неверный токен webhook", 401, "unauthorized")

    data = request.get_json(silent=True) or {}
    status = str(data.get("status") or "").strip()
    if status not in orders_service.STATUS_META:
        raise ApiError("Неизвестный статус заказа", 400, "validation_error", {"status": "Недопустимый статус"})
    order_number = str(data.get("orderNumber") or data.get("externalOrderId") or "").strip()
    onec_order_id = str(data.get("onecOrderId") or data.get("orderId") or "").strip()
    if not order_number and not onec_order_id:
        raise ApiError("Укажите orderNumber или onecOrderId", 400, "validation_error")
    comment = str(data.get("comment") or "").strip()[:500]

    db = get_db()
    order = None
    if order_number:
        order = db.execute("SELECT id, order_number FROM orders WHERE order_number = ?", (order_number,)).fetchone()
    if not order and onec_order_id:
        order = db.execute("SELECT id, order_number FROM orders WHERE onec_order_id = ?", (onec_order_id,)).fetchone()
    if not order:
        raise ApiError("Заказ не найден", 404, "not_found")

    changed = orders_service.change_status(
        order["id"], status, comment or "Статус обновлён в 1С:УТ", source="1c", changed_by=None, strict=False,
    )
    return jsonify({
        "ok": True, "orderNumber": order["order_number"], "status": status,
        "statusLabel": orders_service.status_label(status), "changed": changed,
    })
