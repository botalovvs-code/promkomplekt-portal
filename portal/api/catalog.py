"""Каталог: фильтры, поиск, список товаров с персональными ценами и остатками."""
from __future__ import annotations

import json
import math

from flask import Blueprint, current_app, g, jsonify, request

from ..auth import client_required
from ..db import get_db, get_state
from ..pricing import effective_price, get_company_pricing, get_manager
from ..utils import ApiError, money, normalize_text

bp = Blueprint("catalog", __name__, url_prefix="/api/catalog")

SORTS = {"popular", "name", "price_asc", "price_desc", "stock_desc"}


def _client_company(db):
    company = get_company_pricing(db, g.user["company_id"])
    if not company or not company["is_active"]:
        raise ApiError("Доступ компании приостановлен", 403, "company_inactive")
    return company


def _stock_status(qty: int) -> str:
    if qty <= 0:
        return "out"
    if qty <= 20:
        return "low"
    return "in_stock"


def _int_arg(value, default: int) -> int:
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return default


def _float_arg(value, label: str):
    if value is None or str(value).strip() == "":
        return None
    try:
        number = float(str(value).replace(",", ".").strip())
    except ValueError:
        raise ApiError(f"Некорректное значение поля «{label}»", 400, "validation_error")
    if number < 0 or number > 1_000_000_000:
        raise ApiError(f"Некорректное значение поля «{label}»", 400, "validation_error")
    return number


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _last_stock_update(db) -> str | None:
    state = get_state(db, "stock_last_sync")
    if state:
        return state
    row = db.execute("SELECT MAX(updated_at) AS m FROM stock").fetchone()
    return row["m"] if row else None


def _serialize_product(row, discount: float) -> dict:
    qty = int(row["stock_qty"] or 0)
    list_price = money(row["list_price"])
    try:
        specs = json.loads(row["specs"] or "{}")
    except (TypeError, ValueError):
        specs = {}
    return {
        "id": row["id"],
        "sku": row["sku"],
        "name": row["name"],
        "category": {
            "id": row["category_id"], "name": row["category_name"],
            "slug": row["category_slug"], "icon": row["category_icon"],
        },
        "brand": row["brand"],
        "unit": row["unit"],
        "pack_qty": row["pack_qty"],
        "min_qty": row["min_qty"],
        "price": effective_price(list_price, discount),
        "list_price": list_price,
        "discount_percent": discount,
        "stock_qty": qty,
        "stock_status": _stock_status(qty),
        "in_cart": int(row["in_cart"] or 0),
        "description": row["description"],
        "specs": specs,
        "popularity": row["popularity"],
    }


@bp.get("/filters")
@client_required
def filters():
    db = get_db()
    company = _client_company(db)
    discount = float(company["discount_percent"])

    categories = [dict(r) for r in db.execute(
        "SELECT c.id, c.name, c.slug, c.icon, c.description, COUNT(p.id) AS count "
        "FROM categories c LEFT JOIN products p ON p.category_id = c.id AND p.is_active = 1 "
        "GROUP BY c.id ORDER BY c.sort_order, c.id"
    )]
    brands = [dict(r) for r in db.execute(
        "SELECT brand AS name, COUNT(*) AS count FROM products WHERE is_active = 1 "
        "GROUP BY brand ORDER BY brand COLLATE NOCASE"
    )]
    stock_row = db.execute(
        "SELECT COUNT(*) AS total, SUM(CASE WHEN qty <= 0 THEN 1 ELSE 0 END) AS out_of_stock, "
        "SUM(CASE WHEN qty > 0 AND qty <= 20 THEN 1 ELSE 0 END) AS low_stock, "
        "SUM(CASE WHEN qty > 20 THEN 1 ELSE 0 END) AS in_stock FROM stock"
    ).fetchone()
    bounds = db.execute(
        "SELECT MIN(ROUND(COALESCE(pli.price, p.base_price) * (1 - ? / 100.0), 2)) AS min_price, "
        "MAX(ROUND(COALESCE(pli.price, p.base_price) * (1 - ? / 100.0), 2)) AS max_price "
        "FROM products p LEFT JOIN price_list_items pli ON pli.product_id = p.id AND pli.price_list_id = ? "
        "WHERE p.is_active = 1",
        (discount, discount, company["price_list_id"]),
    ).fetchone()

    return jsonify({
        "categories": categories,
        "brands": brands,
        "total_products": int(stock_row["total"] or 0),
        "stock": {
            "total": int(stock_row["total"] or 0),
            "in_stock": int(stock_row["in_stock"] or 0),
            "low_stock": int(stock_row["low_stock"] or 0),
            "out_of_stock": int(stock_row["out_of_stock"] or 0),
            "updated_at": _last_stock_update(db),
        },
        "price_range": {
            "min": math.floor(float(bounds["min_price"] or 0)),
            "max": math.ceil(float(bounds["max_price"] or 0)),
        },
        "company": {"name": company["name"]},
        "price_list": {
            "id": company["price_list_id"], "name": company["price_list_name"],
            "discount_percent": discount,
        },
        "manager": get_manager(db, company["manager_id"], company["id"]),
        "stock_sync_interval_minutes": max(1, int(current_app.config.get("ONEC_STOCK_SYNC_INTERVAL_SECONDS", 3600)) // 60),
    })


@bp.get("/products")
@client_required
def products():
    db = get_db()
    company = _client_company(db)
    discount = float(company["discount_percent"])
    args = request.args

    q_raw = str(args.get("q") or "").strip()[:120]
    query = normalize_text(q_raw)
    category_slug = str(args.get("category") or "").strip()[:80]
    brands = [b.strip() for b in str(args.get("brands") or "").split(",") if b.strip()][:40]
    availability = str(args.get("availability") or "").strip()
    if availability not in ("", "in_stock", "out_of_stock"):
        availability = ""
    sort = str(args.get("sort") or "popular").strip()
    if sort not in SORTS:
        sort = "popular"
    page = max(1, _int_arg(args.get("page"), 1))
    per_page = _int_arg(args.get("per_page"), 24)
    per_page = min(48, max(8, per_page))
    min_price = _float_arg(args.get("min_price"), "Цена от")
    max_price = _float_arg(args.get("max_price"), "Цена до")
    if min_price is not None and max_price is not None and min_price > max_price:
        min_price, max_price = max_price, min_price

    price_expr = "ROUND((COALESCE(pli.price, p.base_price)) * (1 - ? / 100.0), 2)"
    base_from = (
        "FROM products p JOIN categories c ON c.id = p.category_id JOIN stock s ON s.product_id = p.id "
        "LEFT JOIN price_list_items pli ON pli.product_id = p.id AND pli.price_list_id = ? "
    )
    where = ["p.is_active = 1"]
    where_params: list = []
    if category_slug:
        where.append("c.slug = ?")
        where_params.append(category_slug)
    if brands:
        where.append("p.brand IN (%s)" % ",".join("?" for _ in brands))
        where_params.extend(brands)
    if availability == "in_stock":
        where.append("s.qty > 0")
    elif availability == "out_of_stock":
        where.append("s.qty = 0")
    for token in query.split()[:6]:
        where.append("p.search_text LIKE ? ESCAPE '\\'")
        where_params.append(f"%{_escape_like(token)}%")
    if min_price is not None:
        where.append(f"{price_expr} >= ?")
        where_params.extend([discount, min_price])
    if max_price is not None:
        where.append(f"{price_expr} <= ?")
        where_params.extend([discount, max_price])
    where_sql = " WHERE " + " AND ".join(where)

    base_params = [company["price_list_id"]] + where_params
    total = int(db.execute(f"SELECT COUNT(*) AS c {base_from}{where_sql}", base_params).fetchone()["c"])
    pages = max(1, math.ceil(total / per_page)) if total else 1
    page = min(page, pages)
    offset = (page - 1) * per_page

    order_map = {
        "popular": ("p.popularity DESC, p.id ASC", []),
        "name": ("p.name COLLATE NOCASE ASC, p.id ASC", []),
        "price_asc": (f"{price_expr} ASC, p.name COLLATE NOCASE ASC", [discount]),
        "price_desc": (f"{price_expr} DESC, p.name COLLATE NOCASE ASC", [discount]),
        "stock_desc": ("s.qty DESC, p.popularity DESC, p.id ASC", []),
    }
    order_sql, order_params = order_map[sort]

    select_sql = (
        "SELECT p.id, p.sku, p.name, p.brand, p.unit, p.pack_qty, p.min_qty, p.description, p.specs, p.popularity, "
        "c.id AS category_id, c.name AS category_name, c.slug AS category_slug, c.icon AS category_icon, "
        "s.qty AS stock_qty, COALESCE(pli.price, p.base_price) AS list_price, COALESCE(ci.qty, 0) AS in_cart "
        + base_from
        + "LEFT JOIN cart_items ci ON ci.product_id = p.id AND ci.user_id = ? "
        + where_sql
        + f" ORDER BY {order_sql} LIMIT ? OFFSET ?"
    )
    params = [company["price_list_id"], g.user["id"]] + where_params + order_params + [per_page, offset]
    rows = db.execute(select_sql, params).fetchall()
    items = [_serialize_product(r, discount) for r in rows]

    return jsonify({
        "items": items,
        "total": total,
        "page": page,
        "pages": pages,
        "per_page": per_page,
        "stock_updated_at": _last_stock_update(db),
    })


@bp.get("/products/<int:product_id>")
@client_required
def product_detail(product_id: int):
    db = get_db()
    company = _client_company(db)
    discount = float(company["discount_percent"])
    row = db.execute(
        "SELECT p.id, p.sku, p.name, p.brand, p.unit, p.pack_qty, p.min_qty, p.description, p.specs, p.popularity, "
        "c.id AS category_id, c.name AS category_name, c.slug AS category_slug, c.icon AS category_icon, "
        "s.qty AS stock_qty, COALESCE(pli.price, p.base_price) AS list_price, COALESCE(ci.qty, 0) AS in_cart "
        "FROM products p JOIN categories c ON c.id = p.category_id JOIN stock s ON s.product_id = p.id "
        "LEFT JOIN price_list_items pli ON pli.product_id = p.id AND pli.price_list_id = ? "
        "LEFT JOIN cart_items ci ON ci.product_id = p.id AND ci.user_id = ? "
        "WHERE p.id = ? AND p.is_active = 1",
        (company["price_list_id"], g.user["id"], product_id),
    ).fetchone()
    if not row:
        raise ApiError("Товар не найден", 404, "not_found")
    return jsonify({"product": _serialize_product(row, discount)})
