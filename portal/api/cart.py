"""Корзина клиента: серверное хранение, пересчёт персональных цен и остатков."""
from __future__ import annotations

from flask import Blueprint, current_app, g, jsonify, request

from ..auth import client_required
from ..db import get_db, immediate
from ..pricing import effective_price, get_company_pricing
from ..utils import ApiError, iso, money, money_sum, round_qty, utcnow

bp = Blueprint("cart", __name__, url_prefix="/api/cart")

MAX_QTY = 99999


def _company(db):
    company = get_company_pricing(db, g.user["company_id"])
    if not company or not company["is_active"]:
        raise ApiError("Доступ компании приостановлен", 403, "company_inactive")
    return company


def build_cart_payload(db, user_id: int, company=None) -> dict:
    company = company or get_company_pricing(db, g.user["company_id"])
    discount = float(company["discount_percent"])
    rows = db.execute(
        "SELECT ci.qty, ci.added_at, p.id AS product_id, p.sku, p.name, p.brand, p.unit, p.pack_qty, "
        "COALESCE(pli.price, p.base_price) AS list_price, COALESCE(s.qty, 0) AS stock_qty, c.icon AS category_icon "
        "FROM cart_items ci JOIN products p ON p.id = ci.product_id JOIN categories c ON c.id = p.category_id "
        "LEFT JOIN price_list_items pli ON pli.product_id = p.id AND pli.price_list_id = ? "
        "LEFT JOIN stock s ON s.product_id = p.id "
        "WHERE ci.user_id = ? AND p.is_active = 1 ORDER BY ci.added_at, p.id",
        (company["price_list_id"], user_id),
    ).fetchall()

    items = []
    line_totals = []
    units = 0
    for row in rows:
        qty = int(row["qty"])
        list_price = money(row["list_price"])
        price = effective_price(list_price, discount)
        line_total = money(price * qty)
        line_totals.append(line_total)
        units += qty
        stock_qty = int(row["stock_qty"] or 0)
        if stock_qty <= 0:
            stock_status = "out"
        elif stock_qty <= 20:
            stock_status = "low"
        else:
            stock_status = "in_stock"
        items.append({
            "product_id": row["product_id"], "sku": row["sku"], "name": row["name"], "brand": row["brand"],
            "unit": row["unit"], "pack_qty": row["pack_qty"], "qty": qty, "price": price, "list_price": list_price,
            "discount_percent": discount, "line_total": line_total, "stock_qty": stock_qty,
            "stock_status": stock_status, "category_icon": row["category_icon"],
        })

    subtotal = money_sum(line_totals)
    cfg = current_app.config
    fee = money(cfg.get("DELIVERY_FEE", 950.0))
    free_from = money(cfg.get("DELIVERY_FREE_FROM", 30000.0))
    vat_rate = float(cfg.get("VAT_RATE", 20.0))
    return {
        "items": items,
        "positions": len(items),
        "units": units,
        "subtotal": subtotal,
        "vat_included": money(subtotal * vat_rate / (100.0 + vat_rate)),
        "vat_rate": vat_rate,
        "price_list_name": company["price_list_name"],
        "discount_percent": discount,
        "delivery": {
            "fee": fee,
            "free_from": free_from,
            "threshold_left": max(0.0, money(free_from - subtotal)),
        },
        "pickup_address": cfg["SELLER"]["warehouse_address"],
    }


def _parse_qty(value) -> int:
    try:
        qty = round_qty(value)
    except ValueError as exc:
        raise ApiError(str(exc), 400, "validation_error", {"qty": "Введите целое количество"})
    if qty is None:
        raise ApiError("Укажите количество", 400, "validation_error", {"qty": "Обязательное поле"})
    if qty < 0 or qty > MAX_QTY:
        raise ApiError(f"Количество должно быть от 1 до {MAX_QTY}", 400, "validation_error", {"qty": "Недопустимое количество"})
    return qty


@bp.get("")
@client_required
def get_cart():
    db = get_db()
    return jsonify(build_cart_payload(db, g.user["id"], _company(db)))


@bp.post("/items")
@client_required
def add_item():
    data = request.get_json(silent=True) or {}
    try:
        product_id = int(data.get("product_id"))
    except (TypeError, ValueError):
        raise ApiError("Не указан товар", 400, "validation_error")
    qty = _parse_qty(data.get("qty", 1))
    if qty < 1:
        raise ApiError("Количество должно быть не меньше 1", 400, "validation_error", {"qty": "Минимум 1"})
    db = get_db()
    company = _company(db)
    product = db.execute("SELECT id FROM products WHERE id = ? AND is_active = 1", (product_id,)).fetchone()
    if not product:
        raise ApiError("Товар не найден или снят с продажи", 404, "not_found")
    now = iso(utcnow())
    with immediate(db):
        db.execute(
            "INSERT INTO cart_items(user_id, product_id, qty, added_at, updated_at) VALUES(?,?,?,?,?) "
            "ON CONFLICT(user_id, product_id) DO UPDATE SET "
            "qty = MIN(?, cart_items.qty + excluded.qty), updated_at = excluded.updated_at",
            (g.user["id"], product_id, min(qty, MAX_QTY), now, now, MAX_QTY),
        )
    return jsonify(build_cart_payload(db, g.user["id"], company))


@bp.patch("/items/<int:product_id>")
@client_required
def update_item(product_id: int):
    data = request.get_json(silent=True) or {}
    qty = _parse_qty(data.get("qty"))
    db = get_db()
    company = _company(db)
    now = iso(utcnow())
    with immediate(db):
        if qty == 0:
            db.execute("DELETE FROM cart_items WHERE user_id = ? AND product_id = ?", (g.user["id"], product_id))
        else:
            product = db.execute("SELECT id FROM products WHERE id = ? AND is_active = 1", (product_id,)).fetchone()
            if not product:
                raise ApiError("Товар не найден или снят с продажи", 404, "not_found")
            db.execute(
                "INSERT INTO cart_items(user_id, product_id, qty, added_at, updated_at) VALUES(?,?,?,?,?) "
                "ON CONFLICT(user_id, product_id) DO UPDATE SET qty = excluded.qty, updated_at = excluded.updated_at",
                (g.user["id"], product_id, qty, now, now),
            )
    return jsonify(build_cart_payload(db, g.user["id"], company))


@bp.delete("/items/<int:product_id>")
@client_required
def delete_item(product_id: int):
    db = get_db()
    company = _company(db)
    db.execute("DELETE FROM cart_items WHERE user_id = ? AND product_id = ?", (g.user["id"], product_id))
    return jsonify(build_cart_payload(db, g.user["id"], company))


@bp.delete("")
@client_required
def clear_cart():
    db = get_db()
    company = _company(db)
    db.execute("DELETE FROM cart_items WHERE user_id = ?", (g.user["id"],))
    return jsonify(build_cart_payload(db, g.user["id"], company))
