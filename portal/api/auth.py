"""Авторизация: вход, выход, текущий пользователь, демо-доступы."""
from __future__ import annotations

import secrets

from flask import Blueprint, current_app, jsonify, request, session
from werkzeug.security import check_password_hash

from ..auth import ensure_csrf_token, login_required, serialize_user
from ..db import get_db
from ..utils import ApiError, iso, utcnow

bp = Blueprint("auth", __name__, url_prefix="/api")


@bp.post("/auth/login")
def login():
    data = request.get_json(silent=True) or {}
    email = str(data.get("email") or "").strip().lower()
    password = str(data.get("password") or "")
    if not email or not password:
        raise ApiError("Введите email и пароль", 400, "validation_error")

    db = get_db()
    row = db.execute(
        "SELECT u.*, c.name AS company_name, c.is_active AS company_active "
        "FROM users u LEFT JOIN companies c ON c.id = u.company_id WHERE lower(u.email) = ?",
        (email,),
    ).fetchone()
    if not row or not check_password_hash(row["password_hash"], password):
        raise ApiError("Неверный email или пароль", 401, "invalid_credentials")
    if not row["is_active"] or (row["role"] == "client" and (not row["company_id"] or not row["company_active"])):
        raise ApiError("Доступ к порталу приостановлен. Свяжитесь с вашим менеджером.", 403, "access_suspended")

    session.clear()
    session["user_id"] = row["id"]
    session["csrf_token"] = secrets.token_urlsafe(32)
    session.permanent = True
    db.execute("UPDATE users SET last_login_at = ? WHERE id = ?", (iso(utcnow()), row["id"]))
    return jsonify({"user": serialize_user(row), "csrf_token": session["csrf_token"]})


@bp.post("/auth/logout")
@login_required
def logout():
    session.clear()
    return jsonify({"ok": True})


@bp.get("/auth/me")
@login_required
def me():
    from flask import g
    return jsonify({"user": serialize_user(g.user), "csrf_token": ensure_csrf_token()})


@bp.get("/auth/demo-accounts")
def demo_accounts():
    if not current_app.config.get("PORTAL_DEMO"):
        return jsonify({"items": []})
    return jsonify({"items": [
        {
            "role": "client", "title": "Клиент", "company": "ООО «ТехноПарк»",
            "subtitle": "Прайс-лист «Оптовый», скидка 5%",
            "email": "client@technopark.ru", "password": "client12345",
        },
        {
            "role": "manager", "title": "Персональный менеджер", "company": "Анна Смирнова",
            "subtitle": "Клиенты, заказы, статусы и счета",
            "email": "manager@promkomplekt.ru", "password": "manager12345",
        },
        {
            "role": "admin", "title": "Администратор", "company": "Елена Соколова",
            "subtitle": "Все клиенты, цены и интеграция с 1С",
            "email": "admin@promkomplekt.ru", "password": "admin12345",
        },
    ]})
