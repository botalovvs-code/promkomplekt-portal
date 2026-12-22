"""Профиль клиента: реквизиты, условия работы, персональный менеджер."""
from __future__ import annotations

from flask import Blueprint, g, jsonify

from ..auth import client_required
from ..db import get_db
from ..orders import status_label
from ..pricing import get_company_pricing, get_manager
from ..utils import ApiError

bp = Blueprint("profile", __name__, url_prefix="/api")


@bp.get("/profile")
@client_required
def profile():
    db = get_db()
    company = get_company_pricing(db, g.user["company_id"])
    if not company or not company["is_active"]:
        raise ApiError("Доступ компании приостановлен", 403, "company_inactive")
    stats = db.execute(
        "SELECT COUNT(*) AS orders_total, "
        "SUM(CASE WHEN status NOT IN ('delivered', 'cancelled') THEN 1 ELSE 0 END) AS orders_active, "
        "SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS orders_delivered, "
        "SUM(CASE WHEN status != 'cancelled' THEN total_amount ELSE 0 END) AS total_spent, "
        "MAX(created_at) AS last_order_at FROM orders WHERE company_id = ?",
        (company["id"],),
    ).fetchone()
    last_order = db.execute(
        "SELECT id, order_number, status, created_at FROM orders WHERE company_id = ? "
        "ORDER BY created_at DESC, id DESC LIMIT 1",
        (company["id"],),
    ).fetchone()
    return jsonify({"profile": {
        "user": {
            "id": g.user["id"], "email": g.user["email"], "full_name": g.user["full_name"],
            "phone": g.user["phone"], "position": g.user["position"],
        },
        "company": {
            "id": company["id"], "name": company["name"], "inn": company["inn"], "kpp": company["kpp"],
            "ogrn": company["ogrn"], "legal_address": company["legal_address"],
            "delivery_address": company["delivery_address"], "phone": company["phone"], "email": company["email"],
            "contact_person": company["contact_person"], "created_at": company["created_at"],
            "onec_id": company["onec_id"],
        },
        "price_list": {
            "id": company["price_list_id"], "name": company["price_list_name"],
            "description": company["price_list_description"], "discount_percent": company["discount_percent"],
        },
        "manager": get_manager(db, company["manager_id"], company["id"]),
        "stats": {
            "orders_total": int(stats["orders_total"] or 0),
            "orders_active": int(stats["orders_active"] or 0),
            "orders_delivered": int(stats["orders_delivered"] or 0),
            "total_spent": float(stats["total_spent"] or 0),
            "last_order_at": stats["last_order_at"],
        },
        "last_order": {
            "id": last_order["id"], "order_number": last_order["order_number"],
            "status": last_order["status"], "status_label": status_label(last_order["status"]),
            "created_at": last_order["created_at"],
        } if last_order else None,
    }})
