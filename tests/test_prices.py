"""Source and comparability checks for OpenAI web-search results. No network calls."""

import json
import os
import unittest
from datetime import date, timedelta
from unittest.mock import patch

from recognition import prices


class SalesEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.today = date(2026, 12, 1)
        self.item = {"model": "WH-1000XM5"}
        self.url = "https://www.ebay.com/itm/123456789012"
        self.sale = {
            "url": self.url, "title": "Sony WH1000XM5 headphones", "currency": "USD",
            "salePrice": 150.5, "shipping": 0, "soldOn": "2026-11-20",
            "saleEvidence": "Sold US $150.50", "dateEvidence": "Sold Nov. 20, 2026",
            "shippingEvidence": "Free shipping", "usSale": True,
            "matchesItemConditionPackage": True, "matchEvidence": "Good condition, with case.",
        }

    def response(self, data, sources=None):
        blocks = []
        if sources is not None:
            blocks.append({"type": "web_search_call", "status": "completed", "action": {
                "type": "search", "sources": [{"type": "url", "url": url} for url in sources]}})
        blocks.append({"type": "message", "content": [{"type": "output_text", "text": json.dumps(data)}]})
        return {"status": "completed", "output": blocks}

    def extract(self, records, sources):
        return prices.extract_sales(self.response({"comparables": records}, sources), self.today, self.item)["comparables"]

    def test_seller_name_guides_price_research_and_rejects_sales_for_previous_model(self):
        self.item = prices.reviewed_item({"item": {"name": "Sony WH-1000XM5", "notes": "Ear pads replaced."}})
        self.assertTrue(prices.pricing_identity(self.item))
        self.assertEqual(json.loads(prices.search_request(self.item, self.today)["input"])["name"], self.item["name"])
        self.assertEqual(len(self.extract([self.sale], [self.url])), 1)
        for other in ("Sony WH-1000XM4", "Sony WH-1000XM50", "Case for Sony WH-1000XM5"):
            self.item = prices.reviewed_item({"item": {"name": other}})
            self.assertEqual(self.extract([self.sale], [self.url]), [])
        self.item = prices.reviewed_item({"item": {"name": "Handheld audio recorder"}})
        self.assertEqual(prices.plausible_estimate(37, self.item), 37)
        self.assertEqual(self.extract([self.sale], [self.url]), [])

    def test_normalizes_direct_sold_page_links_and_deduplicates_same_listing(self):
        tracked = self.url + "?utm_source=web"
        slug = "https://ebay.com/itm/sony-headphones/123456789012"
        entries = self.extract([self.sale, {**self.sale, "url": slug}], [tracked])
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]["url"], self.url)
        self.assertEqual(entries[0]["price"], 150.5)
        self.assertEqual(entries[0]["source"], "eBay")

    def test_skips_nonmatching_unconsulted_or_nontransaction_urls(self):
        self.assertEqual(self.extract([self.sale], []), [])
        for url in ["http://www.ebay.com/itm/123456789012", self.url + "?var=123",
                    "https://swappa.com/prices/headphones", "https://www.ebay.com/sch/i.html",
                    "https://www.ebay.com.example.org/itm/123456789012", "https://invalid@swappa.com/listing/view/LAAB12345"]:
            with self.subTest(url=url):
                self.assertEqual(self.extract([{**self.sale, "url": url}], [url]), [])
        self.assertEqual(self.extract([self.sale], ["https://www.ebay.com/itm/123456789013"]), [])

    def test_skips_ambiguous_prices_items_dates_shipping_and_sold_status(self):
        for change in [
            {"currency": "CAD"}, {"saleEvidence": "Sold C $150.50"},
            {"usSale": False}, {"matchesItemConditionPackage": False},
            {"title":"Sony WH1000XM4"}, {"title":"Sony WH1000XM5 for parts"},
            {"saleEvidence": "$150.50 Buy It Now"}, {"saleEvidence": "Best offer accepted, sold $150.50"},
            {"salePrice": 149}, {"salePrice": 0}, {"salePrice": True}, {"salePrice": float("nan")},
            {"shipping": 7.5}, {"shippingEvidence": "Shipping calculated at checkout"},
            {"dateEvidence": "Listed Nov. 20, 2026"}, {"soldOn": "2026-02-30"},
            {"soldOn": "2026-11-01"}, {"soldOn": "2026-12-02", "dateEvidence":"Sold 2026-12-02"},
        ]:
            with self.subTest(change=change):
                self.assertEqual(self.extract([{**self.sale, **change}], [self.url]), [])

    def test_retains_last_day_in_the_180_day_window(self):
        for days, count in [(180, 1), (181, 0)]:
            day = (self.today - timedelta(days=days)).isoformat()
            sale = {**self.sale, "soldOn": day, "dateEvidence": "Sold " + day}
            self.assertEqual(len(self.extract([sale], [self.url])), count)

    def test_model_free_mug_requires_same_material_capacity_and_package(self):
        self.item = prices.reviewed_item({"item": {"category": "Ceramic coffee mug", "visibleDetails": "12 oz",
                                                 "condition": "Good", "included": "No accessories"}})
        sale = {**self.sale, "title": "12-ounce ceramic coffee mug", "matchEvidence": "Single mug in good condition"}
        self.assertEqual(len(self.extract([sale], [self.url])), 1)
        for title in ["16-ounce ceramic coffee mug", "12-ounce steel coffee mug", "12-ounce ceramic bowl",
                      "Set of 4 ceramic coffee mugs, 12 oz", "Ceramic coffee mug, 12 oz or 16 oz",
                      "Smart heated ceramic coffee mug, 12 oz"]:
            with self.subTest(title=title):
                mismatch = {**sale, "title": title, "matchEvidence": "Good condition."}
                self.assertEqual(self.extract([mismatch], [self.url]), [])

    def test_model_free_search_never_substitutes_category_estimates_for_exact_sales(self):
        for category, details in [("Headphones", "Plastic, 12 oz"), ("Smart mug", "Ceramic 12 oz"),
                                  ("Item", "Ceramic 12 oz"), ("Coffee mug", "Ceramic"),
                                  ("Coffee mug", "12 oz")]:
            with self.subTest(category=category, details=details):
                self.item = prices.reviewed_item({"item": {"model": "unknown", "category": category, "visibleDetails": details,
                                                          "condition": "Used", "included": "None"}})
                row = {**self.sale, "title": category + " " + details}
                self.assertEqual(self.extract([row], [self.url]), [])

    def test_rough_estimate_limits_for_ambiguous_damaged_or_sparse_high_value_items(self):
        mug = {"category": "Ceramic coffee mug"}
        self.assertEqual(prices.plausible_estimate(12, mug), 12)
        for value in (1000000.01, -1, 0, True, "12", 2.318, float("nan"), float("inf")):
            self.assertIsNone(prices.plausible_estimate(value, mug))
        self.assertIsNone(prices.plausible_estimate(12, {"category":"unidentified object"}))
        self.assertEqual(prices.plausible_estimate(3, {**mug, "notes":"Chipped rim"}), 3)
        self.assertEqual(prices.plausible_estimate(12, {**mug, "notes":"Not chipped"}), 12)
        # The application supports scarce specialty pieces without a serial or model number.
        self.assertEqual(prices.plausible_estimate(18000, {"category": "Concert grand piano", "brand": "Steinway"}), 18000)

    def test_pricing_identity_uses_short_names_contextual_model_numbers_and_visible_identity(self):
        for item in [
            {"category": "TV"}, {"model": "PS5"},
            {"category": "Electronics", "brand": "Sony", "model": "A7"},
            {"brand": "Nokia", "model": "3310"},
            {"category": "Electronics", "visibleDetails": "The back label reads Xbox Series S."},
            {"visibleDetails": "A coffee mug with a glazed rim."},
        ]:
            with self.subTest(item=item):
                self.assertTrue(prices.pricing_identity(item))
                self.assertEqual(prices.plausible_estimate(10, item), 10)
        for item in [
            {"category": "Unknown item", "visibleDetails": "Matte rectangular body, white with black buttons."},
            {"model": "42", "color": "Blue"}, {"brand": "Microsoft", "model": "512GB"},
            {"category": "black rectangular plastic object"},
            {"category": "Unknown accessory", "visibleDetails": "Compatible with Xbox Series S."},
            {"category": "Electronics", "brand": "Microsoft", "visibleDetails": "Green circular logo, white surface"},
        ]:
            with self.subTest(item=item):
                self.assertFalse(prices.pricing_identity(item))
                self.assertIsNone(prices.plausible_estimate(10, item))

    def test_as_is_items_only_accept_sales_disclosing_the_same_issue(self):
        self.item.update({"category": "Headphones", "notes": "Does not power on"})
        self.assertEqual(self.extract([self.sale], [self.url]), [])
        untested = {**self.sale, "matchEvidence": "Untested, casing intact"}
        self.assertEqual(self.extract([untested], [self.url]), [])
        same_issue = {**self.sale, "matchEvidence": "Unit won't turn on"}
        self.assertEqual(len(self.extract([same_issue], [self.url])), 1)
        self.assertEqual(prices.plausible_estimate(20, self.item), 20)
        self.assertIsNone(prices.plausible_estimate(None, self.item))

        self.item["notes"] = "Not tested"
        self.assertEqual(self.extract([self.sale], [self.url]), [])
        self.assertEqual(len(self.extract([untested], [self.url])), 1)
        self.item["notes"] = "Damaged"
        self.assertEqual(self.extract([self.sale], [self.url]), [])

    def test_unconsulted_and_mismatched_rows_leave_the_independent_estimate_available(self):
        # A completed model message may still be useful when search consulted no individual listing.
        data = {"comparables": [self.sale], "estimateUsd": 97}
        for sources in (None, [], ["https://www.ebay.com/sch/i.html"]):
            self.assertEqual(prices.extract_sales(self.response(data, sources), self.today, self.item),
                             {"comparables": [], "estimateUsd": 97})
        rows = [{**self.sale, "url": self.url[:-1] + str(i), "title": "Sony WH1000XM4"} for i in range(3)]
        response = self.response({"comparables": rows, "estimateUsd": 97}, [row["url"] for row in rows])
        self.assertEqual(prices.extract_sales(response, self.today, self.item), {"comparables": [], "estimateUsd": 97})

    def test_estimate_remains_when_three_sourced_prices_are_too_far_apart_for_a_range(self):
        rows = [{**self.sale, "url": self.url[:-1] + str(i), "salePrice": amount, "saleEvidence": f"Sold US ${amount}"}
                for i, amount in enumerate((5, 100, 4000))]
        response = self.response({"comparables": rows, "estimateUsd": 130}, [row["url"] for row in rows])
        parsed = prices.extract_sales(response, self.today, self.item)
        self.assertEqual([r["price"] for r in parsed["comparables"]], [5, 100, 4000])
        self.assertEqual(parsed["estimateUsd"], 130)

    def test_default_model_and_reasoning_only_fallback_use_distinct_capabilities(self):
        with patch.dict(os.environ, {"OPENAI_PRICE_MODEL": ""}):
            search = prices.search_request(self.item, self.today)
            fallback = prices.estimate_request(self.item)
        self.assertEqual(search["model"], "gpt-6.2-astra")
        self.assertEqual(search["reasoning"], {"effort": "medium"})
        self.assertGreaterEqual(search["max_output_tokens"], 8192)
        self.assertEqual(fallback["model"], search["model"])
        self.assertEqual(fallback["reasoning"], search["reasoning"])
        self.assertNotIn("tools", fallback)
        self.assertNotIn("include", fallback)
        self.assertEqual(fallback["text"]["format"]["schema"]["required"], ["estimateUsd"])
        self.assertEqual(json.loads(fallback["input"]), self.item)
        with patch.dict(os.environ, {"OPENAI_PRICE_MODEL": "gpt-4.1-mini"}):
            for request in [prices.search_request(self.item, self.today), prices.estimate_request(self.item)]:
                self.assertEqual(request["model"], "gpt-4.1-mini")
                self.assertNotIn("reasoning", request)

    def test_reasoning_only_parser_never_accepts_sales_or_a_refusal_as_an_estimate(self):
        response = self.response({"estimateUsd": 19, "comparables": [self.sale]}, [self.url])
        self.assertEqual(prices.extract_estimate(response, self.item), {"comparables": [], "estimateUsd": 19})
        declined = {"status": "completed", "output": [{"type": "message", "content": [{"type": "refusal"}]}]}
        with self.assertRaises(prices.PriceRefusal):
            prices.extract_estimate(declined, self.item)
