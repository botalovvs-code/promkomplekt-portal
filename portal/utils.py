"""Вспомогательные функции: даты, деньги, ошибки API, валидация."""
from __future__ import annotations

import re
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP

from flask import jsonify


class ApiError(Exception):
    """Ошибка бизнес-логики, которая возвращается клиенту как JSON."""

    def __init__(self, message: str, status: int = 400, code: str = "bad_request", fields: dict | None = None):
        super().__init__(message)
        self.message = message
        self.status = status
        self.code = code
        self.fields = fields or {}

    def to_response(self):
        payload = {"error": {"message": self.message, "code": self.code}}
        if self.fields:
            payload["error"]["fields"] = self.fields
        return jsonify(payload), self.status


def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


def iso(dt: datetime | None = None) -> str:
    return (dt or utcnow()).astimezone(timezone.utc).replace(microsecond=0).isoformat()


def parse_iso(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except (ValueError, TypeError):
        return None


def money(value) -> float:
    """Округление денежных величин до копеек (половина вверх)."""
    if value is None:
        return 0.0
    return float(Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def money_sum(values) -> float:
    total = Decimal("0")
    for value in values:
        total += Decimal(str(value))
    return money(total)


def fmt_money(value) -> str:
    """12345.6 -> '12 345,60'"""
    return f"{money(value):,.2f}".replace(",", "\u00a0").replace(".", ",")


def round_qty(value, default=None):
    if value is None or value == "":
        return default
    if isinstance(value, bool):
        raise ValueError("Некорректное количество")
    try:
        number = int(value)
    except (TypeError, ValueError):
        raise ValueError("Некорректное количество")
    if isinstance(value, float) and not value.is_integer():
        raise ValueError("Количество должно быть целым числом")
    if isinstance(value, str) and not re.fullmatch(r"-?\d+", value.strip()):
        raise ValueError("Количество должно быть целым числом")
    return number


def normalize_text(value: str | None) -> str:
    """Приводит строку к нижнему регистру, ё -> е, схлопывает пробелы."""
    if not value:
        return ""
    result = str(value).lower().replace("ё", "е").replace("\u00a0", " ")
    result = re.sub(r"\s+", " ", result).strip()
    return result


def digits_only(value: str | None) -> str:
    return re.sub(r"\D", "", value or "")


EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]{2,}$")
PHONE_RE = re.compile(r"^[0-9+()\-\s.]{5,30}$")


def validate_email(value: str, field: str = "email", required: bool = True) -> str:
    value = (value or "").strip()
    if not value:
        if required:
            raise ApiError(f"Укажите email ({field})", 400, "validation_error", {field: "Обязательное поле"})
        return ""
    if len(value) > 120 or not EMAIL_RE.match(value):
        raise ApiError("Укажите корректный email", 400, "validation_error", {field: "Некорректный email"})
    return value


def validate_phone(value: str, field: str = "phone", required: bool = True) -> str:
    value = (value or "").strip()
    if not value:
        if required:
            raise ApiError("Укажите телефон", 400, "validation_error", {field: "Обязательное поле"})
        return ""
    if not PHONE_RE.match(value):
        raise ApiError("Укажите корректный телефон", 400, "validation_error", {field: "Некорректный телефон"})
    return value


def require_str(data: dict, key: str, label: str, min_len: int = 1, max_len: int = 255, required: bool = True) -> str:
    raw = data.get(key)
    value = str(raw).strip() if raw is not None else ""
    if not value:
        if required:
            raise ApiError(f"Заполните поле «{label}»", 400, "validation_error", {key: "Обязательное поле"})
        return ""
    if len(value) < min_len:
        raise ApiError(f"Поле «{label}» слишком короткое", 400, "validation_error", {key: "Слишком короткое значение"})
    if len(value) > max_len:
        raise ApiError(f"Поле «{label}» слишком длинное (максимум {max_len} символов)", 400, "validation_error", {key: "Слишком длинное значение"})
    return value


def initials(name: str) -> str:
    parts = [p for p in (name or "").replace("«", " ").replace("»", " ").split() if p]
    letters = [p[0].upper() for p in parts if p[0].isalpha()]
    return "".join(letters[:2]) if letters else "—"
