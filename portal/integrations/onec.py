"""Адаптеры интеграции с 1С:УТ.

ONEC_MODE=mock — встроенный эмулятор 1С (данные в таблицах mock_1c_*).
ONEC_MODE=http — обмен с HTTP-сервисом 1С:УТ (JSON over HTTP, Basic Auth).
"""
from __future__ import annotations

import base64
import http.client
import json
import random
import urllib.error
import urllib.parse
import urllib.request

from ..db import connect, immediate
from ..utils import iso


class OneCError(Exception):
    """Ошибка обмена с 1С."""


class MockOneCAdapter:
    """Эмулятор 1С:УТ для демонстрации и тестов.

    Хранит «остатки» в таблице mock_1c_stock и заказы в mock_1c_orders.
    При каждом запросе остатков часть quantity меняется, чтобы синхронизация
    была наглядной.
    """

    mode = "mock"

    def __init__(self, database_path: str):
        self.database_path = database_path

    def fetch_stock(self) -> list[dict]:
        conn = connect(self.database_path)
        try:
            with immediate(conn):
                rows = [dict(r) for r in conn.execute("SELECT sku, quantity FROM mock_1c_stock ORDER BY sku")]
                if not rows:
                    raise OneCError("В 1С:УТ не найдено ни одной позиции номенклатуры")
                rng = random.Random()
                changed = rng.sample(rows, max(1, len(rows) // 22))
                ts = iso()
                for row in changed:
                    qty = int(row["quantity"])
                    if rng.random() < 0.08:
                        qty = 0
                    elif qty == 0 and rng.random() < 0.25:
                        qty = rng.randint(5, 40)
                    else:
                        qty = max(0, min(999, qty + rng.randint(-25, 35)))
                    conn.execute(
                        "UPDATE mock_1c_stock SET quantity = ?, updated_at = ? WHERE sku = ?",
                        (qty, ts, row["sku"]),
                    )
                rows = [dict(r) for r in conn.execute("SELECT sku, quantity FROM mock_1c_stock")]
        finally:
            conn.close()
        return [{"sku": r["sku"], "quantity": int(r["quantity"])} for r in rows]

    def create_order(self, payload: dict) -> dict:
        conn = connect(self.database_path)
        try:
            with immediate(conn):
                order_number = payload["orderNumber"]
                existing = conn.execute(
                    "SELECT onec_order_id, onec_number FROM mock_1c_orders WHERE order_number = ?",
                    (order_number,),
                ).fetchone()
                if existing:
                    return {"orderId": existing["onec_order_id"], "number": existing["onec_number"]}
                cur = conn.execute(
                    "INSERT INTO mock_1c_orders(portal_order_id, order_number, onec_order_id, onec_number, payload, "
                    "total, status, created_at) VALUES(?,?,?,?,?,?,?,?)",
                    (
                        payload.get("portalOrderId"), order_number, "pending", "pending",
                        json.dumps(payload, ensure_ascii=False), float(payload.get("payment", {}).get("total", 0)),
                        "new", iso(),
                    ),
                )
                mock_id = cur.lastrowid
                onec_order_id = f"ut-mock-{mock_id:06d}"
                onec_number = f"УТ-{100000 + mock_id:06d}"
                conn.execute(
                    "UPDATE mock_1c_orders SET onec_order_id = ?, onec_number = ? WHERE id = ?",
                    (onec_order_id, onec_number, mock_id),
                )
                return {"orderId": onec_order_id, "number": onec_number}
        finally:
            conn.close()


class HttpOneCAdapter:
    """Обмен с HTTP-сервисом 1С:УТ. Контракт описан в docs/1C_INTEGRATION.md."""

    mode = "http"

    def __init__(self, base_url: str, user: str = "", password: str = "", stock_path: str = "/hs/portal/v1/stock",
                 order_path: str = "/hs/portal/v1/orders", timeout: int = 20):
        if not base_url:
            raise OneCError("Не задан адрес ONEC_BASE_URL для режима http")
        self.base_url = base_url.rstrip("/")
        self.user = user
        self.password = password
        self.stock_path = stock_path or "/hs/portal/v1/stock"
        self.order_path = order_path or "/hs/portal/v1/orders"
        self.timeout = timeout

    def _open(self, request, timeout):
        """Точка вызова HTTP-транспорта (в тестах подменяется без реальных сокетов)."""
        return urllib.request.urlopen(request, timeout=timeout)

    def _request(self, method: str, path: str, payload: dict | None = None, params: dict | None = None,
                 extra_headers: dict | None = None):
        url = self.base_url + "/" + path.lstrip("/")
        if params:
            url += "?" + urllib.parse.urlencode(params)
        headers = {"Accept": "application/json", "X-Portal-Source": "promkomplekt-b2b"}
        data = None
        if payload is not None:
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json; charset=utf-8"
        if self.user:
            token = base64.b64encode(f"{self.user}:{self.password}".encode("utf-8")).decode("ascii")
            headers["Authorization"] = f"Basic {token}"
        if extra_headers:
            headers.update(extra_headers)

        # GET-запросы безопасно повторить один раз при обрыве соединения (актуально для 1С).
        # POST не повторяем здесь: повтором управляет очередь экспорта с Idempotency-Key.
        attempts = 2 if method.upper() == "GET" else 1
        raw = b""
        last_error: Exception | None = None
        for attempt in range(attempts):
            request = urllib.request.Request(url, data=data, headers=headers, method=method)
            try:
                with self._open(request, self.timeout) as response:
                    raw = response.read()
                break
            except urllib.error.HTTPError as exc:
                detail = ""
                try:
                    body = exc.read().decode("utf-8", errors="replace")
                    try:
                        parsed = json.loads(body)
                        detail = str(parsed.get("error") or parsed.get("message") or parsed.get("errorMessage") or "")
                    except (ValueError, AttributeError):
                        detail = body.strip()
                except Exception:
                    detail = ""
                finally:
                    try:
                        exc.close()
                    except Exception:
                        pass
                message = f"1С: HTTP {exc.code}"
                if detail:
                    message += f" — {detail[:300]}"
                raise OneCError(message) from exc
            except urllib.error.URLError as exc:
                last_error = exc
                if attempt + 1 < attempts:
                    continue
                reason = getattr(exc, "reason", exc)
                raise OneCError(f"Нет соединения с 1С: {reason}") from exc
            except TimeoutError as exc:
                raise OneCError("1С: превышено время ожидания ответа") from exc
            except (http.client.HTTPException, ConnectionError, OSError) as exc:
                last_error = exc
                if attempt + 1 < attempts:
                    continue
                raise OneCError(f"Нет соединения с 1С: {exc}") from exc
        else:  # pragma: no cover - защита на случай изменения логики цикла
            raise OneCError(f"Нет соединения с 1С: {last_error}")
        if not raw:
            return {}
        try:
            return json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as exc:
            raise OneCError("1С вернула ответ в неожиданном формате (ожидался JSON)") from exc

    def fetch_stock(self) -> list[dict]:
        data = self._request("GET", self.stock_path)
        items = data.get("items") if isinstance(data, dict) else data
        if not isinstance(items, list):
            raise OneCError("1С: в ответе остатков отсутствует массив items")
        result = []
        for item in items:
            if not isinstance(item, dict):
                continue
            sku = item.get("sku") or item.get("article") or item.get("Артикул")
            qty = item.get("quantity")
            if qty is None:
                qty = item.get("qty", item.get("stock"))
            if qty is None:
                qty = item.get("Количество", item.get("Остаток"))
            if not sku or qty is None:
                continue
            try:
                quantity = int(float(qty))
            except (TypeError, ValueError):
                continue
            result.append({"sku": str(sku), "quantity": max(0, quantity)})
        if not result:
            raise OneCError("1С вернула пустой список остатков — синхронизация отменена")
        return result

    def create_order(self, payload: dict) -> dict:
        data = self._request(
            "POST", self.order_path, payload=payload,
            extra_headers={"Idempotency-Key": str(payload.get("orderNumber", ""))},
        )
        if not isinstance(data, dict):
            raise OneCError("1С вернула некорректный ответ при создании заказа")
        order_id = data.get("orderId") or data.get("id") or data.get("order_id") or data.get("Ссылка")
        number = data.get("number") or data.get("orderNumber") or data.get("Номер") or order_id
        if not order_id:
            raise OneCError("1С не вернула идентификатор созданного заказа (orderId)")
        return {"orderId": str(order_id), "number": str(number)}


def get_adapter(config) -> MockOneCAdapter | HttpOneCAdapter:
    mode = (config.get("ONEC_MODE") or "mock").strip().lower()
    if mode == "mock":
        return MockOneCAdapter(config["DATABASE"])
    if mode == "http":
        return HttpOneCAdapter(
            base_url=config.get("ONEC_BASE_URL", ""),
            user=config.get("ONEC_USER", ""),
            password=config.get("ONEC_PASSWORD", ""),
            stock_path=config.get("ONEC_STOCK_PATH", "/hs/portal/v1/stock"),
            order_path=config.get("ONEC_ORDER_PATH", "/hs/portal/v1/orders"),
            timeout=int(config.get("ONEC_TIMEOUT_SECONDS", 20)),
        )
    raise OneCError(f"Неизвестный режим интеграции ONEC_MODE={mode!r}. Допустимо: mock или http")
