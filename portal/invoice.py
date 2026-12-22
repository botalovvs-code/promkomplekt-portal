"""Генерация счёта на оплату в PDF (ReportLab, шрифты DejaVu с кириллицей)."""
from __future__ import annotations

import io
from datetime import timedelta, timezone
from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from .utils import fmt_money, money, parse_iso

FONT_DIR = Path(__file__).resolve().parent / "static" / "fonts"
FONT = "DejaVuSans"
FONT_BOLD = "DejaVuSans-Bold"

INK = colors.HexColor("#132238")
MUTED = colors.HexColor("#667085")
ACCENT = colors.HexColor("#1D5BD8")
LIGHT = colors.HexColor("#F2F5F9")
BORDER = colors.HexColor("#D9E0E8")
WHITE = colors.white
MSK = timezone(timedelta(hours=3))

_registered = False


def _register_fonts() -> None:
    global _registered
    if _registered:
        return
    regular = FONT_DIR / "DejaVuSans.ttf"
    bold = FONT_DIR / "DejaVuSans-Bold.ttf"
    if not regular.exists() or not bold.exists():
        raise RuntimeError("Не найдены шрифты DejaVu для генерации PDF (portal/static/fonts)")
    pdfmetrics.registerFont(TTFont(FONT, str(regular)))
    pdfmetrics.registerFont(TTFont(FONT_BOLD, str(bold)))
    _registered = True


def _styles() -> dict[str, ParagraphStyle]:
    return {
        "brand": ParagraphStyle("brand", fontName=FONT_BOLD, fontSize=15, leading=18, textColor=WHITE),
        "brand_sub": ParagraphStyle("brand_sub", fontName=FONT, fontSize=7.5, leading=10, textColor=colors.HexColor("#C9D5E6")),
        "doc_title": ParagraphStyle("doc_title", fontName=FONT_BOLD, fontSize=15, leading=18, textColor=INK, alignment=TA_RIGHT),
        "doc_sub": ParagraphStyle("doc_sub", fontName=FONT, fontSize=8, leading=11, textColor=MUTED, alignment=TA_RIGHT),
        "section": ParagraphStyle("section", fontName=FONT_BOLD, fontSize=7.2, leading=9, textColor=ACCENT, spaceAfter=3),
        "body": ParagraphStyle("body", fontName=FONT, fontSize=8, leading=11.2, textColor=INK),
        "body_small": ParagraphStyle("body_small", fontName=FONT, fontSize=7.2, leading=10, textColor=MUTED),
        "th": ParagraphStyle("th", fontName=FONT_BOLD, fontSize=7.4, leading=9.5, textColor=INK),
        "th_right": ParagraphStyle("th_right", fontName=FONT_BOLD, fontSize=7.4, leading=9.5, textColor=INK, alignment=TA_RIGHT),
        "th_center": ParagraphStyle("th_center", fontName=FONT_BOLD, fontSize=7.4, leading=9.5, textColor=INK, alignment=TA_CENTER),
        "cell": ParagraphStyle("cell", fontName=FONT, fontSize=7.6, leading=10.2, textColor=INK),
        "cell_bold": ParagraphStyle("cell_bold", fontName=FONT_BOLD, fontSize=7.8, leading=10.2, textColor=INK),
        "cell_small": ParagraphStyle("cell_small", fontName=FONT, fontSize=6.8, leading=9, textColor=MUTED),
        "cell_center": ParagraphStyle("cell_center", fontName=FONT, fontSize=7.6, leading=10.2, textColor=INK, alignment=TA_CENTER),
        "cell_right": ParagraphStyle("cell_right", fontName=FONT, fontSize=7.6, leading=10.2, textColor=INK, alignment=TA_RIGHT),
        "sum_label": ParagraphStyle("sum_label", fontName=FONT, fontSize=8, leading=12, textColor=INK),
        "sum_label_bold": ParagraphStyle("sum_label_bold", fontName=FONT_BOLD, fontSize=8.8, leading=13, textColor=INK),
        "sum_label_muted": ParagraphStyle("sum_label_muted", fontName=FONT, fontSize=7.4, leading=11, textColor=MUTED),
        "sum_value": ParagraphStyle("sum_value", fontName=FONT, fontSize=8, leading=12, textColor=INK, alignment=TA_RIGHT),
        "sum_value_bold": ParagraphStyle("sum_value_bold", fontName=FONT_BOLD, fontSize=9.2, leading=13, textColor=INK, alignment=TA_RIGHT),
        "sum_value_muted": ParagraphStyle("sum_value_muted", fontName=FONT, fontSize=7.4, leading=11, textColor=MUTED, alignment=TA_RIGHT),
        "note": ParagraphStyle("note", fontName=FONT, fontSize=7.4, leading=10.4, textColor=colors.HexColor("#344054")),
        "sig": ParagraphStyle("sig", fontName=FONT, fontSize=8, leading=11, textColor=INK),
        "words": ParagraphStyle("words", fontName=FONT, fontSize=7.8, leading=10.5, textColor=INK),
    }


# ---------------------------------------------------------------------------
# Сумма прописью
# ---------------------------------------------------------------------------

_ONES_M = ["", "один", "два", "три", "четыре", "пять", "шесть", "семь", "восемь", "девять"]
_ONES_F = ["", "одна", "две", "три", "четыре", "пять", "шесть", "семь", "восемь", "девять"]
_TEENS = ["десять", "одиннадцать", "двенадцать", "тринадцать", "четырнадцать", "пятнадцать", "шестнадцать",
          "семнадцать", "восемнадцать", "девятнадцать"]
_TENS = ["", "", "двадцать", "тридцать", "сорок", "пятьдесят", "шестьдесят", "семьдесят", "восемьдесят", "девяносто"]
_HUNDREDS = ["", "сто", "двести", "триста", "четыреста", "пятьсот", "шестьсот", "семьсот", "восемьсот", "девятьсот"]


def _plural(n: int, forms: tuple[str, str, str]) -> str:
    n = abs(n) % 100
    if 11 <= n <= 19:
        return forms[2]
    n1 = n % 10
    if n1 == 1:
        return forms[0]
    if 2 <= n1 <= 4:
        return forms[1]
    return forms[2]


def _triad(n: int, feminine: bool = False) -> list[str]:
    words: list[str] = []
    hundreds, rest = divmod(n, 100)
    tens, ones = divmod(rest, 10)
    if hundreds:
        words.append(_HUNDREDS[hundreds])
    if tens == 1:
        words.append(_TEENS[ones])
    else:
        if tens:
            words.append(_TENS[tens])
        if ones:
            words.append((_ONES_F if feminine else _ONES_M)[ones])
    return words


def amount_in_words(amount: float) -> str:
    total = money(amount)
    rubles = int(total)
    kopecks = int(round((total - rubles) * 100))
    if kopecks >= 100:
        rubles += 1
        kopecks = 0
    if rubles == 0:
        words = ["ноль"]
    else:
        words: list[str] = []
        millions, rest = divmod(rubles, 1_000_000)
        thousands, units = divmod(rest, 1000)
        if millions:
            words += _triad(millions) + [_plural(millions, ("миллион", "миллиона", "миллионов"))]
        if thousands:
            words += _triad(thousands, feminine=True) + [_plural(thousands, ("тысяча", "тысячи", "тысяч"))]
        if units:
            words += _triad(units)
    text = " ".join(words)
    rub_word = _plural(rubles, ("рубль", "рубля", "рублей"))
    kop_word = _plural(kopecks, ("копейка", "копейки", "копеек"))
    text = f"{text} {rub_word} {kopecks:02d} {kop_word}"
    return text[0].upper() + text[1:]


# ---------------------------------------------------------------------------
# PDF
# ---------------------------------------------------------------------------

def _esc(value) -> str:
    return escape(str(value if value is not None else ""))


def _dt(value) -> str:
    dt = parse_iso(value)
    if not dt:
        return ""
    return dt.astimezone(MSK).strftime("%d.%m.%Y")


def _datetime(value) -> str:
    dt = parse_iso(value)
    if not dt:
        return ""
    return dt.astimezone(MSK).strftime("%d.%m.%Y %H:%M")


def _money(value) -> str:
    return fmt_money(value).replace("\u00a0", " ")


def build_invoice_pdf(order: dict, seller: dict, vat_rate: float = 20.0) -> bytes:
    """Формирует счёт на оплату по данным заказа (order detail)."""
    _register_fonts()
    st = _styles()
    buffer = io.BytesIO()
    doc = SimpleDocTemplate(
        buffer, pagesize=A4, rightMargin=15 * mm, leftMargin=15 * mm, topMargin=13 * mm, bottomMargin=18 * mm,
        title=f"Счёт на оплату {order['invoice_number']}", author=seller["name"],
    )
    width = doc.width
    order_date = _dt(order["created_at"])
    company = order["company"]
    customer = order["customer"]
    manager = order.get("manager") or {}
    items = order["items"]
    total_people = len(items) + (1 if float(order["delivery_cost"]) > 0 else 0)

    story: list = []

    # Шапка
    header_left = [
        Paragraph(_esc(seller.get("short_name", "ПромКомплект").upper()), st["brand"]),
        Spacer(1, 2),
        Paragraph("Оптовые поставки промышленных комплектующих", st["brand_sub"]),
    ]
    header_right = [
        Paragraph("СЧЁТ НА ОПЛАТУ", st["doc_title"]),
        Spacer(1, 2),
        Paragraph(f"№ {_esc(order['invoice_number'])} от {order_date}", st["doc_sub"]),
    ]
    header = Table([[header_left, header_right]], colWidths=[width * 0.52, width * 0.48])
    header.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (0, 0), INK),
        ("BACKGROUND", (1, 0), (1, 0), LIGHT),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (0, 0), 12), ("RIGHTPADDING", (0, 0), (0, 0), 10),
        ("LEFTPADDING", (1, 0), (1, 0), 10), ("RIGHTPADDING", (1, 0), (1, 0), 12),
        ("TOPPADDING", (0, 0), (-1, -1), 9), ("BOTTOMPADDING", (0, 0), (-1, -1), 9),
    ]))
    story.append(header)
    story.append(Spacer(1, 9))

    # Поставщик / покупатель
    seller_text = (
        f"<b>{_esc(seller['name'])}</b><br/>"
        f"{_esc(seller['legal_address'])}<br/>"
        f"ИНН {_esc(seller['inn'])} · КПП {_esc(seller['kpp'])} · ОГРН {_esc(seller['ogrn'])}<br/>"
        f"Тел.: {_esc(seller['phone'])} · {_esc(seller['email'])}<br/>"
        f"Банк: {_esc(seller['bank_name'])}<br/>"
        f"БИК {_esc(seller['bik'])} · к/с {_esc(seller['corr_account'])}<br/>"
        f"р/с {_esc(seller['settlement_account'])}"
    )
    buyer_text = (
        f"<b>{_esc(company['name'])}</b><br/>"
        f"ИНН {_esc(company.get('inn') or '—')} · КПП {_esc(company.get('kpp') or '—')}<br/>"
        f"{_esc(company.get('legal_address') or '—')}<br/>"
        f"Контакт: {_esc(customer['contact_name'])}, {_esc(customer['contact_phone'])}"
        + (f"<br/>E-mail: {_esc(customer['contact_email'])}" if customer.get("contact_email") else "")
        + f"<br/>Ваш менеджер: {_esc(manager.get('full_name') or '—')}"
        + (f", {_esc(manager['phone'])}" if manager.get("phone") else "")
    )
    parties = Table([
        [Paragraph("ПОСТАВЩИК", st["section"]), Paragraph("ПОКУПАТЕЛЬ", st["section"])],
        [Paragraph(seller_text, st["body"]), Paragraph(buyer_text, st["body"])],
    ], colWidths=[width * 0.5 - 4, width * 0.5 - 4])
    parties.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (0, -1), 12),
        ("RIGHTPADDING", (1, 0), (1, -1), 0), ("TOPPADDING", (0, 0), (-1, -1), 0),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
    ]))
    story.append(parties)
    story.append(Spacer(1, 8))

    # Таблица позиций
    col_widths = [24, width - 24 - 40 - 26 - 66 - 80, 40, 26, 66, 80]
    table_rows = [[
        Paragraph("№", st["th_center"]), Paragraph("Наименование товара", st["th"]),
        Paragraph("Кол-во", st["th_center"]), Paragraph("Ед.", st["th_center"]),
        Paragraph("Цена, ₽", st["th_right"]), Paragraph("Сумма, ₽", st["th_right"]),
    ]]
    style_cmds = [
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E9EEF5")),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LINEBELOW", (0, 0), (-1, 0), 0.7, INK),
        ("LINEBELOW", (0, 1), (-1, -1), 0.35, BORDER),
        ("BOX", (0, 0), (-1, -1), 0.5, BORDER),
        ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ("LEFTPADDING", (0, 0), (-1, -1), 5), ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("ALIGN", (0, 0), (0, -1), "CENTER"),
    ]
    for idx, it in enumerate(items, start=1):
        title = f"<b>{_esc(it['name'])}</b>"
        meta_parts = [f"Артикул: {_esc(it['sku'])}"]
        if it.get("brand"):
            meta_parts.append(f"Бренд: {_esc(it['brand'])}")
        if it.get("discount_percent"):
            meta_parts.append(f"Скидка {str(it['discount_percent']).replace('.', ',').rstrip('0').rstrip(',')}%")
        cell = [Paragraph(title, st["cell"]), Paragraph(" · ".join(meta_parts), st["cell_small"])]
        table_rows.append([
            Paragraph(str(idx), st["cell_center"]),
            cell,
            Paragraph(str(it["qty"]), st["cell_center"]),
            Paragraph(_esc(it["unit"]), st["cell_center"]),
            Paragraph(_money(it["price"]), st["cell_right"]),
            Paragraph(_money(it["line_total"]), st["cell_right"]),
        ])
    if float(order["delivery_cost"]) > 0:
        table_rows.append([
            Paragraph(str(len(items) + 1), st["cell_center"]),
            Paragraph("<b>Доставка до адреса получателя</b>", st["cell"]),
            Paragraph("1", st["cell_center"]),
            Paragraph("усл.", st["cell_center"]),
            Paragraph(_money(order["delivery_cost"]), st["cell_right"]),
            Paragraph(_money(order["delivery_cost"]), st["cell_right"]),
        ])
    items_table = Table(table_rows, colWidths=col_widths, repeatRows=1)
    items_table.setStyle(TableStyle(style_cmds + [("VALIGN", (1, 1), (1, -1), "TOP")]))
    story.append(items_table)
    story.append(Spacer(1, 9))

    # Итоги справа
    totals_rows = [
        [Paragraph(f"Товары ({len(items)} поз.)", st["sum_label"]),
         Paragraph(_money(order["subtotal"]), st["sum_value"])],
    ]
    if float(order["delivery_cost"]) > 0:
        totals_rows.append([Paragraph("Доставка", st["sum_label"]), Paragraph(_money(order["delivery_cost"]), st["sum_value"])])
    totals_rows += [
        [Paragraph("Итого к оплате", st["sum_label_bold"]), Paragraph(_money(order["total_amount"]), st["sum_value_bold"])],
        [Paragraph(f"В том числе НДС {str(vat_rate).replace('.', ',').rstrip('0').rstrip(',')}%", st["sum_label_muted"]),
         Paragraph(_money(order["vat_included"]), st["sum_value_muted"])],
    ]
    totals = Table(totals_rows, colWidths=[width * 0.32, width * 0.2])
    totals.setStyle(TableStyle([
        ("LINEABOVE", (0, 0), (-1, 0), 0.4, BORDER),
        ("LINEABOVE", (0, 2), (-1, 2), 0.7, INK),
        ("LINEBELOW", (0, 2), (-1, 2), 0.7, INK),
        ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
    ]))
    totals_wrap = Table([["", totals]], colWidths=[width - totals._argW[0] - totals._argW[1], totals._argW[0] + totals._argW[1]])
    totals_wrap.setStyle(TableStyle([
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
    ]))
    story.append(totals_wrap)
    story.append(Spacer(1, 6))

    words = (f"Сумма прописью: <b>{_esc(amount_in_words(order['total_amount']))}</b>. "
             f"Всего наименований: {total_people}, на сумму {_money(order['total_amount'])} ₽.")
    story.append(Paragraph(words, st["words"]))
    story.append(Spacer(1, 8))

    # Условия
    if customer["delivery_method"] == "pickup":
        delivery_line = f"Самовывоз со склада: {_esc(order.get('pickup_address') or seller['warehouse_address'])}."
    else:
        delivery_line = (f"Доставка по адресу: {_esc(customer.get('delivery_address') or '—')}. "
                         f"Стоимость доставки включена в счёт.")
    price_list = order.get("price_list_name") or ""
    discount = order.get("discount_percent") or 0
    price_note = f"Цены сформированы по прайс-листу «{_esc(price_list)}»"
    if discount:
        price_note += f" со скидкой {str(discount).replace('.', ',').rstrip('0').rstrip(',')}%"
    price_note += f"; цены указаны с НДС {str(vat_rate).replace('.', ',').rstrip('0').rstrip(',')}%."
    note_text = (
        f"<b>Основание:</b> заказ № {_esc(order['order_number'])} от {order_date}. {price_note}<br/>"
        f"{delivery_line}<br/>"
        "Счёт действителен для оплаты в течение 5 банковских дней. Товар отпускается при поступлении оплаты "
        "на расчётный счёт поставщика. В назначении платежа укажите номер счёта."
    )
    if customer.get("comment"):
        note_text += f"<br/>Комментарий к заказу: {_esc(customer['comment'])}"
    note_box = Table([[Paragraph(note_text, st["note"])]], colWidths=[width])
    note_box.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), LIGHT),
        ("BOX", (0, 0), (-1, -1), 0.4, BORDER),
        ("LEFTPADDING", (0, 0), (-1, -1), 9), ("RIGHTPADDING", (0, 0), (-1, -1), 9),
        ("TOPPADDING", (0, 0), (-1, -1), 7), ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
    ]))
    story.append(note_box)
    story.append(Spacer(1, 18))

    # Подписи
    sig_table = Table([
        [Paragraph("Руководитель", st["sig"]), Paragraph("_____________________", st["sig"]),
         Paragraph(_esc(seller["director"]), st["sig"])],
        [Paragraph("Главный бухгалтер", st["sig"]), Paragraph("_____________________", st["sig"]),
         Paragraph(_esc(seller["accountant"]), st["sig"])],
    ], colWidths=[100, 120, width - 220])
    sig_table.setStyle(TableStyle([
        ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 4),
        ("TEXTCOLOR", (2, 0), (2, -1), MUTED),
    ]))
    story.append(sig_table)

    footer_left = f"{seller['name']} · счёт № {order['invoice_number']} от {order_date}"

    def draw_footer(canvas, document):
        canvas.saveState()
        canvas.setFont(FONT, 7)
        canvas.setFillColor(MUTED)
        canvas.setStrokeColor(BORDER)
        canvas.setLineWidth(0.4)
        y = 12 * mm
        canvas.line(document.leftMargin, y + 8, A4[0] - document.rightMargin, y + 6)
        canvas.drawString(document.leftMargin, y - 2, footer_left)
        canvas.drawRightString(A4[0] - document.rightMargin, y - 2, f"Страница {document.page}")
        canvas.restoreState()

    doc.build(story, onFirstPage=draw_footer, onLaterPages=draw_footer)
    return buffer.getvalue()
