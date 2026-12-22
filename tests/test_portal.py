"""Автотесты B2B-портала «ПромКомплект» (unittest, без внешних сервисов).

Запуск:  py -3.13 -m unittest discover -s tests -p "test_*.py" -v
"""
from __future__ import annotations

import base64
import io
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import unittest
import urllib.error
from datetime import timedelta
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from portal import create_app  # noqa: E402
from portal import sync as sync_module  # noqa: E402
from portal.integrations.onec import HttpOneCAdapter, OneCError  # noqa: E402
from portal.seed import seed_database  # noqa: E402
from portal.utils import iso, utcnow  # noqa: E402


def money(value) -> float:
    return float(Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def effective(list_price, discount) -> float:
    return money(Decimal(str(list_price)) * (Decimal("100") - Decimal(str(discount))) / Decimal("100"))


class PortalTestCase(unittest.TestCase):
    template_db = ""
    _tmpdir = None

    @classmethod
    def setUpClass(cls):
        cls._tmpdir = tempfile.TemporaryDirectory()
        cls.template_db = os.path.join(cls._tmpdir.name, "template.db")
        seed_database(cls.template_db)

    @classmethod
    def tearDownClass(cls):
        cls._tmpdir.cleanup()

    def setUp(self):
        self.db_path = os.path.join(self._tmpdir.name, f"{self._testMethodName}.db")
        shutil.copyfile(self.template_db, self.db_path)
        self.app = create_app({
            "DATABASE": self.db_path, "TESTING": True, "SCHEDULER_ENABLED": False,
            "SEED_ON_FIRST_RUN": False, "SECRET_KEY": "test-secret-key",
            "ONEC_MODE": "mock", "ONEC_WEBHOOK_SECRET": "test-webhook", "PORTAL_DEMO": True,
        })
        self.client = self.app.test_client()
        self.csrf = None

    def tearDown(self):
        self.csrf = None

    # ------------------------------------------------------------------ helpers
    def H(self):
        return {"X-CSRF-Token": self.csrf} if self.csrf else {}

    def db_rows(self, sql, params=()):
        con = sqlite3.connect(self.db_path)
        con.row_factory = sqlite3.Row
        try:
            return [dict(r) for r in con.execute(sql, params).fetchall()]
        finally:
            con.close()

    def db_one(self, sql, params=()):
        rows = self.db_rows(sql, params)
        return rows[0] if rows else None

    def db_exec(self, sql, params=()):
        con = sqlite3.connect(self.db_path)
        try:
            con.execute(sql, params)
            con.commit()
        finally:
            con.close()

    def login(self, email, password, expect=200):
        resp = self.client.post("/api/auth/login", json={"email": email, "password": password})
        self.assertEqual(resp.status_code, expect, resp.get_data(as_text=True))
        data = resp.get_json()
        if expect == 200:
            self.csrf = data["csrf_token"]
        return data

    def logout(self):
        if self.csrf:
            resp = self.client.post("/api/auth/logout", headers=self.H())
            self.assertEqual(resp.status_code, 200)
        self.csrf = None

    def login_client(self, company_id=1):
        user = self.db_one(
            "SELECT email FROM users WHERE company_id = ? AND role = 'client' AND is_active = 1 ORDER BY id LIMIT 1",
            (company_id,),
        )
        self.assertTrue(user, f"no client user for company {company_id}")
        self.login(user["email"], "client12345")
        return user

    def login_admin(self):
        return self.login("admin@promkomplekt.ru", "admin12345")

    def login_manager(self, email="manager@promkomplekt.ru"):
        return self.login(email, "manager12345")

    def product(self, sku):
        row = self.db_one("SELECT * FROM products WHERE sku = ?", (sku,))
        self.assertIsNotNone(row, f"product {sku} not found")
        return row

    def client_pricing(self, company_id=1):
        row = self.db_one(
            "SELECT c.id AS company_id, c.discount_percent, c.price_list_id, pl.price_multiplier "
            "FROM companies c JOIN price_lists pl ON pl.id = c.price_list_id WHERE c.id = ?",
            (company_id,),
        )
        return row

    def expected_price(self, sku, company_id=1):
        prod = self.product(sku)
        cp = self.client_pricing(company_id)
        list_price = money(prod["base_price"] * cp["price_multiplier"])
        return effective(list_price, cp["discount_percent"]), list_price

    def add_item(self, product_id, qty=1, expect=200):
        resp = self.client.post("/api/cart/items", json={"product_id": product_id, "qty": qty}, headers=self.H())
        self.assertEqual(resp.status_code, expect, resp.get_data(as_text=True))
        return resp.get_json()

    def order_payload(self, **overrides):
        payload = {
            "contact_name": "Максим Карпов", "contact_phone": "+7 (916) 240-18-55",
            "contact_email": "client@technopark.ru", "delivery_method": "pickup",
            "delivery_address": "", "comment": "Тестовый заказ",
        }
        payload.update(overrides)
        return payload

    def place_order(self, items, expect=201, **overrides):
        """items: [(sku, qty)], клиент уже авторизован."""
        for sku, qty in items:
            self.add_item(self.product(sku)["id"], qty)
        resp = self.client.post("/api/orders", json=self.order_payload(**overrides), headers=self.H())
        self.assertEqual(resp.status_code, expect, resp.get_data(as_text=True))
        return resp.get_json()

    def switch_to_company(self, company_id):
        self.logout()
        self.login_client(company_id)


class SeedAndAuthTests(PortalTestCase):
    def test_seed_health_and_spa(self):
        health = self.client.get("/api/health")
        self.assertEqual(health.status_code, 200)
        self.assertEqual(health.get_json()["status"], "ok")
        self.assertEqual(health.get_json()["onec_mode"], "mock")

        counts = {t: self.db_one(f"SELECT COUNT(*) AS c FROM {t}")["c"] for t in
                  ("products", "categories", "companies", "orders", "users", "price_lists", "stock")}
        self.assertEqual(counts["products"], 2500)
        self.assertEqual(counts["categories"], 8)
        self.assertEqual(counts["companies"], 100)
        self.assertEqual(counts["orders"], 79)
        self.assertEqual(counts["users"], 104)
        self.assertEqual(counts["price_lists"], 4)
        self.assertEqual(counts["stock"], 2500)

        # Уникальность SKU и ИНН
        self.assertEqual(self.db_one("SELECT COUNT(DISTINCT sku) AS c FROM products")["c"], 2500)
        self.assertEqual(self.db_one("SELECT COUNT(DISTINCT inn) AS c FROM companies")["c"], 100)

        # SPA и статика
        page = self.client.get("/catalog")
        self.assertEqual(page.status_code, 200)
        self.assertIn('<div id="app">', page.get_data(as_text=True))
        css = self.client.get("/static/css/app.css")
        self.assertEqual(css.status_code, 200)
        self.assertIn("--primary", css.get_data(as_text=True))

        # API 404 в JSON, а не HTML
        missing = self.client.get("/api/does-not-exist")
        self.assertEqual(missing.status_code, 404)
        self.assertIn("error", missing.get_json())

        demo = self.client.get("/api/auth/demo-accounts").get_json()["items"]
        self.assertEqual({x["role"] for x in demo}, {"client", "manager", "admin"})

    def test_login_logout_csrf_and_roles(self):
        bad = self.client.post("/api/auth/login", json={"email": "client@technopark.ru", "password": "wrong"})
        self.assertEqual(bad.status_code, 401)
        self.assertEqual(bad.get_json()["error"]["code"], "invalid_credentials")

        missing = self.client.post("/api/auth/login", json={"email": "", "password": ""})
        self.assertEqual(missing.status_code, 400)

        data = self.login("client@technopark.ru", "client12345")
        self.assertEqual(data["user"]["role"], "client")
        self.assertEqual(data["user"]["company_name"], "ООО «ТехноПарк»")
        self.assertTrue(data["csrf_token"])

        me = self.client.get("/api/auth/me")
        self.assertEqual(me.status_code, 200)
        self.assertEqual(me.get_json()["user"]["email"], "client@technopark.ru")

        # CSRF обязателен для изменяющих запросов
        no_csrf = self.client.post("/api/cart/items", json={"product_id": 1, "qty": 1})
        self.assertEqual(no_csrf.status_code, 403)
        self.assertEqual(no_csrf.get_json()["error"]["code"], "csrf_failed")
        wrong_csrf = self.client.post("/api/cart/items", json={"product_id": 1, "qty": 1}, headers={"X-CSRF-Token": "bad"})
        self.assertEqual(wrong_csrf.status_code, 403)

        # Ролевые ограничения
        admin_area = self.client.get("/api/admin/overview")
        self.assertEqual(admin_area.status_code, 403)
        self.logout()
        self.assertEqual(self.client.get("/api/auth/me").status_code, 401)

        self.login_admin()
        catalog = self.client.get("/api/catalog/products")
        self.assertEqual(catalog.status_code, 403)
        self.assertEqual(self.client.get("/api/admin/overview").status_code, 200)
        self.logout()

        # Неактивная компания не может войти
        inactive = self.db_one(
            "SELECT u.email, c.name FROM users u JOIN companies c ON c.id = u.company_id "
            "WHERE u.role = 'client' AND c.is_active = 0 LIMIT 1"
        )
        resp = self.client.post("/api/auth/login", json={"email": inactive["email"], "password": "client12345"})
        self.assertEqual(resp.status_code, 403)
        self.assertEqual(resp.get_json()["error"]["code"], "access_suspended")

        # Демо-доступы отключаются конфигом
        self.app.config["PORTAL_DEMO"] = False
        self.assertEqual(self.client.get("/api/auth/demo-accounts").get_json()["items"], [])


class CatalogTests(PortalTestCase):
    def test_filters_and_personal_pricing(self):
        self.login_client(1)
        flt = self.client.get("/api/catalog/filters").get_json()
        self.assertEqual(flt["total_products"], 2500)
        self.assertEqual(flt["price_list"]["name"], "Оптовый")
        self.assertEqual(flt["price_list"]["discount_percent"], 5.0)
        self.assertEqual(flt["manager"]["full_name"], "Анна Смирнова")
        self.assertEqual(len(flt["categories"]), 8)
        self.assertEqual(sum(c["count"] for c in flt["categories"]), 2500)
        stock = flt["stock"]
        self.assertEqual(stock["in_stock"] + stock["low_stock"] + stock["out_of_stock"], 2500)
        self.assertEqual(stock["out_of_stock"], 476)
        self.assertTrue(stock["updated_at"])

        data = self.client.get("/api/catalog/products?per_page=24").get_json()
        self.assertEqual(data["total"], 2500)
        self.assertEqual(data["pages"], 105)
        self.assertEqual(len(data["items"]), 24)
        self.assertEqual(data["per_page"], 24)
        for item in data["items"]:
            price, list_price = self.expected_price(item["sku"], 1)
            self.assertAlmostEqual(item["price"], price, places=2)
            self.assertAlmostEqual(item["list_price"], list_price, places=2)
            self.assertEqual(item["discount_percent"], 5.0)
            self.assertIn(item["stock_status"], ("in_stock", "low", "out"))

        # Цена зависит от условий компании
        other = self.db_one(
            "SELECT c.id FROM companies c WHERE c.is_active = 1 AND c.id != 1 AND c.price_list_id = 3 AND c.discount_percent >= 7 LIMIT 1"
        )
        sku = "SKF-6004-2RS"
        price1 = self.client.get(f"/api/catalog/products?q={sku}").get_json()["items"][0]["price"]
        self.switch_to_company(other["id"])
        price2 = self.client.get(f"/api/catalog/products?q={sku}").get_json()["items"][0]["price"]
        exp2, _ = self.expected_price(sku, other["id"])
        self.assertAlmostEqual(price2, exp2, places=2)
        self.assertNotEqual(price1, price2)

    def test_search_filters_sort_and_validation(self):
        self.login_client(1)

        res = self.client.get("/api/catalog/products?q=подшипник 6205").get_json()
        self.assertGreater(res["total"], 0)
        self.assertTrue(all("6205" in i["name"] for i in res["items"]))
        self.assertTrue(all("подшипник" in i["name"].lower() for i in res["items"]))

        found = self.client.get("/api/catalog/products?q=SKF-6205-ZZ").get_json()
        self.assertEqual(found["total"], 1)
        self.assertEqual(found["items"][0]["sku"], "SKF-6205-ZZ")
        self.assertEqual(self.client.get("/api/catalog/products?q=нетакогоартикула999").get_json()["total"], 0)

        filtered = self.client.get(
            "/api/catalog/products?category=bearings&brands=SKF,FAG&availability=in_stock&per_page=48"
        ).get_json()
        self.assertGreater(filtered["total"], 0)
        for item in filtered["items"]:
            self.assertEqual(item["category"]["slug"], "bearings")
            self.assertIn(item["brand"], ("SKF", "FAG"))
            self.assertGreater(item["stock_qty"], 0)

        out = self.client.get("/api/catalog/products?availability=out_of_stock&per_page=48").get_json()
        self.assertGreater(out["total"], 0)
        self.assertTrue(all(i["stock_qty"] == 0 and i["stock_status"] == "out" for i in out["items"]))

        priced = self.client.get("/api/catalog/products?min_price=1000&max_price=3000&per_page=48").get_json()
        self.assertGreater(priced["total"], 0)
        self.assertTrue(all(1000 <= i["price"] <= 3000 for i in priced["items"]))

        asc = [i["price"] for i in self.client.get("/api/catalog/products?sort=price_asc&per_page=24").get_json()["items"]]
        self.assertEqual(asc, sorted(asc))
        desc = [i["price"] for i in self.client.get("/api/catalog/products?sort=price_desc&per_page=24").get_json()["items"]]
        self.assertEqual(desc, sorted(desc, reverse=True))
        stock_sorted = [i["stock_qty"] for i in self.client.get("/api/catalog/products?sort=stock_desc&per_page=24").get_json()["items"]]
        self.assertEqual(stock_sorted, sorted(stock_sorted, reverse=True))

        p2 = self.client.get("/api/catalog/products?page=2").get_json()
        self.assertEqual(p2["page"], 2)
        self.assertEqual(len(p2["items"]), 24)
        self.assertEqual({i["id"] for i in p2["items"]} & {i["id"] for i in self.client.get("/api/catalog/products").get_json()["items"]}, set())

        # Некорректные параметры
        self.assertEqual(self.client.get("/api/catalog/products?min_price=abc").status_code, 400)
        self.assertEqual(self.client.get("/api/catalog/products?min_price=-5").status_code, 400)
        bad_sort = self.client.get("/api/catalog/products?sort=hack").get_json()
        self.assertEqual(bad_sort["total"], 2500)
        clamped = self.client.get("/api/catalog/products?per_page=500&page=99999").get_json()
        self.assertEqual(clamped["per_page"], 48)
        self.assertEqual(clamped["page"], clamped["pages"])
        self.assertEqual(len(clamped["items"]), 4)  # 2500 = 52*48 + 4
        self.assertEqual(len(clamped["items"]), 2500 - (clamped["pages"] - 1) * 48)
        self.assertEqual(self.client.get("/api/catalog/products/999999").status_code, 404)

        detail = self.client.get(f"/api/catalog/products/{self.product('SKF-6004-2RS')['id']}").get_json()["product"]
        self.assertEqual(detail["sku"], "SKF-6004-2RS")
        self.assertIn("d, мм", detail["specs"])


class CartAndOrderTests(PortalTestCase):
    def test_cart_operations_and_validation(self):
        self.login_client(1)
        empty = self.client.get("/api/cart").get_json()
        self.assertEqual(empty["positions"], 0)
        self.assertEqual(empty["items"], [])

        p1, p2 = self.product("SKF-6004-2RS"), self.product("BOS-M10X50")
        self.add_item(p1["id"], 2)
        cart = self.add_item(p1["id"], 3)
        self.assertEqual(cart["positions"], 1)
        self.assertEqual(cart["units"], 5)
        item = cart["items"][0]
        price, _ = self.expected_price(p1["sku"], 1)
        self.assertAlmostEqual(item["price"], price, places=2)
        self.assertAlmostEqual(item["line_total"], money(price * 5), places=2)
        self.assertAlmostEqual(cart["subtotal"], item["line_total"], places=2)
        self.assertAlmostEqual(cart["vat_included"], money(cart["subtotal"] * 20 / 120), places=2)
        self.assertAlmostEqual(cart["delivery"]["threshold_left"], max(0, 30000 - cart["subtotal"]), places=2)

        patched = self.client.patch(f"/api/cart/items/{p1['id']}", json={"qty": 4}, headers=self.H())
        self.assertEqual(patched.status_code, 200)
        self.assertEqual(patched.get_json()["units"], 4)

        self.add_item(p2["id"], 100)
        cart = self.client.get("/api/cart").get_json()
        self.assertEqual(cart["positions"], 2)
        self.assertEqual(cart["units"], 104)
        self.assertEqual(len(self.client.get("/api/profile").get_json()["profile"]["company"]["name"]), len("ООО «ТехноПарк»"))

        deleted = self.client.delete(f"/api/cart/items/{p2['id']}", headers=self.H()).get_json()
        self.assertEqual(deleted["positions"], 1)

        zero = self.client.patch(f"/api/cart/items/{p1['id']}", json={"qty": 0}, headers=self.H()).get_json()
        self.assertEqual(zero["positions"], 0)

        # Валидация
        self.assertEqual(self.client.post("/api/cart/items", json={"product_id": 999999, "qty": 1}, headers=self.H()).status_code, 404)
        for bad_qty in (0, -2, 100000, "abc", 1.5):
            resp = self.client.post("/api/cart/items", json={"product_id": p1["id"], "qty": bad_qty}, headers=self.H())
            self.assertEqual(resp.status_code, 400, f"qty={bad_qty!r}")
        self.assertEqual(self.client.post("/api/cart/items", json={"product_id": "x", "qty": 1}, headers=self.H()).status_code, 400)

        self.add_item(p1["id"], 1)
        self.add_item(p2["id"], 1)
        cleared = self.client.delete("/api/cart", headers=self.H()).get_json()
        self.assertEqual(cleared["positions"], 0)

    def test_order_creation_export_invoice_and_reorder(self):
        self.login_client(1)
        p1, p2 = self.product("SKF-6004-2RS"), self.product("BOS-M10X50")
        created = self.place_order([(p1["sku"], 2), (p2["sku"], 10)])["order"]
        oid = created["id"]
        self.assertRegex(created["order_number"], r"^ORD-\d{4}-\d{5}$")
        self.assertTrue(created["invoice_number"].startswith("СЧ-"))
        self.assertEqual(created["status"], "new")
        self.assertEqual(created["status_label"], "Новый")
        self.assertEqual(created["delivery_cost"], 0)
        self.assertEqual(created["delivery_method" if "delivery_method" in created else "customer"]["delivery_method"], "pickup")
        self.assertEqual(len(created["items"]), 2)
        self.assertEqual(created["items"][1]["qty"], 10)
        expected_price, list_price = self.expected_price(p1["sku"], 1)
        it = created["items"][0]
        self.assertAlmostEqual(it["price"], expected_price, places=2)
        self.assertAlmostEqual(it["list_price"], list_price, places=2)
        self.assertAlmostEqual(it["line_total"], money(expected_price * 2), places=2)
        self.assertAlmostEqual(created["subtotal"], money(created["items"][0]["line_total"] + created["items"][1]["line_total"]), places=2)
        self.assertAlmostEqual(created["total_amount"], created["subtotal"], places=2)
        self.assertAlmostEqual(created["vat_included"], money(created["subtotal"] * 20 / 120), places=2)
        self.assertEqual(len(created["status_history"]), 1)
        self.assertEqual(created["status_history"][0]["source"], "portal")
        self.assertEqual(created["status_history"][0]["source_label"], "B2B-портал")
        # Клиент не видит технические детали обмена с 1С
        self.assertNotIn("export", created)
        self.assertFalse(created["is_staff"])
        self.assertEqual(created["allowed_transitions"], [])

        # Заказ ушёл в 1С, корзина очищена
        self.assertEqual(self.client.get("/api/cart").get_json()["positions"], 0)
        row = self.db_one("SELECT * FROM orders WHERE id = ?", (oid,))
        self.assertEqual(row["export_status"], "sent")
        self.assertEqual(row["export_attempts"], 1)
        self.assertTrue(row["onec_order_id"].startswith("ut-mock-"))
        self.assertTrue(row["onec_number"].startswith("УТ-"))
        mock = self.db_one("SELECT * FROM mock_1c_orders WHERE portal_order_id = ?", (oid,))
        self.assertIsNotNone(mock)
        payload = json.loads(mock["payload"])
        self.assertEqual(payload["orderNumber"], created["order_number"])
        self.assertEqual(payload["payment"]["total"], created["total_amount"])
        self.assertEqual(payload["items"][0]["quantity"], 2)
        self.assertAlmostEqual(mock["total"], created["total_amount"], places=2)

        # Счёт PDF
        pdf = self.client.get(f"/api/orders/{oid}/invoice.pdf")
        self.assertEqual(pdf.status_code, 200)
        self.assertEqual(pdf.mimetype, "application/pdf")
        self.assertTrue(pdf.data.startswith(b"%PDF-"))
        self.assertGreater(len(pdf.data), 20_000)
        self.assertIn(created["order_number"], pdf.headers.get("Content-Disposition", ""))

        # Повтор заказа возвращает позиции в корзину
        reorder = self.client.post(f"/api/orders/{oid}/reorder", headers=self.H())
        self.assertEqual(reorder.status_code, 200)
        self.assertEqual(reorder.get_json()["added"], 2)
        self.assertEqual(reorder.get_json()["cart"]["positions"], 2)
        self.assertEqual(reorder.get_json()["cart"]["units"], 12)

        # Чужой заказ недоступен
        foreign = self.db_one("SELECT id FROM companies WHERE id != 1 AND is_active = 1 LIMIT 1")
        self.switch_to_company(foreign["id"])
        self.assertEqual(self.client.get(f"/api/orders/{oid}").status_code, 404)
        self.assertEqual(self.client.get(f"/api/orders/{oid}/invoice.pdf").status_code, 404)
        self.assertEqual(self.client.post(f"/api/orders/{oid}/reorder", headers=self.H()).status_code, 404)

        # Сотрудник видит экспорт и доступные переходы
        self.logout()
        self.login_admin()
        staff_order = self.client.get(f"/api/admin/orders/{oid}").get_json()["order"]
        self.assertTrue(staff_order["is_staff"])
        self.assertEqual(staff_order["export"]["status"], "sent")
        self.assertEqual(staff_order["export"]["attempts"], 1)
        self.assertEqual(staff_order["export"]["onec_number"], row["onec_number"])
        self.assertEqual([t["value"] for t in staff_order["allowed_transitions"]], ["confirmed", "cancelled"])
        staff_pdf = self.client.get(f"/api/orders/{oid}/invoice.pdf")
        self.assertEqual(staff_pdf.status_code, 200)
        self.assertTrue(staff_pdf.data.startswith(b"%PDF-"))

    def test_order_delivery_fee_and_validation(self):
        self.login_client(1)
        cheap = self.db_one(
            "SELECT p.id, p.sku FROM products p WHERE p.unit = 'шт' AND p.base_price < 30 AND p.is_active = 1 ORDER BY p.id LIMIT 1"
        )
        created = self.place_order([(cheap["sku"], 1)], delivery_method="delivery",
                                   delivery_address="115280, г. Москва, ул. Автозаводская, д. 17, склад")["order"]
        self.assertLess(created["subtotal"], 30000)
        self.assertEqual(created["delivery_cost"], 950.0)
        self.assertAlmostEqual(created["total_amount"], money(created["subtotal"] + 950.0), places=2)

        # Бесплатная доставка от 30 000 ₽
        expensive = self.product("SEW-R147")
        qty = int(30000 / self.expected_price(expensive["sku"], 1)[0]) + 1
        free = self.place_order([(expensive["sku"], qty)], delivery_method="delivery",
                                delivery_address="115280, г. Москва, ул. Автозаводская, д. 17, склад")["order"]
        self.assertGreaterEqual(free["subtotal"], 30000)
        self.assertEqual(free["delivery_cost"], 0.0)
        self.assertEqual(free["total_amount"], free["subtotal"])

        # Ошибки валидации
        self.assertEqual(self.client.post("/api/orders", json=self.order_payload(), headers=self.H()).get_json()["error"]["code"], "cart_empty")
        self.add_item(cheap["id"], 1)
        bad = self.client.post("/api/orders", json=self.order_payload(contact_name="", contact_phone="", delivery_method="drone"), headers=self.H())
        self.assertEqual(bad.status_code, 400)
        self.assertEqual(bad.get_json()["error"]["code"], "validation_error")
        no_addr = self.client.post("/api/orders", json=self.order_payload(delivery_method="delivery", delivery_address=""), headers=self.H())
        self.assertEqual(no_addr.status_code, 400)
        self.assertIn("delivery_address", no_addr.get_json()["error"]["fields"])
        bad_email = self.client.post("/api/orders", json=self.order_payload(contact_email="not-an-email"), headers=self.H())
        self.assertEqual(bad_email.status_code, 400)
        long_comment = self.client.post("/api/orders", json=self.order_payload(comment="x" * 1001), headers=self.H())
        self.assertEqual(long_comment.status_code, 400)
        # Корзина не должна очищаться при ошибках валидации
        self.assertEqual(self.client.get("/api/cart").get_json()["positions"], 1)


class StatusWorkflowTests(PortalTestCase):
    def _new_order(self):
        self.logout()
        self.login_client(1)
        return self.place_order([("SKF-6004-2RS", 1)])["order"]

    def test_staff_status_transitions_and_history(self):
        order = self._new_order()
        oid = order["id"]
        self.logout()
        self.login_manager()

        # Прямой прыжок через статусы запрещён
        resp = self.client.patch(f"/api/admin/orders/{oid}/status", json={"status": "delivered"}, headers=self.H())
        self.assertEqual(resp.status_code, 409)
        self.assertEqual(resp.get_json()["error"]["code"], "invalid_transition")

        confirmed = self.client.patch(f"/api/admin/orders/{oid}/status", json={"status": "confirmed", "comment": "Согласовано"}, headers=self.H())
        self.assertEqual(confirmed.status_code, 200)
        self.assertTrue(confirmed.get_json()["changed"])
        self.assertEqual(confirmed.get_json()["order"]["status"], "confirmed")
        self.assertEqual(len(confirmed.get_json()["order"]["status_history"]), 2)
        self.assertEqual(confirmed.get_json()["order"]["status_history"][-1]["comment"], "Согласовано")
        self.assertEqual(confirmed.get_json()["order"]["status_history"][-1]["changed_by_name"], "Анна Смирнова")

        same = self.client.patch(f"/api/admin/orders/{oid}/status", json={"status": "confirmed"}, headers=self.H())
        self.assertEqual(same.status_code, 200)
        self.assertFalse(same.get_json()["changed"])
        self.assertEqual(len(same.get_json()["order"]["status_history"]), 2)

        resp = self.client.patch(f"/api/admin/orders/{oid}/status", json={"status": "processing"}, headers=self.H())
        self.assertEqual(resp.get_json()["order"]["status"], "processing")
        resp = self.client.patch(f"/api/admin/orders/{oid}/status", json={"status": "ready"}, headers=self.H())
        self.assertEqual(resp.get_json()["order"]["status"], "ready")
        resp = self.client.patch(f"/api/admin/orders/{oid}/status", json={"status": "shipped"}, headers=self.H())
        self.assertEqual(resp.get_json()["order"]["status"], "shipped")
        resp = self.client.patch(f"/api/admin/orders/{oid}/status", json={"status": "delivered"}, headers=self.H())
        self.assertEqual(resp.get_json()["order"]["status"], "delivered")
        self.assertEqual(resp.get_json()["order"]["allowed_transitions"], [])
        final = self.client.patch(f"/api/admin/orders/{oid}/status", json={"status": "cancelled"}, headers=self.H())
        self.assertEqual(final.status_code, 409)
        history = self.db_rows("SELECT * FROM order_status_history WHERE order_id = ? ORDER BY id", (oid,))
        self.assertEqual([h["status"] for h in history], ["new", "confirmed", "processing", "ready", "shipped", "delivered"])
        self.assertEqual([h["source"] for h in history], ["portal", "manager", "manager", "manager", "manager", "manager"])
        self.assertEqual(history[1]["comment"], "Согласовано")
        self.assertTrue(all(h["changed_by"] for h in history))

        # Отмена из промежуточного статуса
        order2 = self._new_order()
        self.logout()
        self.login_manager()
        cancelled = self.client.patch(f"/api/admin/orders/{order2['id']}/status", json={"status": "cancelled", "comment": "Отмена клиента"}, headers=self.H())
        self.assertEqual(cancelled.status_code, 200)
        self.assertEqual(cancelled.get_json()["order"]["status"], "cancelled")
        again = self.client.patch(f"/api/admin/orders/{order2['id']}/status", json={"status": "confirmed"}, headers=self.H())
        self.assertEqual(again.status_code, 409)

        # Клиент не может менять статус через админский API
        self.logout()
        self.login_client(1)
        self.assertEqual(self.client.patch(f"/api/admin/orders/{order['id']}/status", json={"status": "confirmed"}, headers=self.H()).status_code, 403)

    def test_1c_status_webhook(self):
        order = self._new_order()
        oid = order["id"]
        url = "/api/integrations/onec/status"
        body = {"orderNumber": order["order_number"], "status": "processing", "comment": "Сборка на складе"}
        self.assertEqual(self.client.post(url, json=body).status_code, 401)
        self.assertEqual(self.client.post(url, json=body, headers={"X-1C-Token": "wrong"}).status_code, 401)
        ok = self.client.post(url, json=body, headers={"X-1C-Token": "test-webhook"})
        self.assertEqual(ok.status_code, 200)
        self.assertTrue(ok.get_json()["changed"])
        self.assertEqual(ok.get_json()["statusLabel"], "В сборке")
        row = self.db_one("SELECT status FROM orders WHERE id = ?", (oid,))
        self.assertEqual(row["status"], "processing")
        last = self.db_one("SELECT * FROM order_status_history WHERE order_id = ? ORDER BY id DESC LIMIT 1", (oid,))
        self.assertEqual(last["source"], "1c")
        self.assertIsNone(last["changed_by"])
        self.assertEqual(last["comment"], "Сборка на складе")

        # Идемпотентность и поиск по onecOrderId
        onec_id = self.db_one("SELECT onec_order_id FROM orders WHERE id = ?", (oid,))["onec_order_id"]
        repeat = self.client.post(url, json={"onecOrderId": onec_id, "status": "processing"}, headers={"X-1C-Token": "test-webhook"})
        self.assertEqual(repeat.status_code, 200)
        self.assertFalse(repeat.get_json()["changed"])
        shipped = self.client.post(url, json={"orderNumber": order["order_number"], "status": "shipped"}, headers={"X-1C-Token": "test-webhook"})
        self.assertEqual(shipped.status_code, 200)
        self.assertEqual(self.db_one("SELECT status FROM orders WHERE id = ?", (oid,))["status"], "shipped")

        bad_status = self.client.post(url, json={"orderNumber": order["order_number"], "status": "lost"}, headers={"X-1C-Token": "test-webhook"})
        self.assertEqual(bad_status.status_code, 400)
        missing = self.client.post(url, json={"orderNumber": "ORD-0000-00000", "status": "shipped"}, headers={"X-1C-Token": "test-webhook"})
        self.assertEqual(missing.status_code, 404)

        self.app.config["ONEC_WEBHOOK_SECRET"] = ""
        disabled = self.client.post(url, json=body, headers={"X-1C-Token": "test-webhook"})
        self.assertEqual(disabled.status_code, 503)
        self.assertEqual(disabled.get_json()["error"]["code"], "webhook_disabled")


class AdminAndClientManagementTests(PortalTestCase):
    def test_manager_scope_and_permissions(self):
        self.login_manager()
        manager_id = 2
        expected_total = self.db_one("SELECT COUNT(*) AS c FROM companies WHERE manager_id = ?", (manager_id,))["c"]
        listing = self.client.get("/api/admin/clients?per_page=50").get_json()
        self.assertEqual(listing["total"], expected_total)
        self.assertTrue(all(i["manager"]["id"] == manager_id for i in listing["items"]))
        self.assertEqual(self.client.get("/api/admin/clients?manager_id=3").get_json()["total"], expected_total)
        self.assertEqual(self.client.get("/api/admin/integration").status_code, 403)
        self.assertEqual(self.client.post("/api/admin/integration/sync-stock", headers=self.H()).status_code, 403)

        own = self.db_one("SELECT id FROM companies WHERE manager_id = ? ORDER BY id LIMIT 1", (manager_id,))
        foreign = self.db_one("SELECT id FROM companies WHERE manager_id != ? AND is_active = 1 LIMIT 1", (manager_id,))
        self.assertEqual(self.client.get(f"/api/admin/clients/{foreign['id']}").status_code, 404)

        # Менеджер может менять цены своего клиента, но не менеджера и не активность
        upd = self.client.patch(f"/api/admin/clients/{own['id']}", json={"discount_percent": 6.5, "price_list_id": 3}, headers=self.H())
        self.assertEqual(upd.status_code, 200)
        self.assertEqual(upd.get_json()["client"]["discount_percent"], 6.5)
        self.assertEqual(upd.get_json()["client"]["price_list"]["id"], 3)
        self.assertEqual(self.client.patch(f"/api/admin/clients/{own['id']}", json={"discount_percent": 60}, headers=self.H()).status_code, 400)
        self.assertEqual(self.client.patch(f"/api/admin/clients/{own['id']}", json={"manager_id": 3}, headers=self.H()).status_code, 403)
        self.assertEqual(self.client.patch(f"/api/admin/clients/{own['id']}", json={"is_active": False}, headers=self.H()).status_code, 403)

        # Менеджер не видит чужие заказы
        foreign_order = self.db_one("SELECT id FROM orders WHERE company_id = ? LIMIT 1", (foreign["id"],))
        if foreign_order:
            self.assertEqual(self.client.get(f"/api/admin/orders/{foreign_order['id']}").status_code, 404)
            self.assertEqual(self.client.patch(f"/api/admin/orders/{foreign_order['id']}/status", json={"status": "confirmed"}, headers=self.H()).status_code, 404)

        orders = self.client.get("/api/admin/orders?per_page=50").get_json()
        self.assertTrue(orders["items"])
        own_company_ids = {r["id"] for r in self.db_rows("SELECT id FROM companies WHERE manager_id = ?", (manager_id,))}
        self.assertTrue(all(o["company"]["id"] in own_company_ids for o in orders["items"]))
        all_orders = self.db_one("SELECT COUNT(*) AS c FROM orders o JOIN companies c ON c.id = o.company_id WHERE c.manager_id = ?", (manager_id,))["c"]
        self.assertEqual(orders["total"], all_orders)

        # Создание клиента менеджером: менеджер назначается сам
        payload = {
            "name": "ООО «Новый клиент менеджера»", "inn": "7733445566", "kpp": "773301001",
            "manager_id": 3, "price_list_id": 2, "discount_percent": 4,
            "user_email": "new-mgr-client@example.ru", "user_full_name": "Пётр Новый",
            "user_password": "password123", "phone": "+7 (495) 222-33-44",
        }
        created = self.client.post("/api/admin/clients", json=payload, headers=self.H())
        self.assertEqual(created.status_code, 201, created.get_data(as_text=True))
        client = created.get_json()["client"]
        self.assertEqual(client["manager"]["id"], manager_id)
        self.assertEqual(client["price_list"]["id"], 2)
        self.assertEqual(client["discount_percent"], 4.0)
        self.assertFalse(client["permissions"]["can_edit_manager"])

        # Обзор менеджера ограничен его клиентами
        overview = self.client.get("/api/admin/overview").get_json()
        active_own = self.db_one("SELECT COUNT(*) AS c FROM companies WHERE manager_id = ? AND is_active = 1", (manager_id,))["c"]
        self.assertEqual(overview["clients"]["active"], active_own)
        self.assertEqual(overview["clients"]["total"], expected_total + 1)

    def test_admin_clients_crud_pricing_and_sessions(self):
        self.login_admin()
        all_clients = self.client.get("/api/admin/clients").get_json()
        self.assertEqual(all_clients["total"], 100)
        self.assertEqual(len(all_clients["items"]), 12)
        self.assertEqual(all_clients["pages"], 9)
        self.assertEqual(self.client.get("/api/admin/clients?q=технопарк").get_json()["total"], 1)
        self.assertEqual(self.client.get("/api/admin/clients?q=7701234567").get_json()["total"], 1)
        inactive_count = self.db_one("SELECT COUNT(*) AS c FROM companies WHERE is_active = 0")["c"]
        self.assertEqual(self.client.get("/api/admin/clients?status=inactive").get_json()["total"], inactive_count)
        self.assertEqual(self.client.get("/api/admin/clients?price_list_id=3").get_json()["total"],
                         self.db_one("SELECT COUNT(*) AS c FROM companies WHERE price_list_id = 3")["c"])
        self.assertEqual(self.client.get("/api/admin/clients?manager_id=3").get_json()["total"],
                         self.db_one("SELECT COUNT(*) AS c FROM companies WHERE manager_id = 3")["c"])

        managers = self.client.get("/api/admin/managers").get_json()["items"]
        self.assertGreaterEqual(len(managers), 3)
        self.assertTrue(all(m["id"] != 1 for m in managers))
        pls = self.client.get("/api/admin/price-lists").get_json()["items"]
        self.assertEqual([p["name"] for p in pls], ["Базовый", "Оптовый", "Дистрибьютор", "Проектный"])
        preview = self.client.get("/api/admin/pricing-preview?price_list_id=3&discount=10").get_json()
        self.assertEqual(preview["price_list_name"], "Дистрибьютор")
        self.assertEqual(len(preview["items"]), 3)
        for it in preview["items"]:
            self.assertAlmostEqual(it["price"], effective(it["list_price"], 10), places=2)
        self.assertEqual(self.client.get("/api/admin/pricing-preview?price_list_id=3&discount=51").status_code, 400)

        # Создание клиента: валидация
        base = {
            "name": "ООО «Вектор-Тест»", "inn": "7711223344", "kpp": "771101001",
            "manager_id": 2, "price_list_id": 3, "discount_percent": 6,
            "user_email": "vector@example.ru", "user_full_name": "Иван Векторов",
            "user_phone": "+7 (916) 123-45-67", "user_password": "vector12345",
            "phone": "+7 (495) 123-45-67", "email": "info@vector.ru",
            "legal_address": "125009, г. Москва, ул. Тверская, д. 1", "contact_person": "Иван Векторов",
        }
        self.assertEqual(self.client.post("/api/admin/clients", json={**base, "inn": "7701234567"}, headers=self.H()).status_code, 409)
        self.assertEqual(self.client.post("/api/admin/clients", json={**base, "user_email": "client@technopark.ru"}, headers=self.H()).status_code, 409)
        self.assertEqual(self.client.post("/api/admin/clients", json={**base, "inn": "123"}, headers=self.H()).status_code, 400)
        self.assertEqual(self.client.post("/api/admin/clients", json={**base, "discount_percent": 55}, headers=self.H()).status_code, 400)
        self.assertEqual(self.client.post("/api/admin/clients", json={**base, "user_password": "short"}, headers=self.H()).status_code, 400)
        self.assertEqual(self.client.post("/api/admin/clients", json={**base, "manager_id": 999}, headers=self.H()).status_code, 400)
        self.assertEqual(self.client.get("/api/admin/clients?q=вектор").get_json()["total"], 0)

        created = self.client.post("/api/admin/clients", json=base, headers=self.H())
        self.assertEqual(created.status_code, 201, created.get_data(as_text=True))
        client = created.get_json()["client"]
        cid = client["id"]
        self.assertEqual(client["manager"]["id"], 2)
        self.assertEqual(client["price_list"]["id"], 3)
        self.assertEqual(client["discount_percent"], 6.0)
        self.assertEqual(len(client["users"]), 1)
        self.assertEqual(client["users"][0]["email"], "vector@example.ru")
        self.assertEqual(client["stats"]["orders_count"], 0)

        # Новый клиент входит и видит свои цены (Дистрибьютор −6%)
        self.logout()
        self.login("vector@example.ru", "vector12345")
        flt = self.client.get("/api/catalog/filters").get_json()
        self.assertEqual(flt["price_list"]["name"], "Дистрибьютор")
        self.assertEqual(flt["price_list"]["discount_percent"], 6.0)
        sku = "SKF-6004-2RS"
        got = self.client.get(f"/api/catalog/products?q={sku}").get_json()["items"][0]["price"]
        prod = self.product(sku)
        exp = effective(money(prod["base_price"] * 0.84), 6)
        self.assertAlmostEqual(got, exp, places=2)

        # Второй пользователь, сброс пароля, отключение
        self.logout()
        self.login_admin()
        added = self.client.post(f"/api/admin/clients/{cid}/users", json={
            "email": "vector2@example.ru", "full_name": "Ольга Векторова", "password": "olga123456",
        }, headers=self.H())
        self.assertEqual(added.status_code, 201)
        uid = added.get_json()["user"]["id"]
        self.assertEqual(self.client.post(f"/api/admin/clients/{cid}/users", json={
            "email": "vector2@example.ru", "full_name": "Дубль", "password": "olga123456",
        }, headers=self.H()).status_code, 409)

        self.logout()
        self.login("vector2@example.ru", "olga123456")
        self.assertEqual(self.client.get("/api/catalog/filters").status_code, 200)
        self.logout()
        self.login_admin()
        reset = self.client.patch(f"/api/admin/users/{uid}", json={"password": "newpass12345"}, headers=self.H())
        self.assertEqual(reset.status_code, 200)
        disabled = self.client.patch(f"/api/admin/users/{uid}", json={"is_active": False}, headers=self.H())
        self.assertFalse(disabled.get_json()["user"]["is_active"])
        self.logout()
        self.login("vector2@example.ru", "newpass12345", expect=403)
        self.assertEqual(self.db_one("SELECT is_active FROM users WHERE id = ?", (uid,))["is_active"], 0)

        # Нельзя отключить последнего активного пользователя (клиент vector@example.ru)
        self.logout()
        self.login_admin()
        first_uid = self.db_one("SELECT id FROM users WHERE company_id = ? AND email = 'vector@example.ru'", (cid,))["id"]
        last = self.client.patch(f"/api/admin/users/{first_uid}", json={"is_active": False}, headers=self.H())
        self.assertEqual(last.status_code, 409)

        # Обновление условий и блокировка компании
        upd = self.client.patch(f"/api/admin/clients/{cid}", json={"price_list_id": 4, "discount_percent": 8, "manager_id": 3, "is_active": True}, headers=self.H())
        self.assertEqual(upd.status_code, 200)
        self.assertEqual(upd.get_json()["client"]["manager"]["id"], 3)
        self.assertEqual(upd.get_json()["client"]["price_list"]["id"], 4)
        self.assertEqual(self.client.patch(f"/api/admin/clients/{cid}", json={"inn": "7701234567"}, headers=self.H()).status_code, 409)

        # Действующая сессия клиента прекращается после отключения компании
        self.logout()
        self.login("vector@example.ru", "vector12345")
        self.assertEqual(self.client.get("/api/products" if False else "/api/catalog/filters").status_code, 200)
        self.logout()
        self.login_admin()
        off = self.client.patch(f"/api/admin/clients/{cid}", json={"is_active": False}, headers=self.H())
        self.assertEqual(off.status_code, 200)
        self.assertFalse(off.get_json()["client"]["is_active"])
        self.logout()
        # новая попытка входа
        resp = self.client.post("/api/auth/login", json={"email": "vector@example.ru", "password": "vector12345"})
        self.assertEqual(resp.status_code, 403)
        # после включения снова можно войти
        self.login_admin()
        self.client.patch(f"/api/admin/clients/{cid}", json={"is_active": True}, headers=self.H())
        self.logout()
        self.login("vector@example.ru", "vector12345")
        self.assertEqual(self.client.get("/api/catalog/filters").status_code, 200)

    def test_admin_staff_management(self):
        self.login_admin()
        # Только администратор управляет сотрудниками
        self.assertEqual(self.client.get("/api/admin/staff").status_code, 200)
        anna = self.db_one("SELECT id FROM users WHERE email = 'manager@promkomplekt.ru'")
        self.assertEqual(anna["id"], 2)

        staff0 = self.client.get("/api/admin/staff").get_json()
        self.assertEqual(staff0["total"], 4)
        admin_row = next(s for s in staff0["items"] if s["id"] == 1)
        self.assertTrue(admin_row["is_self"])
        self.assertEqual(admin_row["role"], "admin")
        self.assertEqual(admin_row["role_label"], "Администратор")
        anna_row = next(s for s in staff0["items"] if s["id"] == anna["id"])
        self.assertEqual(anna_row["role_label"], "Менеджер")
        self.assertEqual(anna_row["clients_count"], 34)
        self.assertEqual(anna_row["active_clients_count"], 33)

        # Менеджер не имеет доступа к разделу сотрудников
        self.logout()
        self.login_manager()
        self.assertEqual(self.client.get("/api/admin/staff").status_code, 403)
        self.assertEqual(self.client.post("/api/admin/staff", json={}, headers=self.H()).status_code, 403)
        self.logout()
        self.login_admin()

        # Валидация при создании
        base = {
            "full_name": "Сергей Новый", "email": "novy@promkomplekt.ru", "phone": "+7 (495) 120-45-19",
            "position": "Персональный менеджер", "role": "manager", "password": "manager12345",
        }
        self.assertEqual(self.client.post("/api/admin/staff", json={**base, "email": "manager@promkomplekt.ru"}, headers=self.H()).status_code, 409)
        self.assertEqual(self.client.post("/api/admin/staff", json={**base, "email": "client@technopark.ru"}, headers=self.H()).status_code, 409)
        self.assertEqual(self.client.post("/api/admin/staff", json={**base, "email": "bad-email"}, headers=self.H()).status_code, 400)
        self.assertEqual(self.client.post("/api/admin/staff", json={**base, "role": "client"}, headers=self.H()).status_code, 400)
        self.assertEqual(self.client.post("/api/admin/staff", json={**base, "password": "short"}, headers=self.H()).status_code, 400)
        self.assertEqual(self.client.post("/api/admin/staff", json={**base, "full_name": ""}, headers=self.H()).status_code, 400)
        self.assertEqual(self.client.post("/api/admin/staff", json={**base, "phone": "abc"}, headers=self.H()).status_code, 400)
        self.assertEqual(self.client.get("/api/admin/staff").get_json()["total"], 4)

        # Создание менеджера
        created = self.client.post("/api/admin/staff", json=base, headers=self.H())
        self.assertEqual(created.status_code, 201, created.get_data(as_text=True))
        employee = created.get_json()["employee"]
        new_id = employee["id"]
        self.assertEqual(employee["role"], "manager")
        self.assertEqual(employee["role_label"], "Менеджер")
        self.assertEqual(employee["position"], "Персональный менеджер")
        self.assertTrue(employee["is_active"])
        self.assertEqual(employee["clients_count"], 0)
        self.assertFalse(employee["is_self"])
        db_user = self.db_one("SELECT * FROM users WHERE id = ?", (new_id,))
        self.assertEqual(db_user["company_id"], None)
        self.assertNotEqual(db_user["password_hash"], "manager12345")

        # Новый менеджер появился в списке для привязки клиентов
        managers = self.client.get("/api/admin/managers").get_json()["items"]
        self.assertIn(new_id, [m["id"] for m in managers])
        self.assertEqual(len(managers), 4)

        # Новый менеджер может войти (в отдельном клиенте, сессия админа сохраняется)
        other = self.app.test_client()
        logged = other.post("/api/auth/login", json={"email": "novy@promkomplekt.ru", "password": "manager12345"})
        self.assertEqual(logged.status_code, 200)
        self.assertEqual(logged.get_json()["user"]["role"], "manager")
        self.assertEqual(other.get("/api/admin/overview").status_code, 200)
        self.assertEqual(other.get("/api/admin/clients").get_json()["total"], 0)
        self.assertEqual(other.get("/api/admin/staff").status_code, 403)
        self.assertEqual(other.get("/api/admin/integration").status_code, 403)

        # Закрепляем клиента за новым менеджером
        assigned = self.client.patch("/api/admin/clients/2", json={"manager_id": new_id}, headers=self.H())
        self.assertEqual(assigned.status_code, 200)
        self.assertEqual(assigned.get_json()["client"]["manager"]["id"], new_id)
        row = next(s for s in self.client.get("/api/admin/staff").get_json()["items"] if s["id"] == new_id)
        self.assertEqual(row["clients_count"], 1)
        self.assertEqual(self.client.get(f"/api/admin/clients?manager_id={new_id}").get_json()["total"], 1)
        # Сессия нового менеджера теперь видит закреплённого клиента
        self.assertEqual(other.get("/api/admin/clients").get_json()["total"], 1)
        self.assertEqual(other.get("/api/admin/clients/2").status_code, 200)

        # Нельзя отключить сотрудника с клиентами
        blocked = self.client.patch(f"/api/admin/staff/{new_id}", json={"is_active": False}, headers=self.H())
        self.assertEqual(blocked.status_code, 409)
        self.assertIn("клиенты", blocked.get_json()["error"]["message"])
        self.assertTrue(self.db_one("SELECT is_active FROM users WHERE id = ?", (new_id,))["is_active"])
        # Нельзя назначить несуществующего менеджера
        self.assertEqual(self.client.patch("/api/admin/clients/2", json={"manager_id": 9999}, headers=self.H()).status_code, 400)

        # Возвращаем клиента Анне и отключаем нового менеджера
        self.assertEqual(self.client.patch("/api/admin/clients/2", json={"manager_id": anna["id"]}, headers=self.H()).status_code, 200)
        off = self.client.patch(f"/api/admin/staff/{new_id}", json={"is_active": False}, headers=self.H())
        self.assertEqual(off.status_code, 200)
        self.assertFalse(off.get_json()["employee"]["is_active"])
        denied = other.post("/api/auth/login", json={"email": "novy@promkomplekt.ru", "password": "manager12345"})
        self.assertEqual(denied.status_code, 403)
        self.assertEqual(other.get("/api/auth/me").status_code, 401)
        self.assertNotIn(new_id, [m["id"] for m in self.client.get("/api/admin/managers").get_json()["items"]])

        # Редактирование, смена пароля, включение доступа
        edited = self.client.patch(f"/api/admin/staff/{new_id}", json={
            "full_name": "Сергей Обновлённый", "email": "novy2@promkomplekt.ru", "phone": "",
            "position": "Ведущий менеджер", "password": "newpass12345", "is_active": True,
        }, headers=self.H())
        self.assertEqual(edited.status_code, 200)
        emp = edited.get_json()["employee"]
        self.assertEqual(emp["full_name"], "Сергей Обновлённый")
        self.assertEqual(emp["email"], "novy2@promkomplekt.ru")
        self.assertEqual(emp["position"], "Ведущий менеджер")
        self.assertTrue(emp["is_active"])
        self.assertEqual(self.client.patch(f"/api/admin/staff/{new_id}", json={"email": "manager@promkomplekt.ru"}, headers=self.H()).status_code, 409)
        self.assertEqual(self.client.patch(f"/api/admin/staff/{new_id}", json={"role": "admin"}, headers=self.H()).status_code, 400)
        self.assertEqual(other.post("/api/auth/login", json={"email": "novy2@promkomplekt.ru", "password": "manager12345"}).status_code, 401)
        relog = other.post("/api/auth/login", json={"email": "novy2@promkomplekt.ru", "password": "newpass12345"})
        self.assertEqual(relog.status_code, 200)
        self.assertEqual(relog.get_json()["user"]["role"], "manager")

        # Нельзя отключить самого себя; нельзя редактировать клиента через API сотрудников
        self.assertEqual(self.client.patch("/api/admin/staff/1", json={"is_active": False}, headers=self.H()).status_code, 409)
        client_user = self.db_one("SELECT id FROM users WHERE role = 'client' LIMIT 1")
        self.assertEqual(self.client.patch(f"/api/admin/staff/{client_user['id']}", json={"full_name": "Взлом"}, headers=self.H()).status_code, 404)
        self.assertEqual(self.client.patch("/api/admin/staff/99999", json={"full_name": "Нет"}, headers=self.H()).status_code, 404)
        self.assertEqual(self.client.get("/api/admin/staff").get_json()["total"], 5)

        # Можно создать второго администратора с ролью admin
        admin2 = self.client.post("/api/admin/staff", json={
            "full_name": "Павел Админов", "email": "admin2@promkomplekt.ru", "role": "admin",
            "password": "admin2pass123",
        }, headers=self.H())
        self.assertEqual(admin2.status_code, 201, admin2.get_data(as_text=True))
        self.assertEqual(admin2.get_json()["employee"]["role_label"], "Администратор")
        self.assertEqual(admin2.get_json()["employee"]["position"], "Администратор")
        admin_client = self.app.test_client()
        login2 = admin_client.post("/api/auth/login", json={"email": "admin2@promkomplekt.ru", "password": "admin2pass123"})
        self.assertEqual(login2.status_code, 200)
        self.assertEqual(admin_client.get("/api/admin/staff").status_code, 200)
        self.assertEqual(admin_client.post("/api/admin/staff", json={**base, "email": "novy2@promkomplekt.ru"}, headers={"X-CSRF-Token": login2.get_json()["csrf_token"]}).status_code, 409)

    def test_existing_client_session_revoked_when_company_disabled(self):
        self.login_client(1)
        self.assertEqual(self.client.get("/api/catalog/filters").status_code, 200)
        # Админ отключает компанию в отдельном клиенте
        admin = self.app.test_client()
        r = admin.post("/api/auth/login", json={"email": "admin@promkomplekt.ru", "password": "admin12345"})
        ah = {"X-CSRF-Token": r.get_json()["csrf_token"]}
        upd = admin.patch("/api/admin/clients/1", json={"is_active": False}, headers=ah)
        self.assertEqual(upd.status_code, 200)
        # Следующий запрос клиента — уже неавторизован
        self.assertEqual(self.client.get("/api/catalog/filters").status_code, 401)
        self.assertEqual(self.client.get("/api/auth/me").status_code, 401)
        admin.patch("/api/admin/clients/1", json={"is_active": True}, headers=ah)

    def test_admin_dashboard_and_order_filters(self):
        self.login_admin()
        overview = self.client.get("/api/admin/overview").get_json()
        self.assertEqual(overview["clients"]["active"], 96)
        self.assertEqual(overview["clients"]["total"], 100)
        self.assertEqual(sum(overview["status_counts"].values()), 79)
        self.assertEqual(overview["new_orders"], overview["status_counts"]["new"])
        self.assertEqual(len(overview["recent_orders"]), 6)
        self.assertEqual(overview["export_issues"], 1)
        self.assertTrue(overview["top_clients"])
        self.assertEqual(overview["stock"]["total"], 2500)
        # Свежие заказы сверху
        times = [o["created_at"] for o in overview["recent_orders"]]
        self.assertEqual(times, sorted(times, reverse=True))

        new_orders = self.client.get("/api/admin/orders?status=new").get_json()
        self.assertEqual(new_orders["total"], overview["status_counts"]["new"])
        self.assertTrue(all(o["status"] == "new" for o in new_orders["items"]))
        failed = self.client.get("/api/admin/orders?export=failed").get_json()
        self.assertEqual(failed["total"], 1)
        self.assertEqual(failed["items"][0]["export_status"], "failed")
        # Поиск по номеру и по названию клиента
        first = new_orders["items"][0]
        by_num = self.client.get(f"/api/admin/orders?q={first['order_number']}").get_json()
        self.assertEqual(by_num["total"], 1)
        by_client = self.client.get("/api/admin/orders?q=технопарк").get_json()
        self.assertGreaterEqual(by_client["total"], 5)
        self.assertTrue(all("ТехноПарк" in o["company"]["name"] for o in by_client["items"]))
        self.assertEqual(self.client.get("/api/admin/orders?q=несуществующий").get_json()["total"], 0)
        page2 = self.client.get("/api/admin/orders?page=2").get_json()
        self.assertEqual(page2["page"], 2)
        self.assertEqual(page2["per_page"], 12)
        self.assertEqual(len(page2["items"]), 12)
        self.assertEqual(self.client.get("/api/admin/orders?status=bad").status_code, 400)
        self.assertEqual(self.client.get("/api/admin/orders?export=bad").status_code, 400)

        # Карточка заказа: доступ и счёт
        failed_id = failed["items"][0]["id"]
        detail = self.client.get(f"/api/admin/orders/{failed_id}").get_json()["order"]
        self.assertEqual(detail["export"]["status"], "failed")
        self.assertTrue(detail["export"]["error"])
        self.assertEqual(detail["export"]["max_attempts"], 8)
        self.assertEqual(self.client.get(f"/api/orders/{failed_id}/invoice.pdf").status_code, 200)
        self.assertEqual(self.client.get("/api/admin/orders/999999").status_code, 404)


class IntegrationTests(PortalTestCase):
    def test_stock_sync_and_failure_preserves_stock(self):
        self.login_admin()
        integration = self.client.get("/api/admin/integration").get_json()
        self.assertEqual(integration["config"]["mode"], "mock")
        self.assertEqual(integration["stock"]["total"], 2500)
        self.assertEqual(integration["stock"]["last_status"], "success")
        self.assertGreaterEqual(integration["export_queue"]["sent"], 78)
        self.assertEqual(integration["export_queue"]["failed"], 1)
        self.assertEqual(integration["export_queue"]["exhausted"], 1)
        self.assertTrue(integration["logs"])
        self.assertTrue(integration["problems"])

        before = self.db_one("SELECT SUM(qty) AS total FROM stock")["total"]
        r = self.client.post("/api/admin/integration/sync-stock", headers=self.H())
        self.assertEqual(r.status_code, 200)
        result = r.get_json()["result"]
        self.assertTrue(result["ok"])
        self.assertEqual(result["updated"], 2500)
        self.assertGreater(result["changed"], 0)
        after = self.db_one("SELECT SUM(qty) AS total FROM stock")["total"]
        self.assertNotEqual(before, after)
        data = r.get_json()["integration"]
        self.assertEqual(data["stock"]["last_trigger"], "manual")
        self.assertEqual(data["stock"]["last_changed"], result["changed"])
        self.assertEqual(data["stock"]["next_sync_at"] > data["stock"]["updated_at"], True)
        latest_log = self.db_one("SELECT * FROM sync_log WHERE kind = 'stock' ORDER BY id DESC LIMIT 1")
        self.assertEqual(latest_log["status"], "success")
        self.assertEqual(latest_log["changed_count"], result["changed"])

        # Ошибка 1С: остатки не меняются, фиксируется ошибка и лог
        class BrokenAdapter:
            def fetch_stock(self):
                raise OneCError("1С: сервис недоступен (таймаут)")

        with patch.object(sync_module, "get_adapter", return_value=BrokenAdapter()):
            failed = self.client.post("/api/admin/integration/sync-stock", headers=self.H())
        self.assertEqual(failed.status_code, 200)
        fres = failed.get_json()["result"]
        self.assertFalse(fres["ok"])
        self.assertIn("сервис недоступен", fres["message"])
        self.assertEqual(self.db_one("SELECT SUM(qty) AS total FROM stock")["total"], after)
        data = failed.get_json()["integration"]
        self.assertEqual(data["stock"]["last_status"], "error")
        self.assertIn("сервис недоступен", data["stock"]["last_error"])
        self.assertEqual(data["stock"]["updated_at"], latest_log["finished_at"])
        err_log = self.db_one("SELECT * FROM sync_log WHERE kind = 'stock' ORDER BY id DESC LIMIT 1")
        self.assertEqual(err_log["status"], "error")

        # Следующий плановый запуск не долбит 1С сразу после ошибки
        with self.app.app_context():
            self.assertFalse(sync_module.stock_sync_due())

    def test_export_failure_auto_retry_and_manual_retry(self):
        self.login_client(1)
        sku = "SKF-6004-2RS"
        self.add_item(self.product(sku)["id"], 1)

        class FailingCreate:
            def create_order(self, payload):
                raise OneCError("1С: сервис временно недоступен")

        with patch.object(sync_module, "get_adapter", return_value=FailingCreate()):
            created = self.client.post("/api/orders", json=self.order_payload(), headers=self.H())
        self.assertEqual(created.status_code, 201, created.get_data(as_text=True))
        order = created.get_json()["order"]
        oid = order["id"]
        row = self.db_one("SELECT * FROM orders WHERE id = ?", (oid,))
        self.assertEqual(row["export_status"], "failed")
        self.assertEqual(row["export_attempts"], 1)
        self.assertIsNone(row["onec_order_id"])
        self.assertIn("временно недоступен", row["export_error"])
        self.assertEqual(self.db_one("SELECT COUNT(*) AS c FROM cart_items")["c"], 0)
        self.assertIsNone(self.db_one("SELECT * FROM mock_1c_orders WHERE portal_order_id = ?", (oid,)))

        # Сообщение об ошибке видно сотруднику
        self.logout()
        self.login_admin()
        detail = self.client.get(f"/api/admin/orders/{oid}").get_json()["order"]
        self.assertEqual(detail["export"]["status"], "failed")
        self.assertIn("временно недоступен", detail["export"]["error"])
        self.assertIn("confirmed", [t["value"] for t in detail["allowed_transitions"]])

        # Автоматический повтор ещё не наступил
        with self.app.app_context():
            res = sync_module.process_export_queue()
        self.assertEqual(res["attempted"], 0)

        # Наступает время повтора — 1С оживает, очередь отправляет заказ
        self.db_exec("UPDATE orders SET export_next_at = ? WHERE id = ?", (iso(utcnow() - timedelta(minutes=1)), oid))
        with self.app.app_context():
            res = sync_module.process_export_queue()
        self.assertEqual(res["attempted"], 1)
        self.assertEqual(res["succeeded"], 1)
        row = self.db_one("SELECT * FROM orders WHERE id = ?", (oid,))
        self.assertEqual(row["export_status"], "sent")
        self.assertEqual(row["export_attempts"], 2)
        self.assertIsNone(row["export_error"])
        self.assertTrue(row["onec_order_id"].startswith("ut-mock-"))
        self.assertIsNotNone(self.db_one("SELECT * FROM mock_1c_orders WHERE portal_order_id = ?", (oid,)))

        # Ручной повтор уже отправленного заказа идемпотентен
        again = self.client.post(f"/api/admin/orders/{oid}/export", headers=self.H())
        self.assertEqual(again.status_code, 200)
        self.assertTrue(again.get_json()["ok"])
        self.assertIn("уже передан", again.get_json()["message"])
        self.assertEqual(self.db_one("SELECT export_attempts FROM orders WHERE id = ?", (oid,))["export_attempts"], 2)

    def test_export_failure_manual_retry_from_failed_order(self):
        self.logout()
        self.login_admin()
        problem = self.db_one("SELECT id, order_number FROM orders WHERE export_status = 'failed'")
        self.assertIsNotNone(problem)
        retry = self.client.post(f"/api/admin/orders/{problem['id']}/export", headers=self.H())
        self.assertEqual(retry.status_code, 200)
        self.assertTrue(retry.get_json()["ok"])
        self.assertEqual(retry.get_json()["order"]["export"]["status"], "sent")
        self.assertEqual(retry.get_json()["order"]["export"]["attempts"], 9)
        integration = self.client.get("/api/admin/integration").get_json()
        self.assertEqual(integration["problems"], [])
        self.assertEqual(integration["export_queue"]["failed"], 0)

    def test_retry_all_problems_and_integration_bad_case(self):
        self.login_admin()
        # Сымитируем два проблемных заказа
        self.db_exec("UPDATE orders SET export_status = 'pending', export_attempts = 0, export_next_at = NULL WHERE id IN "
                     "(SELECT id FROM orders ORDER BY id DESC LIMIT 2)")
        integration = self.client.get("/api/admin/integration").get_json()
        self.assertEqual(len(integration["problems"]), 3)  # 1 исходная ошибка из демо-данных + 2 новых
        retry = self.client.post("/api/admin/integration/retry-problems", headers=self.H())
        self.assertEqual(retry.status_code, 200)
        result = retry.get_json()["result"]
        self.assertEqual((result["attempted"], result["succeeded"], result["failed"]), (3, 3, 0))
        self.assertEqual(retry.get_json()["integration"]["problems"], [])

        # При ошибке ручного повтора возвращается ok=false и понятное сообщение
        self.db_exec("UPDATE orders SET export_status = 'failed', export_error = 'старая ошибка', export_attempts = 2 WHERE id = 70")

        class BrokenCreate:
            def create_order(self, payload):
                raise OneCError("1С: сервис всё ещё недоступен")

        with patch.object(sync_module, "get_adapter", return_value=BrokenCreate()):
            fail = self.client.post("/api/admin/orders/70/export", headers=self.H())
        self.assertEqual(fail.status_code, 200)
        self.assertFalse(fail.get_json()["ok"])
        self.assertIn("всё ещё недоступен", fail.get_json()["message"])
        self.assertEqual(fail.get_json()["order"]["export"]["status"], "failed")
        self.assertEqual(fail.get_json()["order"]["export"]["attempts"], 3)


class _FakeOneCResponse:
    def __init__(self, payload, status=200):
        self.status = status
        self._body = json.dumps(payload, ensure_ascii=False).encode("utf-8")

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def read(self):
        return self._body


class _FakeOneCTransport:
    """Детерминированный HTTP-транспорт для проверки контракта HttpOneCAdapter.

    Подменяет urllib.request.urlopen: перехватывает Request (URL, метод, заголовки, тело)
    и возвращает подготовленные ответы или HTTP-ошибки, без реальных сокетов.
    """

    def __init__(self):
        self.requests = []
        self.stock_items = [{"sku": "SKF-6004-2RS", "quantity": 777}, {"sku": "BOS-M10X50", "quantity": 5}]
        self.fail_stock = False
        self.base_url = "http://onec.test/ut11"

    def _http_error(self, url, code, message):
        body = json.dumps({"error": message}, ensure_ascii=False).encode("utf-8")
        return urllib.error.HTTPError(url, code, message, {}, io.BytesIO(body))

    def __call__(self, request, timeout):
        headers = {key.lower(): value for key, value in request.header_items()}
        payload = json.loads(request.data.decode("utf-8")) if request.data else None
        self.requests.append({
            "method": request.get_method(), "url": request.full_url, "headers": headers,
            "payload": payload, "timeout": timeout,
        })
        path = request.full_url[len(self.base_url):]
        if request.get_method() == "GET":
            if not path.startswith("/hs/portal/v1/stock"):
                raise self._http_error(request.full_url, 404, "not found")
            if self.fail_stock:
                raise self._http_error(request.full_url, 500, "Ошибка чтения регистра остатков")
            return _FakeOneCResponse({"items": self.stock_items, "serverTime": "2026-12-22T10:00:00"})
        if request.get_method() == "POST":
            if not path.startswith("/hs/portal/v1/orders"):
                raise self._http_error(request.full_url, 404, "not found")
            if payload.get("comment") == "fail":
                raise self._http_error(request.full_url, 503, "Регламентное задание недоступно")
            return _FakeOneCResponse({"orderId": "onec-ref-000123", "number": "УТ-000123"}, status=201)
        raise self._http_error(request.full_url, 405, "method not allowed")


class HttpAdapterTests(PortalTestCase):
    def test_http_adapter_contract_with_fake_1c(self):
        transport = _FakeOneCTransport()
        with patch.object(HttpOneCAdapter, "_open", transport):
            adapter = HttpOneCAdapter(transport.base_url, "portal_user", "secret", timeout=5)
            items = adapter.fetch_stock()
            self.assertEqual(items, [{"sku": "SKF-6004-2RS", "quantity": 777}, {"sku": "BOS-M10X50", "quantity": 5}])
            req = transport.requests[-1]
            self.assertEqual(req["method"], "GET")
            self.assertEqual(req["url"], transport.base_url + "/hs/portal/v1/stock")
            self.assertEqual(req["timeout"], 5)
            expected_auth = "Basic " + base64.b64encode(b"portal_user:secret").decode()
            self.assertEqual(req["headers"].get("authorization"), expected_auth)
            self.assertEqual(req["headers"].get("x-portal-source"), "promkomplekt-b2b")
            self.assertEqual(req["headers"].get("accept"), "application/json")

            created = adapter.create_order({"orderNumber": "ORD-2026-00080", "payment": {"total": 1234.5}, "items": []})
            self.assertEqual(created, {"orderId": "onec-ref-000123", "number": "УТ-000123"})
            post = transport.requests[-1]
            self.assertEqual(post["method"], "POST")
            self.assertEqual(post["url"], transport.base_url + "/hs/portal/v1/orders")
            self.assertEqual(post["headers"].get("idempotency-key"), "ORD-2026-00080")
            self.assertEqual(post["headers"].get("authorization"), expected_auth)
            self.assertIn("application/json", post["headers"].get("content-type", ""))
            self.assertEqual(post["payload"]["orderNumber"], "ORD-2026-00080")
            self.assertEqual(post["payload"]["payment"]["total"], 1234.5)

            # Портативный сценарий: приложение в режиме http реально проходит весь путь обмена
            self.app.config.update({
                "ONEC_MODE": "http", "ONEC_BASE_URL": transport.base_url, "ONEC_USER": "portal_user",
                "ONEC_PASSWORD": "secret", "ONEC_TIMEOUT_SECONDS": 5,
            })
            self.login_admin()
            sync_resp = self.client.post("/api/admin/integration/sync-stock", headers=self.H())
            self.assertEqual(sync_resp.status_code, 200)
            result = sync_resp.get_json()["result"]
            self.assertTrue(result["ok"], result)
            self.assertEqual(result["updated"], 2)
            self.assertEqual(result["changed"], 2)
            self.assertEqual(self.db_one("SELECT qty FROM stock WHERE product_id = ?", (self.product("SKF-6004-2RS")["id"],))["qty"], 777)
            self.assertEqual(self.db_one("SELECT qty FROM stock WHERE product_id = ?", (self.product("BOS-M10X50")["id"],))["qty"], 5)
            integration = sync_resp.get_json()["integration"]
            self.assertEqual(integration["config"]["mode"], "http")
            self.assertEqual(integration["config"]["base_url"], transport.base_url)

            # Оформление заказа с HTTP-вызовом
            self.logout()
            self.login_client(1)
            order = self.place_order([("SKF-6004-2RS", 2)])["order"]
            row = self.db_one("SELECT * FROM orders WHERE id = ?", (order["id"],))
            self.assertEqual(row["export_status"], "sent")
            self.assertEqual(row["onec_order_id"], "onec-ref-000123")
            self.assertEqual(row["onec_number"], "УТ-000123")
            post = transport.requests[-1]
            self.assertEqual(post["method"], "POST")
            self.assertEqual(post["url"], transport.base_url + "/hs/portal/v1/orders")
            self.assertEqual(post["payload"]["orderNumber"], order["order_number"])
            self.assertEqual(post["payload"]["company"]["inn"], "7701234567")
            self.assertEqual(post["payload"]["items"][0]["sku"], "SKF-6004-2RS")
            self.assertEqual(post["payload"]["items"][0]["quantity"], 2)
            self.assertTrue(post["payload"]["payment"]["pricesIncludeVat"])
            self.assertEqual(post["headers"].get("idempotency-key"), order["order_number"])

            # Ошибка HTTP превращается в понятное исключение без утечки пароля
            transport.fail_stock = True
            with self.assertRaises(OneCError) as ctx:
                adapter.fetch_stock()
            self.assertIn("HTTP 500", str(ctx.exception))
            self.assertIn("Ошибка чтения регистра остатков", str(ctx.exception))
            self.assertNotIn("secret", str(ctx.exception))
            transport.fail_stock = False
            with self.assertRaises(OneCError) as ctx:
                adapter.create_order({"orderNumber": "X", "comment": "fail"})
            self.assertIn("HTTP 503", str(ctx.exception))
            self.assertIn("Регламентное задание недоступно", str(ctx.exception))

    def test_http_adapter_invalid_config_and_network_errors(self):
        with self.assertRaises(OneCError):
            HttpOneCAdapter("")
        transport = _FakeOneCTransport()
        with patch.object(HttpOneCAdapter, "_open", transport):
            adapter = HttpOneCAdapter(transport.base_url, timeout=2, stock_path="/wrong")
            with self.assertRaises(OneCError) as ctx:
                adapter.fetch_stock()
            self.assertIn("HTTP 404", str(ctx.exception))
        # Сетевая ошибка заворачивается в OneCError (GET повторяется один раз)
        class UnreachableTransport:
            def __init__(self):
                self.calls = []

            def __call__(self, request, timeout):
                self.calls.append(request.full_url)
                raise urllib.error.URLError("connection refused")

        unreachable = UnreachableTransport()
        with patch.object(HttpOneCAdapter, "_open", unreachable):
            adapter = HttpOneCAdapter(transport.base_url, timeout=2)
            with self.assertRaises(OneCError) as ctx:
                adapter.fetch_stock()
            self.assertIn("Нет соединения с 1С", str(ctx.exception))
            self.assertEqual(len(unreachable.calls), 2)
            unreachable.calls.clear()
            with self.assertRaises(OneCError):
                adapter.create_order({"orderNumber": "ORD-1"})
            self.assertEqual(len(unreachable.calls), 1)  # POST не повторяется транспортом: повтором управляет очередь


if __name__ == "__main__":
    unittest.main(verbosity=2)
