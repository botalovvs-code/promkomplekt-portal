"""Заказы: оформление, статусы, сериализация для клиента и сотрудников."""
from __future__ import annotations

from flask import current_app

from . import pricing
from .db import get_db, immediate, next_sequence
from .utils import ApiError, iso, money, money_sum, utcnow, validate_email, validate_phone

STATUS_ORDER = ["new", "confirmed", "processing", "ready", "shipped", "delivered", "cancelled"]

STATUS_META = {
    "new": {"label": "Новый", "description": "Заказ получен и ожидает подтверждения менеджером."},
    "confirmed": {"label": "Подтверждён", "description": "Менеджер подтвердил состав и сроки поставки."},
    "processing": {"label": "В сборке", "description": "Склад комплектует и упаковывает позиции заказа."},
    "ready": {"label": "Готов к отгрузке", "description": "Заказ собран и ожидает отгрузки или самовывоза."},
    "shipped": {"label": "Отгружен", "description": "Заказ передан транспортной компании."},
    "delivered": {"label": "Доставлен", "description": "Заказ получен покупателем, документы закрыты."},
    "cancelled": {"label": "Отменён", "description": "Заказ отменён. Свяжитесь с менеджером при вопросах."},
}

ALLOWED_TRANSITIONS = {
    "new": ["confirmed", "cancelled"],
    "confirmed": ["processing", "cancelled"],
    "processing": ["ready", "cancelled"],
    "ready": ["shipped", "cancelled"],
    "shipped": ["delivered"],
    "delivered": [],
    "cancelled": [],
}

EXPORT_META = {
    "pending": {"label": "В очереди", "description": "Заказ ожидает отправки в 1С:УТ."},
    "sent": {"label": "Передан в 1С", "description": "Заказ успешно создан в 1С:УТ."},
    "failed": {"label": "Ошибка отправки", "description": "Не удалось передать заказ в 1С:УТ."},
}

DELIVERY_META = {
    "pickup": "Самовывоз со склада",
    "delivery": "Доставка до адреса",
}

SOURCE_META = {
    "portal": "B2B-портал",
    "manager": "Менеджер",
    "1c": "1С:УТ",
    "system": "Система",
}


def status_label(status: str) -> str:
    return STATUS_META.get(status, {}).get("label", status)


def export_label(status: str) -> str:
    return EXPORT_META.get(status, {}).get("label", status)


def get_cart_rows_priced(db, user_id: int, price_list_id: int):
    """Позиции корзины с ценами прайс-листа (без персональной скидки)."""
    return db.execute(
        "SELECT ci.qty, ci.added_at, p.id AS product_id, p.sku, p.name, p.brand, p.unit, p.category_id, "
        "p.is_active, COALESCE(pli.price, p.base_price) AS list_price, COALESCE(s.qty, 0) AS stock_qty "
        "FROM cart_items ci JOIN products p ON p.id = ci.product_id "
        "LEFT JOIN price_list_items pli ON pli.product_id = p.id AND pli.price_list_id = ? "
        "LEFT JOIN stock s ON s.product_id = p.id "
        "WHERE ci.user_id = ? ORDER BY ci.added_at, p.id",
        (price_list_id, user_id),
    ).fetchall()


def create_order(user, data: dict) -> dict:
    """Создаёт заказ из корзины и сразу пытается передать его в 1С."""
    db = get_db()
    cfg = current_app.config
    company = pricing.get_company_pricing(db, user["company_id"])
    if not company or not company["is_active"]:
        raise ApiError("Компания неактивна. Обратитесь к менеджеру.", 403, "company_inactive")

    payload = data if isinstance(data, dict) else {}
    contact_name = _required(payload, "contact_name", "Контактное лицо", 2, 120)
    contact_phone_raw = str(payload.get("contact_phone") or "").strip()
    if not contact_phone_raw:
        raise ApiError("Укажите контактный телефон", 400, "validation_error", {"contact_phone": "Обязательное поле"})
    contact_phone = validate_phone(contact_phone_raw, "contact_phone")
    contact_email = validate_email(str(payload.get("contact_email") or "").strip(), "contact_email", required=False)
    delivery_method = str(payload.get("delivery_method") or "").strip()
    if delivery_method not in ("pickup", "delivery"):
        raise ApiError("Выберите способ получения заказа", 400, "validation_error", {"delivery_method": "Выберите способ получения"})
    delivery_address = str(payload.get("delivery_address") or "").strip()
    if delivery_method == "delivery":
        if len(delivery_address) < 5:
            raise ApiError("Укажите адрес доставки", 400, "validation_error", {"delivery_address": "Укажите адрес доставки"})
        if len(delivery_address) > 300:
            raise ApiError("Адрес доставки слишком длинный", 400, "validation_error", {"delivery_address": "Не более 300 символов"})
    else:
        delivery_address = None
    comment = str(payload.get("comment") or "").strip()
    if len(comment) > 1000:
        raise ApiError("Комментарий не должен превышать 1000 символов", 400, "validation_error", {"comment": "Не более 1000 символов"})
    comment = comment or None

    rows = [r for r in get_cart_rows_priced(db, user["id"], company["price_list_id"]) if r["is_active"]]
    if not rows:
        raise ApiError("Корзина пуста — добавьте товары перед оформлением", 400, "cart_empty")

    discount = float(company["discount_percent"])
    items = []
    for row in rows:
        list_price = money(row["list_price"])
        price = pricing.effective_price(list_price, discount)
        qty = int(row["qty"])
        items.append({
            "product_id": row["product_id"], "sku": row["sku"], "name": row["name"], "brand": row["brand"],
            "unit": row["unit"], "qty": qty, "price": price, "list_price": list_price,
            "discount_percent": discount, "line_total": money(price * qty), "stock_qty_at_order": int(row["stock_qty"] or 0),
        })
    subtotal = money_sum(i["line_total"] for i in items)
    delivery_fee = float(cfg.get("DELIVERY_FEE", 950.0))
    delivery_free_from = float(cfg.get("DELIVERY_FREE_FROM", 30000.0))
    if delivery_method == "pickup" or subtotal >= delivery_free_from:
        delivery_cost = 0.0
    else:
        delivery_cost = money(delivery_fee)
    total = money(subtotal + delivery_cost)
    now = utcnow()

    with immediate(db):
        seq = next_sequence(db, "order")
        order_number = f"ORD-{now.year}-{seq:05d}"
        invoice_number = f"СЧ-{now.year}-{seq:05d}"
        cur = db.execute(
            "INSERT INTO orders(order_number, invoice_number, company_id, created_by, manager_id, status, contact_name, "
            "contact_phone, contact_email, delivery_method, delivery_address, comment, price_list_name, discount_percent, "
            "subtotal, delivery_cost, total_amount, currency, export_status, export_attempts, export_next_at, created_at, updated_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (order_number, invoice_number, company["id"], user["id"], company["manager_id"], "new", contact_name,
             contact_phone, contact_email or None, delivery_method, delivery_address, comment, company["price_list_name"],
             discount, subtotal, delivery_cost, total, "RUB", "pending", 0, iso(now), iso(now), iso(now)),
        )
        order_id = cur.lastrowid
        db.executemany(
            "INSERT INTO order_items(order_id, product_id, sku, name, brand, unit, qty, price, list_price, discount_percent, "
            "line_total, stock_qty_at_order) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            [(order_id, i["product_id"], i["sku"], i["name"], i["brand"], i["unit"], i["qty"], i["price"],
              i["list_price"], i["discount_percent"], i["line_total"], i["stock_qty_at_order"]) for i in items],
        )
        db.execute(
            "INSERT INTO order_status_history(order_id, status, comment, source, changed_by, created_at) "
            "VALUES(?,?,?,?,?,?)",
            (order_id, "new", "Заказ оформлен через B2B-портал.", "portal", user["id"], iso(now)),
        )
        db.execute("DELETE FROM cart_items WHERE user_id = ?", (user["id"],))

    # Автоматическая отправка в 1С: если 1С недоступна, заказ останется в очереди на повтор.
    try:
        from . import sync
        sync.export_order(order_id, manual=True)
    except Exception:  # noqa: BLE001 — заказ уже создан, ошибку зафиксирует журнал
        current_app.logger.exception("Не удалось выполнить немедленный экспорт заказа %s", order_id)

    return get_order_detail(db, order_id, user)


def _required(data: dict, key: str, label: str, min_len: int, max_len: int) -> str:
    value = str(data.get(key) or "").strip()
    if len(value) < min_len:
        raise ApiError(f"Заполните поле «{label}»", 400, "validation_error", {key: f"Заполните поле «{label}»"})
    if len(value) > max_len:
        raise ApiError(f"Поле «{label}» слишком длинное", 400, "validation_error", {key: f"Не более {max_len} символов"})
    return value


def get_accessible_order(db, order_id: int, user):
    """Возвращает заказ, если он доступен пользователю (своя компания / свой клиент / админ)."""
    row = db.execute(
        "SELECT o.*, c.name AS company_name, c.manager_id AS company_manager_id "
        "FROM orders o JOIN companies c ON c.id = o.company_id WHERE o.id = ?",
        (order_id,),
    ).fetchone()
    if not row:
        raise ApiError("Заказ не найден", 404, "not_found")
    role = user["role"]
    allowed = False
    if role == "admin":
        allowed = True
    elif role == "manager":
        allowed = row["company_manager_id"] == user["id"]
    elif role == "client":
        allowed = row["company_id"] == user["company_id"]
    if not allowed:
        raise ApiError("Заказ не найден", 404, "not_found")
    return row


def change_status(order_id: int, new_status: str, comment: str | None, source: str, changed_by: int | None,
                  strict: bool = True) -> bool:
    """Меняет статус заказа. Возвращает True, если статус изменился."""
    if new_status not in STATUS_META:
        raise ApiError("Неизвестный статус заказа", 400, "validation_error", {"status": "Недопустимый статус"})
    if source not in SOURCE_META:
        raise ApiError("Недопустимый источник статуса", 400, "bad_request")
    comment = (comment or "").strip()[:500] or None
    db = get_db()
    with immediate(db):
        order = db.execute("SELECT id, order_number, status FROM orders WHERE id = ?", (order_id,)).fetchone()
        if not order:
            raise ApiError("Заказ не найден", 404, "not_found")
        current = order["status"]
        if current == new_status:
            return False
        if strict and new_status not in ALLOWED_TRANSITIONS.get(current, []):
            if current in ("delivered", "cancelled"):
                message = f"Заказ в статусе «{status_label(current)}» нельзя изменить"
            else:
                allowed = ", ".join(f"«{status_label(s)}»" for s in ALLOWED_TRANSITIONS[current])
                message = f"Недопустимый переход статуса: из «{status_label(current)}» доступно {allowed}"
            raise ApiError(message, 409, "invalid_transition")
        now = iso()
        db.execute("UPDATE orders SET status = ?, updated_at = ? WHERE id = ?", (new_status, now, order_id))
        db.execute(
            "INSERT INTO order_status_history(order_id, status, comment, source, changed_by, created_at) VALUES(?,?,?,?,?,?)",
            (order_id, new_status, comment, source, changed_by, now),
        )
    db.execute(
        "INSERT INTO sync_log(kind, status, message, order_id, started_at, finished_at) VALUES(?,?,?,?,?,?)",
        ("status", "info",
         f"Заказ {order['order_number']}: статус «{status_label(current)}» → «{status_label(new_status)}»"
         + (" (1С:УТ)" if source == "1c" else ""),
         order_id, now, now),
    )
    return True


def get_order_detail(db, order_id: int, user, order_row=None) -> dict:
    order = order_row or get_accessible_order(db, order_id, user)
    for_staff = user["role"] in ("admin", "manager")
    company = db.execute("SELECT * FROM companies WHERE id = ?", (order["company_id"],)).fetchone()
    items = db.execute("SELECT * FROM order_items WHERE order_id = ? ORDER BY id", (order_id,)).fetchall()
    history = db.execute(
        "SELECT h.*, u.full_name AS changed_by_name FROM order_status_history h "
        "LEFT JOIN users u ON u.id = h.changed_by WHERE h.order_id = ? ORDER BY h.created_at, h.id",
        (order_id,),
    ).fetchall()
    manager = pricing.get_manager(db, order["manager_id"])
    cfg = current_app.config
    vat_rate = float(cfg.get("VAT_RATE", 20.0))
    vat_included = money(order["total_amount"] * vat_rate / (100.0 + vat_rate))
    seller = cfg["SELLER"]

    result = {
        "id": order["id"],
        "order_number": order["order_number"],
        "invoice_number": order["invoice_number"],
        "status": order["status"],
        "status_label": status_label(order["status"]),
        "status_description": STATUS_META.get(order["status"], {}).get("description", ""),
        "created_at": order["created_at"],
        "updated_at": order["updated_at"],
        "company": {
            "id": company["id"], "name": company["name"], "inn": company["inn"], "kpp": company["kpp"],
            "legal_address": company["legal_address"], "phone": company["phone"], "email": company["email"],
            "contact_person": company["contact_person"],
        },
        "customer": {
            "contact_name": order["contact_name"], "contact_phone": order["contact_phone"],
            "contact_email": order["contact_email"], "delivery_method": order["delivery_method"],
            "delivery_label": DELIVERY_META.get(order["delivery_method"], order["delivery_method"]),
            "delivery_address": order["delivery_address"], "comment": order["comment"],
        },
        "manager": manager,
        "items": [{
            "id": it["id"], "product_id": it["product_id"], "sku": it["sku"], "name": it["name"],
            "brand": it["brand"], "unit": it["unit"], "qty": it["qty"], "price": it["price"],
            "list_price": it["list_price"], "discount_percent": it["discount_percent"],
            "line_total": it["line_total"], "stock_qty_at_order": it["stock_qty_at_order"],
        } for it in items],
        "items_count": len(items),
        "total_units": sum(int(it["qty"]) for it in items),
        "price_list_name": order["price_list_name"],
        "discount_percent": order["discount_percent"],
        "subtotal": order["subtotal"],
        "delivery_cost": order["delivery_cost"],
        "total_amount": order["total_amount"],
        "currency": order["currency"],
        "vat_rate": vat_rate,
        "vat_included": vat_included,
        "pickup_address": seller["warehouse_address"],
        "status_history": [{
            "status": h["status"], "status_label": status_label(h["status"]), "comment": h["comment"],
            "source": h["source"], "source_label": SOURCE_META.get(h["source"], h["source"]),
            "changed_by_name": h["changed_by_name"], "created_at": h["created_at"],
        } for h in history],
        "allowed_transitions": [],
        "is_staff": for_staff,
    }
    if for_staff:
        result["export"] = {
            "status": order["export_status"],
            "label": export_label(order["export_status"]),
            "description": EXPORT_META.get(order["export_status"], {}).get("description", ""),
            "attempts": order["export_attempts"],
            "error": order["export_error"],
            "onec_order_id": order["onec_order_id"],
            "onec_number": order["onec_number"],
            "exported_at": order["exported_at"],
            "next_attempt_at": order["export_next_at"],
            "max_attempts": int(current_app.config.get("ONEC_MAX_EXPORT_ATTEMPTS", 8)),
        }
        result["allowed_transitions"] = [
            {"value": s, "label": status_label(s)} for s in ALLOWED_TRANSITIONS.get(order["status"], [])
        ]
    return result


def order_payload_for_1c(db, order_id: int) -> dict:
    """JSON-документ заказа для передачи в 1С:УТ."""
    cfg = current_app.config
    order = db.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
    if not order:
        raise ApiError("Заказ не найден", 404, "not_found")
    company = db.execute("SELECT * FROM companies WHERE id = ?", (order["company_id"],)).fetchone()
    manager = db.execute("SELECT id, full_name, email, phone FROM users WHERE id = ?", (order["manager_id"],)).fetchone()
    items = db.execute("SELECT * FROM order_items WHERE order_id = ? ORDER BY id", (order_id,)).fetchall()
    vat_rate = float(cfg.get("VAT_RATE", 20.0))
    vat_included = money(order["total_amount"] * vat_rate / (100.0 + vat_rate))
    seller = cfg["SELLER"]
    return {
        "portalOrderId": order["id"],
        "orderNumber": order["order_number"],
        "invoiceNumber": order["invoice_number"],
        "createdAt": order["created_at"],
        "seller": {"name": seller["name"], "inn": seller["inn"], "kpp": seller["kpp"]},
        "company": {
            "onecId": company["onec_id"], "name": company["name"], "inn": company["inn"], "kpp": company["kpp"],
            "legalAddress": company["legal_address"],
        },
        "customer": {
            "contactName": order["contact_name"], "phone": order["contact_phone"], "email": order["contact_email"],
        },
        "manager": {
            "fullName": manager["full_name"] if manager else None,
            "email": manager["email"] if manager else None,
            "phone": manager["phone"] if manager else None,
        },
        "delivery": {
            "method": order["delivery_method"],
            "address": order["delivery_address"],
            "warehouse": seller["warehouse_address"] if order["delivery_method"] == "pickup" else None,
        },
        "payment": {
            "currency": order["currency"], "subtotal": order["subtotal"], "deliveryCost": order["delivery_cost"],
            "total": order["total_amount"], "vatRate": vat_rate, "vatIncluded": vat_included,
            "priceList": order["price_list_name"], "discountPercent": order["discount_percent"],
            "pricesIncludeVat": True,
        },
        "comment": order["comment"],
        "items": [{
            "sku": it["sku"], "name": it["name"], "brand": it["brand"], "unit": it["unit"],
            "quantity": it["qty"], "price": it["price"], "listPrice": it["list_price"],
            "discountPercent": it["discount_percent"], "sum": it["line_total"],
        } for it in items],
    }
