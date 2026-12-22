"""Расчёт персональных цен: прайс-лист компании + индивидуальная скидка."""
from __future__ import annotations

from decimal import Decimal

from .utils import money


def effective_price(list_price, discount_percent) -> float:
    """Цена для клиента: цена прайс-листа минус скидка компании (включительно)."""
    list_dec = Decimal(str(list_price))
    discount = Decimal(str(discount_percent))
    return money(list_dec * (Decimal("100") - discount) / Decimal("100"))


def get_company_pricing(db, company_id: int):
    """Компания вместе с назначенным прайс-листом."""
    return db.execute(
        "SELECT c.*, pl.name AS price_list_name, pl.price_multiplier, pl.description AS price_list_description, "
        "pl.default_discount_percent AS price_list_default_discount "
        "FROM companies c JOIN price_lists pl ON pl.id = c.price_list_id WHERE c.id = ?",
        (company_id,),
    ).fetchone()


def get_manager(db, manager_id: int, company_id: int | None = None):
    """Публичные контакты персонального менеджера."""
    row = db.execute(
        "SELECT id, full_name, email, phone, position FROM users WHERE id = ? AND role IN ('manager', 'admin')",
        (manager_id,),
    ).fetchone()
    if not row:
        return None
    return {
        "id": row["id"],
        "full_name": row["full_name"],
        "email": row["email"],
        "phone": row["phone"],
        "position": row["position"] or "Персональный менеджер",
    }
