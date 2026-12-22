"""Фабрика приложения B2B-портала «ПромКомплект»."""
from __future__ import annotations

import logging
from datetime import timedelta

from flask import Flask, abort, jsonify, request, send_from_directory
from werkzeug.exceptions import HTTPException

from .auth import csrf_protect, load_user
from .config import BASE_DIR, build_config
from .db import close_db, get_db, init_schema
from .seed import seed_database
from .sync import start_scheduler
from .utils import ApiError, iso


def create_app(test_config: dict | None = None) -> Flask:
    config = build_config(test_config)
    static_dir = str(BASE_DIR / "portal" / "static")
    app = Flask(__name__, static_folder=static_dir, static_url_path="/static")
    app.config.update(config)
    if isinstance(app.config.get("PERMANENT_SESSION_LIFETIME"), (int, float)):
        app.config["PERMANENT_SESSION_LIFETIME"] = timedelta(seconds=app.config["PERMANENT_SESSION_LIFETIME"])
    app.json.ensure_ascii = False
    app.json.sort_keys = False

    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")

    # --- База данных и первичное наполнение ---
    if app.config.get("SEED_ON_FIRST_RUN", True):
        seed_database(app.config["DATABASE"])
    else:
        from .db import connect
        conn = connect(app.config["DATABASE"])
        try:
            init_schema(conn)
        finally:
            conn.close()

    # --- Blueprints ---
    from .api.admin import bp as admin_bp
    from .api.auth import bp as auth_bp
    from .api.cart import bp as cart_bp
    from .api.catalog import bp as catalog_bp
    from .api.orders import bp as orders_bp
    from .api.profile import bp as profile_bp
    from .api.webhook import bp as webhook_bp

    for blueprint in (auth_bp, catalog_bp, cart_bp, orders_bp, profile_bp, admin_bp, webhook_bp):
        app.register_blueprint(blueprint)

    app.teardown_appcontext(close_db)

    # --- Хуки ---
    @app.before_request
    def _before():
        load_user()
        return csrf_protect()

    @app.after_request
    def _security_headers(response):
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "same-origin")
        response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
            "font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
        )
        return response

    # --- Обработка ошибок ---
    @app.errorhandler(ApiError)
    def _api_error(error: ApiError):
        return error.to_response()

    @app.errorhandler(HTTPException)
    def _http_error(error: HTTPException):
        if request.path.startswith("/api/"):
            messages = {
                404: "Ресурс не найден", 405: "Метод не поддерживается", 413: "Слишком большой запрос",
            }
            return jsonify({"error": {"message": messages.get(error.code, error.description or "Ошибка запроса"),
                                      "code": "http_error"}}), error.code
        return error

    @app.errorhandler(Exception)
    def _unexpected_error(error: Exception):
        if isinstance(error, HTTPException):
            return _http_error(error)
        app.logger.exception("Необработанная ошибка запроса")
        if request.path.startswith("/api/"):
            return jsonify({"error": {"message": "Внутренняя ошибка сервера. Попробуйте ещё раз.", "code": "server_error"}}), 500
        return "Внутренняя ошибка сервера", 500

    # --- Служебные и SPA-маршруты ---
    @app.get("/api/health")
    def health():
        db_ok = True
        try:
            get_db().execute("SELECT 1").fetchone()
        except Exception:  # noqa: BLE001
            db_ok = False
        return jsonify({"status": "ok" if db_ok else "degraded", "database": db_ok,
                        "onec_mode": app.config.get("ONEC_MODE"), "time": iso()}), (200 if db_ok else 503)

    @app.get("/")
    def index_root():
        return _serve_index()

    @app.get("/<path:path>")
    def index_catch_all(path: str):
        if path.startswith("api/") or path.startswith("static/"):
            abort(404)
        return _serve_index()

    def _serve_index():
        response = send_from_directory(static_dir, "index.html")
        response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
        return response

    # --- Планировщик синхронизации с 1С ---
    if app.config.get("SCHEDULER_ENABLED") and not app.config.get("TESTING"):
        start_scheduler(app)

    return app
