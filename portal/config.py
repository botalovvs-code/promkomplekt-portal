"""Конфигурация портала. Значения читаются из переменных окружения."""
from __future__ import annotations

import os
import secrets
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DEFAULT_DATA_DIR = BASE_DIR / "data"

SELLER_INFO = {
    "name": "ООО «ПромКомплект»",
    "short_name": "ПромКомплект",
    "inn": "7712345678",
    "kpp": "771201001",
    "ogrn": "1157746123456",
    "legal_address": "115280, г. Москва, ул. Автозаводская, д. 17, стр. 2",
    "warehouse_address": "115280, г. Москва, ул. Автозаводская, д. 17, стр. 2, склад № 4 (погрузка со двора)",
    "phone": "+7 (495) 120-45-10",
    "email": "info@promkomplekt.ru",
    "bank_name": "ПАО «Промышленный банк»",
    "bik": "044525000",
    "corr_account": "30101810100000000000",
    "settlement_account": "40702810900000012345",
    "director": "Соколова Елена Викторовна",
    "accountant": "Лебедева Ольга Сергеевна",
}


def _env_bool(name: str, default: bool) -> bool:
    value = os.environ.get(name)
    if value is None:
        return default
    return value.strip().lower() in ("1", "true", "yes", "on")


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, "").strip())
    except (TypeError, ValueError):
        return default


def _secret_key(data_dir: Path) -> str:
    env_key = os.environ.get("SECRET_KEY", "").strip()
    if env_key:
        return env_key
    key_file = data_dir / "secret.key"
    if key_file.exists():
        value = key_file.read_text(encoding="utf-8").strip()
        if value:
            return value
    value = secrets.token_hex(32)
    data_dir.mkdir(parents=True, exist_ok=True)
    key_file.write_text(value, encoding="utf-8")
    return value


def _load_dotenv(path: Path) -> None:
    """Минимальная загрузка .env без внешних зависимостей (существующие переменные окружения приоритетнее)."""
    if not path.exists():
        return
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return
    for raw in lines:
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        if key and key.replace("_", "").isalnum():
            os.environ.setdefault(key, value)


def build_config(test_config: dict | None = None) -> dict:
    _load_dotenv(BASE_DIR / ".env")
    data_dir = Path(os.environ.get("PORTAL_DATA_DIR", str(DEFAULT_DATA_DIR))).resolve()
    data_dir.mkdir(parents=True, exist_ok=True)

    stock_interval = max(60, _env_int("ONEC_STOCK_SYNC_INTERVAL_SECONDS", 3600))
    config = {
        "BASE_DIR": str(BASE_DIR),
        "DATA_DIR": str(data_dir),
        "DATABASE": os.environ.get("PORTAL_DB") or str(data_dir / "portal.db"),
        "SECRET_KEY": _secret_key(data_dir),
        "SESSION_COOKIE_NAME": "promkomplekt_session",
        "SESSION_COOKIE_HTTPONLY": True,
        "SESSION_COOKIE_SAMESITE": "Lax",
        "SESSION_COOKIE_SECURE": _env_bool("SESSION_COOKIE_SECURE", False),
        "PERMANENT_SESSION_LIFETIME": 60 * 60 * 24 * 7,
        "JSON_AS_ASCII": False,
        "MAX_CONTENT_LENGTH": 1024 * 1024,
        # Демо-режим: показывает тестовые доступы на странице входа. В продакшене выключить.
        "PORTAL_DEMO": _env_bool("PORTAL_DEMO", True),
        "SCHEDULER_ENABLED": _env_bool("SCHEDULER_ENABLED", True),
        "SEED_ON_FIRST_RUN": _env_bool("SEED_ON_FIRST_RUN", True),
        # Интеграция с 1С:УТ
        "ONEC_MODE": os.environ.get("ONEC_MODE", "mock").strip().lower() or "mock",
        "ONEC_BASE_URL": os.environ.get("ONEC_BASE_URL", "").strip().rstrip("/"),
        "ONEC_USER": os.environ.get("ONEC_USER", ""),
        "ONEC_PASSWORD": os.environ.get("ONEC_PASSWORD", ""),
        "ONEC_STOCK_PATH": os.environ.get("ONEC_STOCK_PATH", "/hs/portal/v1/stock"),
        "ONEC_ORDER_PATH": os.environ.get("ONEC_ORDER_PATH", "/hs/portal/v1/orders"),
        "ONEC_TIMEOUT_SECONDS": max(2, _env_int("ONEC_TIMEOUT_SECONDS", 20)),
        "ONEC_STOCK_SYNC_INTERVAL_SECONDS": stock_interval,
        "ONEC_WORKER_INTERVAL_SECONDS": max(5, _env_int("ONEC_WORKER_INTERVAL_SECONDS", 30)),
        "ONEC_MAX_EXPORT_ATTEMPTS": max(1, _env_int("ONEC_MAX_EXPORT_ATTEMPTS", 8)),
        "ONEC_WEBHOOK_SECRET": os.environ.get("ONEC_WEBHOOK_SECRET", "").strip(),
        # Коммерческие условия
        "DELIVERY_FEE": 950.0,
        "DELIVERY_FREE_FROM": 30000.0,
        "VAT_RATE": 20.0,
        "SELLER": dict(SELLER_INFO),
        "TESTING": False,
    }
    if test_config:
        config.update(test_config)
    # Позволяем переопределить данные продавца через окружение в продакшене
    for key in list(SELLER_INFO.keys()):
        env_name = f"SELLER_{key.upper()}"
        if os.environ.get(env_name):
            config["SELLER"][key] = os.environ[env_name]
    return config
