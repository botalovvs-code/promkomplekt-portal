"""API для сотрудников: обзор, клиенты, цены, заказы, интеграция с 1С."""
from __future__ import annotations

import math
import re
from datetime import timedelta

from flask import Blueprint, current_app, g, jsonify, request
from werkzeug.security import generate_password_hash

from .. import orders as orders_service
from .. import pricing, sync
from ..auth import (admin_required, allowed_company_ids_clause, is_admin, staff_required)
from ..db import get_db, get_state, immediate
from ..utils import (ApiError, iso, money, normalize_text, parse_iso, require_str, utcnow, validate_email,
                     validate_phone)

bp = Blueprint("admin", __name__, url_prefix="/api/admin")

EXPORT_FILTERS = ("pending", "sent", "failed")


# ---------------------------------------------------------------------------
# Вспомогательные функции
# ---------------------------------------------------------------------------

def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _scope(column: str = "c.manager_id") -> tuple[str, list]:
    return allowed_company_ids_clause(column)


def _get_company_for_staff(db, company_id: int):
    row = db.execute(
        "SELECT c.*, u.full_name AS manager_name, u.email AS manager_email, "
        "pl.name AS price_list_name, pl.price_multiplier, pl.description AS price_list_description "
        "FROM companies c JOIN users u ON u.id = c.manager_id JOIN price_lists pl ON pl.id = c.price_list_id "
        "WHERE c.id = ?",
        (company_id,),
    ).fetchone()
    if not row:
        raise ApiError("Клиент не найден", 404, "not_found")
    if not is_admin() and row["manager_id"] != g.user["id"]:
        raise ApiError("Клиент не найден", 404, "not_found")
    return row


def _int_field(value, label: str, field: str = "id") -> int:
    try:
        number = int(value)
    except (TypeError, ValueError):
        raise ApiError(f"Некорректное значение поля «{label}»", 400, "validation_error", {field: "Некорректное значение"})
    return number


def _validate_inn(value, field: str = "inn") -> str:
    inn = re.sub(r"\s+", "", str(value or ""))
    if not inn:
        raise ApiError("Укажите ИНН", 400, "validation_error", {field: "Обязательное поле"})
    if not re.fullmatch(r"\d{10}(\d{2})?", inn):
        raise ApiError("ИНН должен состоять из 10 или 12 цифр", 400, "validation_error", {field: "10 или 12 цифр"})
    return inn


def _validate_kpp(value) -> str:
    kpp = re.sub(r"\s+", "", str(value or ""))
    if not kpp:
        return ""
    if not re.fullmatch(r"\d{9}", kpp):
        raise ApiError("КПП должен состоять из 9 цифр", 400, "validation_error", {"kpp": "9 цифр"})
    return kpp


def _validate_ogrn(value) -> str:
    ogrn = re.sub(r"\s+", "", str(value or ""))
    if not ogrn:
        return ""
    if not re.fullmatch(r"\d{13}(\d{2})?", ogrn):
        raise ApiError("ОГРН должен состоять из 13 или 15 цифр", 400, "validation_error", {"ogrn": "13 или 15 цифр"})
    return ogrn


def _validate_discount(value) -> float:
    try:
        number = float(str(value).replace(",", "."))
    except (TypeError, ValueError):
        raise ApiError("Укажите скидку числом от 0 до 50%", 400, "validation_error", {"discount_percent": "Число от 0 до 50"})
    if number < 0 or number > 50:
        raise ApiError("Скидка должна быть от 0 до 50%", 400, "validation_error", {"discount_percent": "От 0 до 50%"})
    return round(number, 1)


def _clean_text(data: dict, key: str, max_len: int = 255, required: bool = False, label: str = "") -> str:
    value = str(data.get(key) or "").strip()
    if required and not value:
        raise ApiError(f"Заполните поле «{label or key}»", 400, "validation_error", {key: "Обязательное поле"})
    if len(value) > max_len:
        raise ApiError(f"Поле «{label or key}» слишком длинное (максимум {max_len} символов)", 400, "validation_error", {key: f"Не более {max_len} символов"})
    return value


def _validate_price_list(db, value):
    price_list_id = _int_field(value, "Прайс-лист", "price_list_id")
    row = db.execute("SELECT * FROM price_lists WHERE id = ?", (price_list_id,)).fetchone()
    if not row:
        raise ApiError("Прайс-лист не найден", 400, "validation_error", {"price_list_id": "Выберите прайс-лист"})
    return row


def _validate_manager(db, value):
    manager_id = _int_field(value, "Менеджер", "manager_id")
    row = db.execute(
        "SELECT id, full_name, email, phone, position FROM users "
        "WHERE id = ? AND role IN ('manager', 'admin') AND is_active = 1 AND company_id IS NULL",
        (manager_id,),
    ).fetchone()
    if not row:
        raise ApiError("Выберите активного сотрудника", 400, "validation_error", {"manager_id": "Недопустимый менеджер"})
    return row


def _validate_password(value, field: str = "password") -> str:
    password = str(value or "")
    if len(password) < 8:
        raise ApiError("Пароль должен содержать не менее 8 символов", 400, "validation_error", {field: "Минимум 8 символов"})
    if len(password) > 128:
        raise ApiError("Пароль слишком длинный", 400, "validation_error", {field: "Не более 128 символов"})
    return password


def _serialize_user(user) -> dict:
    return {
        "id": user["id"], "email": user["email"], "full_name": user["full_name"], "phone": user["phone"],
        "position": user["position"], "is_active": bool(user["is_active"]), "last_login_at": user["last_login_at"],
        "created_at": user["created_at"],
    }


def _parse_bool(value) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    return str(value).strip().lower() in ("1", "true", "yes", "on")


def _client_detail(db, company_id: int) -> dict:
    c = _get_company_for_staff(db, company_id)
    users = db.execute(
        "SELECT * FROM users WHERE company_id = ? AND role = 'client' ORDER BY is_active DESC, id",
        (company_id,),
    ).fetchall()
    stats = db.execute(
        "SELECT COUNT(*) AS orders_count, "
        "SUM(CASE WHEN status NOT IN ('delivered', 'cancelled') THEN 1 ELSE 0 END) AS active_orders, "
        "SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS delivered_orders, "
        "SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_orders, "
        "COALESCE(SUM(CASE WHEN status != 'cancelled' THEN total_amount ELSE 0 END), 0) AS revenue, "
        "MAX(created_at) AS last_order_at FROM orders WHERE company_id = ?",
        (company_id,),
    ).fetchone()
    return {
        "id": c["id"], "name": c["name"], "inn": c["inn"], "kpp": c["kpp"], "ogrn": c["ogrn"],
        "legal_address": c["legal_address"], "delivery_address": c["delivery_address"], "phone": c["phone"],
        "email": c["email"], "contact_person": c["contact_person"], "onec_id": c["onec_id"],
        "is_active": bool(c["is_active"]), "created_at": c["created_at"],
        "manager": {"id": c["manager_id"], "full_name": c["manager_name"], "email": c["manager_email"]},
        "price_list": {"id": c["price_list_id"], "name": c["price_list_name"], "price_multiplier": c["price_multiplier"],
                       "description": c["price_list_description"]},
        "discount_percent": c["discount_percent"],
        "users": [_serialize_user(u) for u in users],
        "stats": {
            "orders_count": int(stats["orders_count"] or 0),
            "active_orders": int(stats["active_orders"] or 0),
            "delivered_orders": int(stats["delivered_orders"] or 0),
            "cancelled_orders": int(stats["cancelled_orders"] or 0),
            "revenue": float(stats["revenue"] or 0),
            "avg_order": money(float(stats["revenue"] or 0) / int(stats["orders_count"] or 1)) if stats["orders_count"] else 0,
            "last_order_at": stats["last_order_at"],
        },
        "permissions": {"can_edit_manager": is_admin(), "can_toggle_active": is_admin()},
    }


# ---------------------------------------------------------------------------
# Обзор
# ---------------------------------------------------------------------------

@bp.get("/overview")
@staff_required
def overview():
    db = get_db()
    now = utcnow()
    day_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    month_start = day_start.replace(day=1)
    day_iso, month_iso = iso(day_start), iso(month_start)
    c_scope, c_params = _scope("c.manager_id")
    o_scope, o_params = _scope("c.manager_id")

    clients_row = db.execute(
        f"SELECT COUNT(*) AS total, SUM(CASE WHEN c.is_active = 1 THEN 1 ELSE 0 END) AS active_count, "
        f"SUM(CASE WHEN c.is_active = 1 AND c.created_at >= ? THEN 1 ELSE 0 END) AS new_month "
        f"FROM companies c WHERE {c_scope}",
        [month_iso] + c_params,
    ).fetchone()

    status_rows = db.execute(
        f"SELECT o.status, COUNT(*) AS c FROM orders o JOIN companies c ON c.id = o.company_id "
        f"WHERE {o_scope} GROUP BY o.status",
        o_params,
    ).fetchall()
    status_counts = {s: 0 for s in orders_service.STATUS_ORDER}
    for r in status_rows:
        status_counts[r["status"]] = int(r["c"])

    orders_today = int(db.execute(
        f"SELECT COUNT(*) AS c FROM orders o JOIN companies c ON c.id = o.company_id "
        f"WHERE {o_scope} AND o.created_at >= ?",
        o_params + [day_iso],
    ).fetchone()["c"])
    month_row = db.execute(
        f"SELECT COUNT(*) AS c, COALESCE(SUM(o.total_amount), 0) AS s FROM orders o "
        f"JOIN companies c ON c.id = o.company_id WHERE {o_scope} AND o.created_at >= ? AND o.status != 'cancelled'",
        o_params + [month_iso],
    ).fetchone()
    export_issues = int(db.execute(
        f"SELECT COUNT(*) AS c FROM orders o JOIN companies c ON c.id = o.company_id "
        f"WHERE {o_scope} AND o.export_status IN ('pending', 'failed')",
        o_params,
    ).fetchone()["c"])

    recent = db.execute(
        f"SELECT o.id, o.order_number, o.status, o.total_amount, o.created_at, o.export_status, o.export_attempts, "
        f"c.name AS company_name, u.full_name AS manager_name FROM orders o "
        f"JOIN companies c ON c.id = o.company_id JOIN users u ON u.id = o.manager_id "
        f"WHERE {o_scope} ORDER BY o.created_at DESC, o.id DESC LIMIT 6",
        o_params,
    ).fetchall()
    recent_orders = [{
        "id": r["id"], "order_number": r["order_number"], "company_name": r["company_name"],
        "manager_name": r["manager_name"], "status": r["status"],
        "status_label": orders_service.status_label(r["status"]), "total_amount": r["total_amount"],
        "created_at": r["created_at"], "export_status": r["export_status"],
        "export_label": orders_service.export_label(r["export_status"]), "export_attempts": r["export_attempts"],
    } for r in recent]

    top_rows = db.execute(
        f"SELECT c.id, c.name, COALESCE(SUM(o.total_amount), 0) AS revenue, COUNT(o.id) AS orders_count "
        f"FROM companies c JOIN orders o ON o.company_id = c.id AND o.status != 'cancelled' "
        f"AND o.created_at >= ? WHERE {c_scope} GROUP BY c.id ORDER BY revenue DESC LIMIT 5",
        [iso(now - timedelta(days=30))] + c_params,
    ).fetchall()
    top_clients = [{
        "id": r["id"], "name": r["name"], "revenue": float(r["revenue"] or 0),
        "orders_count": int(r["orders_count"] or 0),
    } for r in top_rows]

    total_active = sum(status_counts[s] for s in ("new", "confirmed", "processing", "ready", "shipped"))
    stock_row = db.execute(
        "SELECT COUNT(*) AS total, SUM(CASE WHEN qty <= 0 THEN 1 ELSE 0 END) AS out_of_stock, "
        "SUM(CASE WHEN qty > 0 AND qty <= 20 THEN 1 ELSE 0 END) AS low_stock, "
        "SUM(CASE WHEN qty > 20 THEN 1 ELSE 0 END) AS in_stock FROM stock"
    ).fetchone()

    return jsonify({
        "clients": {
            "active": int(clients_row["active_count"] or 0), "total": int(clients_row["total"] or 0),
            "new_month": int(clients_row["new_month"] or 0),
        },
        "status_counts": status_counts,
        "orders_today": orders_today,
        "active_orders": total_active,
        "new_orders": status_counts.get("new", 0),
        "orders_month": int(month_row["c"] or 0),
        "revenue_month": float(month_row["s"] or 0),
        "export_issues": export_issues,
        "recent_orders": recent_orders,
        "top_clients": top_clients,
        "stock": {
            "total": int(stock_row["total"] or 0), "in_stock": int(stock_row["in_stock"] or 0),
            "low_stock": int(stock_row["low_stock"] or 0), "out_of_stock": int(stock_row["out_of_stock"] or 0),
            "updated_at": get_state(db, "stock_last_sync"), "sync_status": get_state(db, "stock_last_status") or "unknown",
        },
        "generated_at": iso(now),
    })


# ---------------------------------------------------------------------------
# Клиенты
# ---------------------------------------------------------------------------

@bp.get("/clients")
@staff_required
def clients_list():
    db = get_db()
    args = request.args
    query_norm = normalize_text(str(args.get("q") or "")[:120])
    manager_filter = str(args.get("manager_id") or "").strip()
    price_list_filter = str(args.get("price_list_id") or "").strip()
    status_filter = str(args.get("status") or "all").strip()
    if status_filter not in ("all", "active", "inactive"):
        status_filter = "all"
    try:
        page = max(1, int(args.get("page", 1)))
    except (TypeError, ValueError):
        page = 1
    per_page = 12

    scope_sql, params = _scope("c.manager_id")
    where = [scope_sql]
    if query_norm:
        for token in query_norm.split()[:5]:
            where.append("c.search_text LIKE ? ESCAPE '\\'")
            params.append(f"%{_escape_like(token)}%")
    if manager_filter and is_admin():
        where.append("c.manager_id = ?")
        params.append(_int_field(manager_filter, "Менеджер", "manager_id"))
    if price_list_filter:
        where.append("c.price_list_id = ?")
        params.append(_int_field(price_list_filter, "Прайс-лист", "price_list_id"))
    if status_filter == "active":
        where.append("c.is_active = 1")
    elif status_filter == "inactive":
        where.append("c.is_active = 0")
    where_sql = " WHERE " + " AND ".join(where)

    total = int(db.execute(f"SELECT COUNT(*) AS c FROM companies c{where_sql}", params).fetchone()["c"])
    pages = max(1, math.ceil(total / per_page)) if total else 1
    page = min(page, pages)
    offset = (page - 1) * per_page
    rows = db.execute(
        f"SELECT c.*, u.full_name AS manager_name, pl.name AS price_list_name, pl.price_multiplier, "
        f"(SELECT COUNT(*) FROM users x WHERE x.company_id = c.id) AS users_count, "
        f"(SELECT COUNT(*) FROM orders o WHERE o.company_id = c.id) AS orders_count, "
        f"(SELECT COALESCE(SUM(o.total_amount), 0) FROM orders o WHERE o.company_id = c.id AND o.status != 'cancelled') AS revenue, "
        f"(SELECT MAX(o.created_at) FROM orders o WHERE o.company_id = c.id) AS last_order_at "
        f"FROM companies c JOIN users u ON u.id = c.manager_id JOIN price_lists pl ON pl.id = c.price_list_id"
        f"{where_sql} ORDER BY c.is_active DESC, c.name COLLATE NOCASE ASC LIMIT ? OFFSET ?",
        params + [per_page, offset],
    ).fetchall()

    items = [{
        "id": r["id"], "name": r["name"], "inn": r["inn"], "kpp": r["kpp"], "contact_person": r["contact_person"],
        "email": r["email"], "phone": r["phone"], "is_active": bool(r["is_active"]),
        "manager": {"id": r["manager_id"], "full_name": r["manager_name"]},
        "price_list": {"id": r["price_list_id"], "name": r["price_list_name"], "price_multiplier": r["price_multiplier"]},
        "discount_percent": r["discount_percent"], "users_count": int(r["users_count"] or 0),
        "orders_count": int(r["orders_count"] or 0), "revenue": float(r["revenue"] or 0),
        "last_order_at": r["last_order_at"], "created_at": r["created_at"],
    } for r in rows]
    return jsonify({"items": items, "total": total, "page": page, "pages": pages, "per_page": per_page})


@bp.get("/managers")
@staff_required
def managers_list():
    db = get_db()
    rows = db.execute(
        "SELECT id, full_name, email, phone, position FROM users "
        "WHERE role = 'manager' AND is_active = 1 AND company_id IS NULL ORDER BY id"
    ).fetchall()
    return jsonify({"items": [dict(r) for r in rows]})


@bp.get("/price-lists")
@staff_required
def price_lists():
    db = get_db()
    rows = db.execute(
        "SELECT pl.*, (SELECT COUNT(*) FROM price_list_items pi WHERE pi.price_list_id = pl.id) AS products_count "
        "FROM price_lists pl ORDER BY pl.sort_order, pl.id"
    ).fetchall()
    return jsonify({"items": [{
        "id": r["id"], "name": r["name"], "description": r["description"],
        "price_multiplier": r["price_multiplier"], "default_discount_percent": r["default_discount_percent"],
        "products_count": int(r["products_count"] or 0),
    } for r in rows]})


@bp.get("/pricing-preview")
@staff_required
def pricing_preview():
    db = get_db()
    pl = _validate_price_list(db, request.args.get("price_list_id"))
    discount = _validate_discount(request.args.get("discount", 0))
    try:
        limit = min(6, max(1, int(request.args.get("limit", 3))))
    except (TypeError, ValueError):
        limit = 3
    rows = db.execute(
        "SELECT p.id, p.sku, p.name, p.base_price, COALESCE(pli.price, p.base_price) AS list_price "
        "FROM products p LEFT JOIN price_list_items pli ON pli.product_id = p.id AND pli.price_list_id = ? "
        "WHERE p.is_active = 1 ORDER BY p.popularity DESC, p.id LIMIT ?",
        (pl["id"], limit),
    ).fetchall()
    return jsonify({
        "price_list_name": pl["name"], "discount_percent": discount,
        "items": [{
            "id": r["id"], "sku": r["sku"], "name": r["name"], "base_price": r["base_price"],
            "list_price": money(r["list_price"]), "price": pricing.effective_price(r["list_price"], discount),
        } for r in rows],
    })


@bp.get("/clients/<int:company_id>")
@staff_required
def client_detail(company_id: int):
    db = get_db()
    return jsonify({"client": _client_detail(db, company_id)})


@bp.post("/clients")
@staff_required
def client_create():
    db = get_db()
    data = request.get_json(silent=True) or {}
    name = require_str(data, "name", "Название компании", 2, 200)
    inn = _validate_inn(data.get("inn"))
    kpp = _validate_kpp(data.get("kpp"))
    ogrn = _validate_ogrn(data.get("ogrn"))
    legal_address = _clean_text(data, "legal_address", 300)
    delivery_address = _clean_text(data, "delivery_address", 300)
    phone = validate_phone(str(data.get("phone") or "").strip(), "phone", required=False)
    email = validate_email(str(data.get("email") or "").strip(), "email", required=False)
    contact_person = _clean_text(data, "contact_person", 120)
    price_list_id = _validate_price_list(db, data.get("price_list_id"))["id"]
    discount = _validate_discount(data.get("discount_percent", 0))
    if is_admin():
        manager = _validate_manager(db, data.get("manager_id"))
    else:
        manager = {"id": g.user["id"]}
    manager_id = manager["id"]

    user_email = validate_email(str(data.get("user_email") or "").strip(), "user_email", required=True)
    user_name = require_str(data, "user_full_name", "ФИО пользователя", 2, 120)
    if len(user_name.strip().split()) < 2:
        raise ApiError("Укажите имя и фамилию пользователя", 400, "validation_error", {"user_full_name": "Имя и фамилия"})
    user_phone = validate_phone(str(data.get("user_phone") or "").strip(), "user_phone", required=False)
    user_position = _clean_text(data, "user_position", 100)
    password = _validate_password(data.get("user_password"), "user_password")

    now_iso = iso()
    search = normalize_text(f"{name} {inn} {kpp} {email} {contact_person} {user_email}")
    with immediate(db):
        if db.execute("SELECT 1 FROM companies WHERE inn = ?", (inn,)).fetchone():
            raise ApiError("Компания с таким ИНН уже есть в базе", 409, "conflict", {"inn": "ИНН уже используется"})
        if db.execute("SELECT 1 FROM users WHERE lower(email) = lower(?)", (user_email,)).fetchone():
            raise ApiError("Пользователь с таким email уже существует", 409, "conflict", {"user_email": "Email уже используется"})
        cur = db.execute(
            "INSERT INTO companies(name, inn, kpp, ogrn, legal_address, delivery_address, phone, email, contact_person, "
            "manager_id, price_list_id, discount_percent, onec_id, is_active, search_text, created_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (name, inn, kpp or None, ogrn or None, legal_address or None, delivery_address or None, phone or None,
             email or None, contact_person or None, manager_id, price_list_id, discount, None, 1, search, now_iso),
        )
        company_id = cur.lastrowid
        db.execute(
            "INSERT INTO users(email, password_hash, role, full_name, phone, position, company_id, is_active, created_at) "
            "VALUES(?,?,?,?,?,?,?,?,?)",
            (user_email, generate_password_hash(password), "client", user_name, user_phone or None,
             user_position or None, company_id, 1, now_iso),
        )
    return jsonify({"client": _client_detail(db, company_id)}), 201


@bp.patch("/clients/<int:company_id>")
@staff_required
def client_update(company_id: int):
    db = get_db()
    company = _get_company_for_staff(db, company_id)
    data = request.get_json(silent=True) or {}
    updates: dict = {}

    if "name" in data:
        updates["name"] = require_str(data, "name", "Название компании", 2, 200)
    if "inn" in data:
        updates["inn"] = _validate_inn(data.get("inn"))
    if "kpp" in data:
        updates["kpp"] = _validate_kpp(data.get("kpp")) or None
    if "ogrn" in data:
        updates["ogrn"] = _validate_ogrn(data.get("ogrn")) or None
    if "legal_address" in data:
        updates["legal_address"] = _clean_text(data, "legal_address", 300) or None
    if "delivery_address" in data:
        updates["delivery_address"] = _clean_text(data, "delivery_address", 300) or None
    if "phone" in data:
        updates["phone"] = validate_phone(str(data.get("phone") or "").strip(), "phone", required=False) or None
    if "email" in data:
        updates["email"] = validate_email(str(data.get("email") or "").strip(), "email", required=False) or None
    if "contact_person" in data:
        updates["contact_person"] = _clean_text(data, "contact_person", 120) or None
    if "price_list_id" in data:
        updates["price_list_id"] = _validate_price_list(db, data.get("price_list_id"))["id"]
    if "discount_percent" in data:
        updates["discount_percent"] = _validate_discount(data.get("discount_percent"))
    if "manager_id" in data:
        if not is_admin():
            raise ApiError("Назначать персонального менеджера может только администратор", 403, "forbidden")
        updates["manager_id"] = _validate_manager(db, data.get("manager_id"))["id"]
    if "is_active" in data:
        if not is_admin():
            raise ApiError("Блокировать и разблокировать клиента может только администратор", 403, "forbidden")
        updates["is_active"] = 1 if _parse_bool(data.get("is_active")) else 0

    if not updates:
        return jsonify({"client": _client_detail(db, company_id)})

    if "inn" in updates and updates["inn"] != company["inn"]:
        if db.execute("SELECT 1 FROM companies WHERE inn = ? AND id != ?", (updates["inn"], company_id)).fetchone():
            raise ApiError("Компания с таким ИНН уже есть в базе", 409, "conflict", {"inn": "ИНН уже используется"})

    # Пересчитываем поисковый текст по итоговым значениям
    merged = {k: (updates[k] if k in updates else company[k]) for k in
              ("name", "inn", "kpp", "email", "contact_person")}
    user_emails = [u["email"] for u in db.execute(
        "SELECT email FROM users WHERE company_id = ? AND role = 'client'", (company_id,)
    )]
    updates["search_text"] = normalize_text(
        " ".join(str(v or "") for v in merged.values()) + " " + " ".join(user_emails)
    )

    columns = ", ".join(f"{k} = ?" for k in updates)
    try:
        db.execute(f"UPDATE companies SET {columns} WHERE id = ?", list(updates.values()) + [company_id])
    except Exception as exc:  # noqa: BLE001
        if "UNIQUE" in str(exc).upper():
            raise ApiError("Компания с таким ИНН уже есть в базе", 409, "conflict", {"inn": "ИНН уже используется"})
        raise
    return jsonify({"client": _client_detail(db, company_id)})


@bp.post("/clients/<int:company_id>/users")
@staff_required
def client_add_user(company_id: int):
    db = get_db()
    _get_company_for_staff(db, company_id)
    data = request.get_json(silent=True) or {}
    email = validate_email(str(data.get("email") or "").strip(), "email", required=True)
    full_name = require_str(data, "full_name", "ФИО пользователя", 2, 120)
    phone = validate_phone(str(data.get("phone") or "").strip(), "phone", required=False)
    position = _clean_text(data, "position", 100)
    password = _validate_password(data.get("password"), "password")
    if db.execute("SELECT 1 FROM users WHERE lower(email) = lower(?)", (email,)).fetchone():
        raise ApiError("Пользователь с таким email уже существует", 409, "conflict", {"email": "Email уже используется"})
    cur = db.execute(
        "INSERT INTO users(email, password_hash, role, full_name, phone, position, company_id, is_active, created_at) "
        "VALUES(?,?,?,?,?,?,?,?,?)",
        (email, generate_password_hash(password), "client", full_name, phone or None, position or None, company_id, 1, iso()),
    )
    db.execute(
        "UPDATE companies SET search_text = search_text || ' ' || ? WHERE id = ?",
        (normalize_text(email), company_id),
    )
    user = db.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()
    return jsonify({"user": _serialize_user(user)}), 201


@bp.patch("/users/<int:user_id>")
@staff_required
def client_update_user(user_id: int):
    db = get_db()
    user = db.execute(
        "SELECT u.*, c.manager_id AS company_manager_id FROM users u JOIN companies c ON c.id = u.company_id "
        "WHERE u.id = ? AND u.role = 'client'",
        (user_id,),
    ).fetchone()
    if not user:
        raise ApiError("Пользователь не найден", 404, "not_found")
    if not is_admin() and user["company_manager_id"] != g.user["id"]:
        raise ApiError("Пользователь не найден", 404, "not_found")
    data = request.get_json(silent=True) or {}
    if "is_active" in data:
        new_active = 1 if _parse_bool(data.get("is_active")) else 0
        if not new_active:
            active_count = int(db.execute(
                "SELECT COUNT(*) AS c FROM users WHERE company_id = ? AND role = 'client' AND is_active = 1",
                (user["company_id"],),
            ).fetchone()["c"])
            if user["is_active"] and active_count <= 1:
                raise ApiError("Нельзя отключить единственного активного пользователя компании", 409, "conflict")
        db.execute("UPDATE users SET is_active = ? WHERE id = ?", (new_active, user_id))
    if "password" in data and data.get("password"):
        password = _validate_password(data.get("password"), "password")
        db.execute("UPDATE users SET password_hash = ? WHERE id = ?", (generate_password_hash(password), user_id))
    updated = db.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    return jsonify({"user": _serialize_user(updated)})


# ---------------------------------------------------------------------------
# Сотрудники: менеджеры и администраторы (только администратор)
# ---------------------------------------------------------------------------

STAFF_ROLES = {"manager": "Менеджер", "admin": "Администратор"}
DEFAULT_POSITIONS = {"manager": "Персональный менеджер", "admin": "Администратор"}


def _staff_row(db, user_id: int):
    return db.execute(
        "SELECT u.id, u.email, u.full_name, u.phone, u.position, u.role, u.is_active, u.last_login_at, "
        "u.created_at, "
        "(SELECT COUNT(*) FROM companies c WHERE c.manager_id = u.id) AS clients_count, "
        "(SELECT COUNT(*) FROM companies c WHERE c.manager_id = u.id AND c.is_active = 1) AS active_clients_count "
        "FROM users u WHERE u.id = ? AND u.role IN ('manager', 'admin')",
        (user_id,),
    ).fetchone()


def _serialize_staff(row, current_user_id: int | None = None) -> dict:
    return {
        "id": row["id"], "email": row["email"], "full_name": row["full_name"], "phone": row["phone"],
        "position": row["position"], "role": row["role"], "role_label": STAFF_ROLES.get(row["role"], row["role"]),
        "is_active": bool(row["is_active"]), "last_login_at": row["last_login_at"], "created_at": row["created_at"],
        "clients_count": int(row["clients_count"] or 0), "active_clients_count": int(row["active_clients_count"] or 0),
        "is_self": current_user_id is not None and row["id"] == current_user_id,
    }


@bp.get("/staff")
@admin_required
def staff_list():
    db = get_db()
    rows = db.execute(
        "SELECT u.id, u.email, u.full_name, u.phone, u.position, u.role, u.is_active, u.last_login_at, u.created_at, "
        "(SELECT COUNT(*) FROM companies c WHERE c.manager_id = u.id) AS clients_count, "
        "(SELECT COUNT(*) FROM companies c WHERE c.manager_id = u.id AND c.is_active = 1) AS active_clients_count "
        "FROM users u WHERE u.role IN ('manager', 'admin') "
        "ORDER BY CASE u.role WHEN 'admin' THEN 0 ELSE 1 END, u.is_active DESC, u.full_name COLLATE NOCASE"
    ).fetchall()
    items = [_serialize_staff(r, g.user["id"]) for r in rows]
    return jsonify({"items": items, "total": len(items)})


@bp.post("/staff")
@admin_required
def staff_create():
    db = get_db()
    data = request.get_json(silent=True) or {}
    full_name = require_str(data, "full_name", "ФИО сотрудника", 2, 120)
    email = validate_email(str(data.get("email") or "").strip(), "email", required=True)
    phone = validate_phone(str(data.get("phone") or "").strip(), "phone", required=False)
    role = str(data.get("role") or "manager").strip().lower()
    if role not in STAFF_ROLES:
        raise ApiError("Выберите роль: менеджер или администратор", 400, "validation_error", {"role": "Недопустимая роль"})
    position = _clean_text(data, "position", 100) or DEFAULT_POSITIONS[role]
    password = _validate_password(data.get("password"), "password")
    if db.execute("SELECT 1 FROM users WHERE lower(email) = lower(?)", (email,)).fetchone():
        raise ApiError("Пользователь с таким email уже существует", 409, "conflict", {"email": "Email уже используется"})
    cur = db.execute(
        "INSERT INTO users(email, password_hash, role, full_name, phone, position, company_id, is_active, created_at) "
        "VALUES(?,?,?,?,?,?,NULL,1,?)",
        (email, generate_password_hash(password), role, full_name, phone or None, position, iso()),
    )
    return jsonify({"employee": _serialize_staff(_staff_row(db, cur.lastrowid), g.user["id"])}), 201


@bp.patch("/staff/<int:user_id>")
@admin_required
def staff_update(user_id: int):
    db = get_db()
    current = _staff_row(db, user_id)
    if not current:
        raise ApiError("Сотрудник не найден", 404, "not_found")
    data = request.get_json(silent=True) or {}
    updates: dict = {}

    if "role" in data and str(data.get("role") or "").strip().lower() != current["role"]:
        raise ApiError("Роль сотрудника нельзя изменить после создания", 400, "validation_error", {"role": "Роль нельзя изменить"})
    if "full_name" in data:
        updates["full_name"] = require_str(data, "full_name", "ФИО сотрудника", 2, 120)
    if "email" in data:
        email = validate_email(str(data.get("email") or "").strip(), "email", required=True)
        if db.execute("SELECT 1 FROM users WHERE lower(email) = lower(?) AND id != ?", (email, user_id)).fetchone():
            raise ApiError("Пользователь с таким email уже существует", 409, "conflict", {"email": "Email уже используется"})
        updates["email"] = email
    if "phone" in data:
        updates["phone"] = validate_phone(str(data.get("phone") or "").strip(), "phone", required=False) or None
    if "position" in data:
        updates["position"] = _clean_text(data, "position", 100) or DEFAULT_POSITIONS.get(current["role"])
    if data.get("password"):
        updates["password_hash"] = generate_password_hash(_validate_password(data.get("password"), "password"))
    if "is_active" in data:
        new_active = 1 if _parse_bool(data.get("is_active")) else 0
        if not new_active:
            if user_id == g.user["id"]:
                raise ApiError("Нельзя отключить собственную учётную запись", 409, "conflict")
            if current["role"] == "manager" and int(current["clients_count"] or 0) > 0:
                clients_count = int(current["clients_count"])
                raise ApiError(
                    f"За сотрудником закреплены клиенты ({clients_count}). Передайте их другому менеджеру, затем отключите доступ.",
                    409, "conflict",
                )
        updates["is_active"] = new_active

    if updates:
        columns = ", ".join(f"{column} = ?" for column in updates)
        db.execute(f"UPDATE users SET {columns} WHERE id = ?", list(updates.values()) + [user_id])
    return jsonify({"employee": _serialize_staff(_staff_row(db, user_id), g.user["id"])})


# ---------------------------------------------------------------------------
# Заказы
# ---------------------------------------------------------------------------

@bp.get("/orders")
@staff_required
def orders_list():
    db = get_db()
    args = request.args
    q_norm = normalize_text(str(args.get("q") or "")[:120])
    status = str(args.get("status") or "").strip()
    export = str(args.get("export") or "").strip()
    manager_filter = str(args.get("manager_id") or "").strip()
    try:
        page = max(1, int(args.get("page", 1)))
    except (TypeError, ValueError):
        page = 1
    per_page = 12

    scope_sql, scope_params = _scope("c.manager_id")
    where = [scope_sql]
    params = list(scope_params)
    if q_norm:
        for token in q_norm.split()[:5]:
            pattern = f"%{_escape_like(token)}%"
            where.append("(LOWER(o.order_number) LIKE ? ESCAPE '\\' OR c.search_text LIKE ? ESCAPE '\\')")
            params.extend([pattern, pattern])
    if status:
        if status not in orders_service.STATUS_META:
            raise ApiError("Некорректный статус", 400, "validation_error")
        where.append("o.status = ?")
        params.append(status)
    if export:
        if export not in EXPORT_FILTERS:
            raise ApiError("Некорректный статус обмена", 400, "validation_error")
        where.append("o.export_status = ?")
        params.append(export)
    if manager_filter and is_admin():
        where.append("c.manager_id = ?")
        params.append(_int_field(manager_filter, "Менеджер", "manager_id"))
    where_sql = " WHERE " + " AND ".join(where)

    from_sql = (
        "FROM orders o JOIN companies c ON c.id = o.company_id JOIN users u ON u.id = o.manager_id"
    )
    total = int(db.execute(f"SELECT COUNT(*) AS c {from_sql}{where_sql}", params).fetchone()["c"])
    pages = max(1, math.ceil(total / per_page)) if total else 1
    page = min(page, pages)
    offset = (page - 1) * per_page
    rows = db.execute(
        f"SELECT o.id, o.order_number, o.status, o.created_at, o.total_amount, o.export_status, o.export_error, "
        f"o.export_attempts, c.id AS company_id, c.name AS company_name, c.manager_id, u.full_name AS manager_name, "
        f"(SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS items_count, "
        f"(SELECT COALESCE(SUM(oi.qty), 0) FROM order_items oi WHERE oi.order_id = o.id) AS total_units "
        f"{from_sql}{where_sql} ORDER BY o.created_at DESC, o.id DESC LIMIT ? OFFSET ?",
        params + [per_page, offset],
    ).fetchall()
    items = [{
        "id": r["id"], "order_number": r["order_number"], "status": r["status"],
        "status_label": orders_service.status_label(r["status"]), "created_at": r["created_at"],
        "total_amount": r["total_amount"], "export_status": r["export_status"],
        "export_label": orders_service.export_label(r["export_status"]), "export_error": r["export_error"],
        "export_attempts": r["export_attempts"],
        "company": {"id": r["company_id"], "name": r["company_name"]},
        "manager": {"id": r["manager_id"], "full_name": r["manager_name"]},
        "items_count": int(r["items_count"] or 0), "total_units": int(r["total_units"] or 0),
    } for r in rows]

    # Сводка по всей доступной выборке (без учёта поиска/фильтров)
    summary_row = db.execute(
        f"SELECT COUNT(*) AS total, SUM(CASE WHEN o.status = 'new' THEN 1 ELSE 0 END) AS new_count, "
        f"SUM(CASE WHEN o.status IN ('confirmed','processing','ready') THEN 1 ELSE 0 END) AS processing_count, "
        f"SUM(CASE WHEN o.export_status IN ('pending','failed') THEN 1 ELSE 0 END) AS export_issues "
        f"{from_sql} WHERE {scope_sql}",
        scope_params,
    ).fetchone()
    return jsonify({
        "items": items, "total": total, "page": page, "pages": pages, "per_page": per_page,
        "summary": {
            "total": int(summary_row["total"] or 0), "new": int(summary_row["new_count"] or 0),
            "processing": int(summary_row["processing_count"] or 0),
            "export_issues": int(summary_row["export_issues"] or 0),
        },
    })


@bp.get("/orders/<int:order_id>")
@staff_required
def order_detail(order_id: int):
    db = get_db()
    row = orders_service.get_accessible_order(db, order_id, g.user)
    return jsonify({"order": orders_service.get_order_detail(db, order_id, g.user, order_row=row)})


@bp.patch("/orders/<int:order_id>/status")
@staff_required
def order_status(order_id: int):
    db = get_db()
    orders_service.get_accessible_order(db, order_id, g.user)
    data = request.get_json(silent=True) or {}
    status = str(data.get("status") or "").strip()
    if status not in orders_service.STATUS_META:
        raise ApiError("Выберите статус заказа", 400, "validation_error", {"status": "Недопустимый статус"})
    comment = str(data.get("comment") or "").strip()
    if len(comment) > 500:
        raise ApiError("Комментарий не должен превышать 500 символов", 400, "validation_error", {"comment": "Не более 500 символов"})
    changed = orders_service.change_status(order_id, status, comment or None, "manager", g.user["id"], strict=True)
    row = orders_service.get_accessible_order(db, order_id, g.user)
    return jsonify({"order": orders_service.get_order_detail(db, order_id, g.user, order_row=row), "changed": changed})


@bp.post("/orders/<int:order_id>/export")
@staff_required
def order_export(order_id: int):
    db = get_db()
    orders_service.get_accessible_order(db, order_id, g.user)
    result = sync.export_order(order_id, manual=True)
    row = orders_service.get_accessible_order(db, order_id, g.user)
    order = orders_service.get_order_detail(db, order_id, g.user, order_row=row)
    return jsonify({"ok": bool(result.get("ok")), "message": result.get("message") or "", "order": order})


# ---------------------------------------------------------------------------
# Интеграция с 1С
# ---------------------------------------------------------------------------

def _integration_payload(db) -> dict:
    cfg = current_app.config
    now = utcnow()
    day_start = iso(now.replace(hour=0, minute=0, second=0, microsecond=0))
    max_attempts = int(cfg.get("ONEC_MAX_EXPORT_ATTEMPTS", 8))
    interval = int(cfg.get("ONEC_STOCK_SYNC_INTERVAL_SECONDS", 3600))

    last_sync = parse_iso(get_state(db, "stock_last_sync"))
    last_attempt = parse_iso(get_state(db, "stock_last_attempt"))
    markers = [d for d in (last_sync, last_attempt) if d]
    next_sync = iso(max(markers) + timedelta(seconds=interval)) if markers else iso(now)

    stock_row = db.execute(
        "SELECT COUNT(*) AS total, SUM(CASE WHEN qty <= 0 THEN 1 ELSE 0 END) AS out_of_stock, "
        "SUM(CASE WHEN qty > 0 AND qty <= 20 THEN 1 ELSE 0 END) AS low_stock, "
        "SUM(CASE WHEN qty > 20 THEN 1 ELSE 0 END) AS in_stock, MAX(updated_at) AS updated_at FROM stock"
    ).fetchone()

    queue_row = db.execute(
        "SELECT SUM(CASE WHEN export_status = 'pending' THEN 1 ELSE 0 END) AS pending, "
        "SUM(CASE WHEN export_status = 'failed' THEN 1 ELSE 0 END) AS failed, "
        "SUM(CASE WHEN export_status = 'sent' THEN 1 ELSE 0 END) AS sent FROM orders"
    ).fetchone()
    exhausted = int(db.execute(
        "SELECT COUNT(*) AS c FROM orders WHERE export_status = 'failed' AND export_attempts >= ?", (max_attempts,)
    ).fetchone()["c"])
    sent_today = int(db.execute(
        "SELECT COUNT(*) AS c FROM orders WHERE export_status = 'sent' AND exported_at >= ?", (day_start,)
    ).fetchone()["c"])

    problems = db.execute(
        "SELECT o.id, o.order_number, o.status, o.export_status, o.export_attempts, o.export_error, o.export_next_at, "
        "o.created_at, o.total_amount, c.name AS company_name FROM orders o JOIN companies c ON c.id = o.company_id "
        "WHERE o.export_status IN ('pending', 'failed') ORDER BY o.created_at DESC LIMIT 30"
    ).fetchall()
    problem_items = [{
        "id": p["id"], "order_number": p["order_number"], "status": p["status"],
        "status_label": orders_service.status_label(p["status"]), "export_status": p["export_status"],
        "export_label": orders_service.export_label(p["export_status"]), "export_attempts": p["export_attempts"],
        "export_error": p["export_error"], "export_next_at": p["export_next_at"], "created_at": p["created_at"],
        "total_amount": p["total_amount"], "company_name": p["company_name"],
        "exhausted": p["export_status"] == "failed" and p["export_attempts"] >= max_attempts,
    } for p in problems]

    logs = db.execute(
        "SELECT l.*, o.order_number FROM sync_log l LEFT JOIN orders o ON o.id = l.order_id "
        "ORDER BY l.started_at DESC, l.id DESC LIMIT 40"
    ).fetchall()
    kind_labels = {"stock": "Остатки", "order_export": "Экспорт заказа", "status": "Статус заказа", "system": "Система"}
    log_items = [{
        "id": l["id"], "kind": l["kind"], "kind_label": kind_labels.get(l["kind"], l["kind"]),
        "status": l["status"], "message": l["message"], "items_count": l["items_count"],
        "changed_count": l["changed_count"], "order_id": l["order_id"], "order_number": l["order_number"],
        "started_at": l["started_at"], "finished_at": l["finished_at"],
    } for l in logs]

    scheduler = current_app.extensions.get("sync_scheduler")
    mode = (cfg.get("ONEC_MODE") or "mock").lower()
    return {
        "config": {
            "mode": mode,
            "mode_label": "Демо-режим: встроенный эмулятор 1С:УТ" if mode == "mock" else "Обмен по HTTP с 1С:УТ",
            "base_url": cfg.get("ONEC_BASE_URL", "") if mode == "http" else "",
            "stock_path": cfg.get("ONEC_STOCK_PATH", "/hs/portal/v1/stock"),
            "order_path": cfg.get("ONEC_ORDER_PATH", "/hs/portal/v1/orders"),
            "stock_sync_interval_seconds": interval,
            "worker_interval_seconds": int(cfg.get("ONEC_WORKER_INTERVAL_SECONDS", 30)),
            "max_export_attempts": max_attempts,
            "webhook_enabled": bool(cfg.get("ONEC_WEBHOOK_SECRET")),
            "webhook_endpoint": "/api/integrations/onec/status",
            "scheduler_running": bool(scheduler and scheduler["thread"].is_alive()),
            "demo": bool(cfg.get("PORTAL_DEMO")),
        },
        "stock": {
            "total": int(stock_row["total"] or 0), "in_stock": int(stock_row["in_stock"] or 0),
            "low_stock": int(stock_row["low_stock"] or 0), "out_of_stock": int(stock_row["out_of_stock"] or 0),
            "updated_at": get_state(db, "stock_last_sync") or stock_row["updated_at"],
            "last_attempt_at": get_state(db, "stock_last_attempt"),
            "last_status": get_state(db, "stock_last_status") or "unknown",
            "last_error": get_state(db, "stock_last_error") or "",
            "last_count": int(get_state(db, "stock_last_count") or 0),
            "last_changed": int(get_state(db, "stock_last_changed") or 0),
            "last_trigger": get_state(db, "stock_last_trigger") or "",
            "next_sync_at": next_sync,
        },
        "export_queue": {
            "pending": int(queue_row["pending"] or 0), "failed": int(queue_row["failed"] or 0),
            "sent": int(queue_row["sent"] or 0), "exhausted": exhausted, "sent_today": sent_today,
            "max_attempts": max_attempts,
        },
        "problems": problem_items,
        "logs": log_items,
        "generated_at": iso(now),
    }


@bp.get("/integration")
@admin_required
def integration_get():
    return jsonify(_integration_payload(get_db()))


@bp.post("/integration/sync-stock")
@admin_required
def integration_sync_stock():
    db = get_db()
    result = sync.run_stock_sync(trigger="manual", blocking=True)
    return jsonify({"result": result, "integration": _integration_payload(db)})


@bp.post("/integration/retry-problems")
@admin_required
def integration_retry_problems():
    db = get_db()
    rows = db.execute(
        "SELECT id FROM orders WHERE export_status IN ('pending', 'failed') ORDER BY created_at ASC"
    ).fetchall()
    succeeded = failed = 0
    errors: list[str] = []
    for row in rows:
        result = sync.export_order(row["id"], manual=True)
        if result.get("ok"):
            succeeded += 1
        else:
            failed += 1
            errors.append(result.get("message") or "Ошибка обмена")
    payload = _integration_payload(db)
    return jsonify({
        "result": {"attempted": len(rows), "succeeded": succeeded, "failed": failed, "errors": errors[:5]},
        "integration": payload,
    })
