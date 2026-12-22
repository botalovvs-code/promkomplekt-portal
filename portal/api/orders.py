"""Заказы клиента: оформление, история, повтор, счёт PDF."""
from __future__ import annotations

import io
import math

from flask import Blueprint, current_app, g, jsonify, request, send_file

from .. import invoice, orders as orders_service
from ..auth import client_required, login_required
from ..db import get_db, immediate
from ..pricing import get_company_pricing
from ..utils import ApiError, iso, utcnow
from .cart import build_cart_payload

bp = Blueprint("orders", __name__, url_prefix="/api")

GROUP_FILTERS = {
    "all": "1 = 1",
    "active": "status NOT IN ('delivered', 'cancelled')",
    "delivered": "status = 'delivered'",
    "cancelled": "status = 'cancelled'",
}


@bp.post("/orders")
@client_required
def create_order():
    order = orders_service.create_order(g.user, request.get_json(silent=True) or {})
    return jsonify({"order": order}), 201


@bp.get("/orders")
@client_required
def list_orders():
    db = get_db()
    group = str(request.args.get("group") or "all").strip()
    if group not in GROUP_FILTERS:
        group = "all"
    try:
        page = max(1, int(request.args.get("page", 1)))
    except (TypeError, ValueError):
        page = 1
    per_page = 8
    company_id = g.user["company_id"]

    counts_row = db.execute(
        "SELECT COUNT(*) AS total, "
        "SUM(CASE WHEN status NOT IN ('delivered', 'cancelled') THEN 1 ELSE 0 END) AS active, "
        "SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS delivered, "
        "SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled "
        "FROM orders WHERE company_id = ?",
        (company_id,),
    ).fetchone()
    total = int(db.execute(
        f"SELECT COUNT(*) AS c FROM orders WHERE company_id = ? AND {GROUP_FILTERS[group]}", (company_id,)
    ).fetchone()["c"])
    pages = max(1, math.ceil(total / per_page)) if total else 1
    page = min(page, pages)
    offset = (page - 1) * per_page
    rows = db.execute(
        f"SELECT id, order_number, status, created_at, total_amount, delivery_method, subtotal, delivery_cost "
        f"FROM orders WHERE company_id = ? AND {GROUP_FILTERS[group]} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",
        (company_id, per_page, offset),
    ).fetchall()

    orders = []
    order_ids = [r["id"] for r in rows]
    previews: dict[int, list] = {oid: [] for oid in order_ids}
    stats: dict[int, dict] = {oid: {"count": 0, "units": 0} for oid in order_ids}
    if order_ids:
        placeholders = ",".join("?" for _ in order_ids)
        for it in db.execute(
            f"SELECT order_id, name, qty, unit FROM order_items WHERE order_id IN ({placeholders}) ORDER BY id",
            order_ids,
        ):
            oid = it["order_id"]
            stats[oid]["count"] += 1
            stats[oid]["units"] += int(it["qty"])
            if len(previews[oid]) < 3:
                previews[oid].append({"name": it["name"], "qty": it["qty"], "unit": it["unit"]})

    for r in rows:
        orders.append({
            "id": r["id"], "order_number": r["order_number"], "status": r["status"],
            "status_label": orders_service.status_label(r["status"]), "created_at": r["created_at"],
            "total_amount": r["total_amount"], "subtotal": r["subtotal"], "delivery_cost": r["delivery_cost"],
            "delivery_method": r["delivery_method"],
            "delivery_label": orders_service.DELIVERY_META.get(r["delivery_method"], r["delivery_method"]),
            "items_count": stats[r["id"]]["count"], "total_units": stats[r["id"]]["units"],
            "preview_items": previews[r["id"]],
        })

    return jsonify({
        "orders": orders,
        "counts": {
            "all": int(counts_row["total"] or 0), "active": int(counts_row["active"] or 0),
            "delivered": int(counts_row["delivered"] or 0), "cancelled": int(counts_row["cancelled"] or 0),
        },
        "group": group, "page": page, "pages": pages, "per_page": per_page, "total": total,
    })


@bp.get("/orders/<int:order_id>")
@client_required
def get_order(order_id: int):
    db = get_db()
    row = orders_service.get_accessible_order(db, order_id, g.user)
    return jsonify({"order": orders_service.get_order_detail(db, order_id, g.user, order_row=row)})


@bp.post("/orders/<int:order_id>/reorder")
@client_required
def reorder(order_id: int):
    db = get_db()
    company = get_company_pricing(db, g.user["company_id"])
    orders_service.get_accessible_order(db, order_id, g.user)
    rows = db.execute(
        "SELECT oi.product_id, oi.qty, oi.name, p.is_active, p.min_qty FROM order_items oi "
        "JOIN products p ON p.id = oi.product_id WHERE oi.order_id = ? ORDER BY oi.id",
        (order_id,),
    ).fetchall()
    now = iso(utcnow())
    added = 0
    skipped: list[str] = []
    with immediate(db):
        for row in rows:
            if not row["is_active"]:
                skipped.append(row["name"])
                continue
            qty = max(int(row["qty"]), int(row["min_qty"] or 1))
            db.execute(
                "INSERT INTO cart_items(user_id, product_id, qty, added_at, updated_at) VALUES(?,?,?,?,?) "
                "ON CONFLICT(user_id, product_id) DO UPDATE SET "
                "qty = MIN(99999, cart_items.qty + excluded.qty), updated_at = excluded.updated_at",
                (g.user["id"], row["product_id"], qty, now, now),
            )
            added += 1
    cart = build_cart_payload(db, g.user["id"], company)
    return jsonify({"added": added, "skipped": skipped, "cart": cart})


@bp.get("/orders/<int:order_id>/invoice.pdf")
@login_required
def invoice_pdf(order_id: int):
    db = get_db()
    row = orders_service.get_accessible_order(db, order_id, g.user)
    detail = orders_service.get_order_detail(db, order_id, g.user, order_row=row)
    cfg = current_app.config
    try:
        pdf = invoice.build_invoice_pdf(detail, cfg["SELLER"], vat_rate=float(cfg.get("VAT_RATE", 20.0)))
    except Exception as exc:  # noqa: BLE001
        current_app.logger.exception("Ошибка генерации счёта: %s", exc)
        raise ApiError("Не удалось сформировать счёт. Попробуйте позже.", 500, "invoice_error")
    return send_file(
        io.BytesIO(pdf), mimetype="application/pdf", as_attachment=True,
        download_name=f"invoice-{row['order_number']}.pdf", max_age=0,
    )
