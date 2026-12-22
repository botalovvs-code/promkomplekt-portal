"""Аутентификация, сессии, CSRF и проверка ролей."""
from __future__ import annotations

import hmac
import secrets
from functools import wraps

from flask import g, jsonify, request, session

from .db import get_db
from .utils import ApiError


def load_user() -> None:
    """Загружает пользователя из сессии в g.user (вызывается в before_request)."""
    g.user = None
    user_id = session.get("user_id")
    if not user_id:
        return
    db = get_db()
    row = db.execute(
        "SELECT u.*, c.name AS company_name, c.is_active AS company_active, c.price_list_id AS company_price_list_id, "
        "c.discount_percent AS company_discount_percent, c.manager_id AS company_manager_id "
        "FROM users u LEFT JOIN companies c ON c.id = u.company_id WHERE u.id = ?",
        (user_id,),
    ).fetchone()
    if not row or not row["is_active"]:
        session.clear()
        return
    if row["role"] == "client" and (not row["company_id"] or not row["company_active"]):
        session.clear()
        return
    g.user = row


def csrf_protect():
    """Проверяет CSRF-токен для изменяющих запросов (кроме login и 1С webhook)."""
    if request.method not in ("POST", "PUT", "PATCH", "DELETE"):
        return None
    if not request.path.startswith("/api/"):
        return None
    if request.path in ("/api/auth/login",) or request.path.startswith("/api/integrations/"):
        return None
    if g.get("user") is None:
        return None
    expected = session.get("csrf_token", "")
    provided = request.headers.get("X-CSRF-Token", "")
    if not expected or not provided or not hmac.compare_digest(str(expected), str(provided)):
        return jsonify({"error": {"message": "Сессия устарела. Обновите страницу и повторите действие.",
                                  "code": "csrf_failed"}}), 403
    return None


def ensure_csrf_token() -> str:
    token = session.get("csrf_token")
    if not token:
        token = secrets.token_urlsafe(32)
        session["csrf_token"] = token
    return token


def serialize_user(row) -> dict:
    return {
        "id": row["id"],
        "email": row["email"],
        "role": row["role"],
        "full_name": row["full_name"],
        "phone": row["phone"],
        "position": row["position"],
        "company_id": row["company_id"],
        "company_name": row["company_name"] if "company_name" in row.keys() else None,
    }


def login_required(view):
    @wraps(view)
    def wrapper(*args, **kwargs):
        if g.get("user") is None:
            raise ApiError("Требуется авторизация", 401, "unauthorized")
        return view(*args, **kwargs)
    return wrapper


def client_required(view):
    @wraps(view)
    def wrapper(*args, **kwargs):
        if g.get("user") is None:
            raise ApiError("Требуется авторизация", 401, "unauthorized")
        if g.user["role"] != "client":
            raise ApiError("Раздел доступен только клиентам портала", 403, "forbidden")
        return view(*args, **kwargs)
    return wrapper


def staff_required(view):
    @wraps(view)
    def wrapper(*args, **kwargs):
        if g.get("user") is None:
            raise ApiError("Требуется авторизация", 401, "unauthorized")
        if g.user["role"] not in ("manager", "admin"):
            raise ApiError("Раздел доступен только сотрудникам", 403, "forbidden")
        return view(*args, **kwargs)
    return wrapper


def admin_required(view):
    @wraps(view)
    def wrapper(*args, **kwargs):
        if g.get("user") is None:
            raise ApiError("Требуется авторизация", 401, "unauthorized")
        if g.user["role"] != "admin":
            raise ApiError("Действие доступно только администратору", 403, "forbidden")
        return view(*args, **kwargs)
    return wrapper


def is_admin() -> bool:
    return g.get("user") is not None and g.user["role"] == "admin"


def allowed_company_ids_clause(column: str = "c.manager_id") -> tuple[str, list]:
    """SQL-условие видимости клиентов/заказов для текущего сотрудника."""
    if is_admin():
        return "1 = 1", []
    return f"{column} = ?", [g.user["id"]]
