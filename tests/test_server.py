"""Exercise the Resellio HTTP API with local fixtures and a simulated vision provider."""

import base64
import http.client
import io
import json
import os
import sys
import unittest
import warnings
from contextlib import ExitStack
from datetime import date, timedelta
from pathlib import Path
from types import SimpleNamespace
from threading import Event
from unittest.mock import Mock, patch
from urllib.error import HTTPError, URLError

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server


# One PNG pixel keeps image validation active in every upload test.
PNG_DATA = (
    "data:image/png;base64,"
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk"
    "+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


class MemorySocket:
    """Feed HTTP bytes through the real handler without a network connection."""

    def __init__(self, incoming):
        self.incoming = io.BytesIO(incoming)
        self.outgoing = bytearray()

    def makefile(self, mode, *args):
        return self.incoming

    def sendall(self, data):
        self.outgoing.extend(data)


class LauncherTests(unittest.TestCase):
    def test_waits_for_open_command_and_accepts_key_first(self):
        app = SimpleNamespace(server_port=8123, session_api_key="")
        actions = []
        finished = Event()
        commands = iter(("K", "o", "O", ""))

        def read_command(prompt):
            actions.append("prompt")
            return next(commands)

        def set_key(instance):
            self.assertIs(instance, app)
            actions.append("key")

        def open_page(url):
            self.assertEqual(url, "http://127.0.0.1:8123/")
            actions.append("open")
            return True

        with patch("builtins.input", side_effect=read_command), patch.object(server, "configure_session_key", side_effect=set_key), \
                patch.object(server.webbrowser, "open", side_effect=open_page):
            server.read_launcher_commands(app, finished)
        self.assertEqual(actions, ["prompt", "key", "prompt", "open", "prompt", "open", "prompt"])
        self.assertTrue(finished.is_set())

    def test_enter_stops_launcher_without_opening_browser(self):
        with patch("builtins.input", return_value=""), patch.object(server.webbrowser, "open") as open_page:
            finished = Event()
            server.read_launcher_commands(SimpleNamespace(server_port=8123), finished)
        self.assertTrue(finished.is_set())
        open_page.assert_not_called()


class IdentificationTests(unittest.TestCase):
    def setUp(self):
        # Even on a developer's configured machine, never issue a paid request.
        contexts = ExitStack()
        self.addCleanup(contexts.close)
        contexts.enter_context(patch.dict(os.environ, {"OPENAI_API_KEY": ""}))
        contexts.enter_context(patch.object(server.Handler, "log_message"))
        self.provider = contexts.enter_context(patch.object(server, "urlopen"))
        self.app = SimpleNamespace(server_port=8000)
        self.local = Mock(spec=["is_available", "identify"])
        self.local.is_available.return_value = False
        contexts.enter_context(patch.object(server, "local_recognizer", self.local))

    def request(self, method, path, body=None, content_type="application/json"):
        payload = (body or "").encode()
        headers = (f"{method} {path} HTTP/1.0\r\n"
                   "Host: 127.0.0.1:8000\r\n"
                   f"Content-Type: {content_type}\r\n"
                   f"Content-Length: {len(payload)}\r\n\r\n")
        exchange = MemorySocket(headers.encode("ascii") + payload)
        server.Handler(exchange, ("127.0.0.1", 0), self.app)
        with http.client.HTTPResponse(MemorySocket(exchange.outgoing)) as response:
            response.begin()
            self.assertEqual(response.getheader("Content-Type").split(";")[0], "application/json")
            return response.status, json.loads(response.read())

    def identify(self, payload):
        return self.request("POST", "/api/identify", json.dumps(payload))

    def set_provider_response(self, result):
        response = {
            "status": "completed",
            "output": [{
                "type": "message",
                "content": [{"type": "output_text", "text": json.dumps(result)}],
            }],
        }
        self.provider.return_value = io.BytesIO(json.dumps(response).encode())

    def test_status_reflects_whether_vision_is_configured(self):
        self.assertEqual(self.request("GET", "/api/status")[1], {"liveEnabled": False})
        self.local.is_available.return_value = True
        self.assertEqual(self.request("GET", "/api/status")[1], {"liveEnabled": False})
        self.local.is_available.assert_not_called()
        with patch.dict(os.environ, {"OPENAI_API_KEY": "test-only"}):
            self.assertEqual(self.request("GET", "/api/status")[1]["liveEnabled"], True)
        self.provider.assert_not_called()

    def test_live_price_check_uses_reviewed_text_and_returns_delivered_usd(self):
        sold_on = (date.today() - timedelta(days=7)).isoformat()
        url = "https://swappa.com/listing/view/LAAB12345"
        sale = {
            "url": url, "title": "Example X200 wireless headphones", "soldOn": sold_on,
            "currency": "USD", "usSale": True, "matchesItemConditionPackage": True,
            "matchEvidence": "X200 in good condition with the case", "salePrice": 120, "shipping": 5.25,
            "saleEvidence": "$120 SOLD", "dateEvidence": "Date Closed: " + sold_on,
            "shippingEvidence": "$5.25 shipping",
        }
        data = {"status": "completed", "output": [
            {"type": "web_search_call", "status": "completed", "action": {
                "type": "search", "sources": [{"type": "url", "url": url}]}},
            {"type": "message", "content": [
                {"type": "output_text", "text": json.dumps({"comparables": [sale], "estimateUsd": 125})}]},
        ]}
        self.provider.return_value = io.BytesIO(json.dumps(data).encode())
        self.app.session_api_key = "test-only"
        item = {"model": "X200", "condition": "good", "included": "case", "notes": "Light wear on pads"}
        status, result = self.request("POST", "/api/price-check", json.dumps({"item": item}))
        self.assertEqual(status, 200)
        self.assertEqual(result, {"estimateUsd": 125, "comparables": [{"url": url, "title": sale["title"],
                         "price": 125.25, "source": "Swappa", "soldOn": sold_on}]})
        outgoing = self.provider.call_args.args[0]
        self.assertEqual(outgoing.full_url, "https://api.openai.com/v1/responses")
        payload = json.loads(outgoing.data)
        self.assertEqual(json.loads(payload["input"])["notes"], item["notes"])
        self.assertIn("web_search_call.action.sources", payload["include"])
        self.assertEqual(payload["tools"][0]["type"], "web_search")
        self.assertFalse(payload["store"])
        self.provider.assert_called_once()

    def test_search_recovers_an_independent_estimate_on_same_model(self):
        item = {"category": "Electronics", "visibleDetails": "The back label reads Xbox Series S."}
        def completed(value):
            return {"status": "completed", "output": [{"type": "message", "content": [
                {"type": "output_text", "text": json.dumps(value)}]}]}
        unsupported = {"error": {"param": "tools[0].type", "message": "This model does not support web_search."}}
        self.app.session_api_key = "test-only"
        for first in (
            completed({"comparables": [], "estimateUsd": None}), {"status": "incomplete"}, {},
            {"status": "failed", **unsupported},
            HTTPError("https://example.invalid", 400, "Bad Request", {}, io.BytesIO(json.dumps(unsupported).encode())),
            URLError(TimeoutError("search timed out")),
        ):
            with self.subTest(first=str(first)[:50]), patch.dict(os.environ, {"OPENAI_PRICE_MODEL": ""}):
                self.provider.reset_mock()
                self.provider.side_effect = [
                    first if isinstance(first, URLError) else io.BytesIO(json.dumps(first).encode()),
                    io.BytesIO(json.dumps(completed({"estimateUsd": 152})).encode()),
                ]
                status, result = self.request("POST", "/api/price-check", json.dumps({"item": item}))
                self.assertEqual((status, result), (200, {"estimateUsd": 152, "comparables": []}))
                research, estimate = [json.loads(call.args[0].data) for call in self.provider.call_args_list]
                self.assertTrue(research["tools"])
                self.assertNotIn("tools", estimate)
                for outgoing in (research, estimate):
                    self.assertEqual(outgoing["model"], "gpt-6.2-astra")
                    self.assertEqual(outgoing["reasoning"], {"effort": "medium"})
                    self.assertEqual(json.loads(outgoing["input"])["visibleDetails"], item["visibleDetails"])

    def test_terminal_upstream_errors_do_not_make_a_second_paid_request(self):
        self.app.session_api_key = "test-only"
        refusal = {"status": "completed", "output": [{"type": "message", "content": [{"type": "refusal"}]}]}
        for first in [io.BytesIO(json.dumps(refusal).encode()), io.BytesIO(b'{"status":"failed"}'),
                      io.BytesIO(b'{"status":"incomplete","incomplete_details":{"reason":"content_filter"}}'),
                      *(HTTPError("https://example.invalid", code, "error", {}, io.BytesIO(b'{}'))
                        for code in (400, 401, 403, 404, 429)), URLError("offline")]:
            with self.subTest(first=str(first)[:50]):
                self.provider.reset_mock()
                self.provider.side_effect = [first]
                status, _ = self.request("POST", "/api/price-check", json.dumps({"item": {"category": "Coffee mug"}}))
                self.assertEqual(status, 502)
                self.provider.assert_called_once()

    def test_missing_estimate_preserves_valid_sales_on_secondary_failure(self):
        item = {"category": "Headphones", "model": "X200"}
        for amounts, calls in [([115], 2), ([20, 120, 800], 2), ([95, 100, 108], 1)]:
            rows = [{"price": amount} for amount in amounts]
            with self.subTest(amounts=amounts), patch.object(server.prices, "extract_sales", return_value={
                "comparables": rows, "estimateUsd": None
            }), patch.object(server, "call_openai", side_effect=[{}, server.ApiError(502, "Unavailable")]) as call:
                self.assertEqual(server.check_price({"item": item}, "test-only"), {"comparables": rows, "estimateUsd": None})
                self.assertEqual(call.call_count, calls)

    def test_one_dollar_estimate_is_double_checked_unless_a_sale_supports_it(self):
        item = {"category": "Field recorder"}
        for sales, independent, expected, calls in [
            ([], 105, 105, 2), ([], 1, 1, 2), ([1.10], 105, 1, 1), ([90, 100, 110], 105, 105, 2),
        ]:
            rows = [{"price": amount} for amount in sales]
            with self.subTest(sales=sales, independent=independent), patch.object(server.prices, "extract_sales", return_value={
                "comparables": rows, "estimateUsd": 1
            }), patch.object(server.prices, "extract_estimate", return_value={"estimateUsd": independent}), \
                    patch.object(server, "call_openai", return_value={}) as call:
                self.assertEqual(server.check_price({"item": item}, "test-only")["estimateUsd"], expected)
                self.assertEqual(call.call_count, calls)

    def test_price_check_handles_incomplete_details_absent_key_and_provider_failure(self):
        item = {"model": "X200", "condition": "good", "included": "case"}
        for invalid in [{"model": []}, {"notes": "n" * 1001}, {"photo": "abc"}]:
            with self.subTest(invalid=list(invalid)):
                status, _ = self.request("POST", "/api/price-check", json.dumps({"item": {**item, **invalid}}))
                self.assertEqual(status, 400)
        status, _ = self.request("POST", "/api/price-check", json.dumps({"item": item}))
        self.assertEqual(status, 503)
        self.provider.assert_not_called()
        self.app.session_api_key = "test-only"
        self.provider.side_effect = URLError("unavailable")
        status, result = self.request("POST", "/api/price-check", json.dumps({"item": item}))
        self.assertEqual(status, 502)
        self.assertNotIn("test-only", json.dumps(result))

    def test_price_check_skips_unidentified_items_without_a_provider_call(self):
        for item in [{}, {"category": "Unknown item", "model": "unknown"}, {"category": "Electronics"}]:
            with self.subTest(item=item):
                status, result = self.request("POST", "/api/price-check", json.dumps({"item": item}))
                self.assertEqual((status, result), (200, {"comparables": [], "estimateUsd": None}))
        self.provider.assert_not_called()

    def test_price_check_returns_separate_rough_estimate_in_one_call_with_blank_fields(self):
        response = {"status": "completed", "output": [
            {"type": "web_search_call", "status": "completed", "action": {"type": "search", "sources": []}},
            {"type": "message", "content": [{"type": "output_text", "text": '{"comparables":[],"estimateUsd":12}'}]}]}
        self.provider.return_value = io.BytesIO(json.dumps(response).encode())
        self.app.session_api_key = "test-only"
        item = {"category": "Ceramic coffee mug", "condition": "", "included": ""}
        status, result = self.request("POST", "/api/price-check", json.dumps({"item": item}))
        self.assertEqual((status, result), (200, {"comparables": [], "estimateUsd": 12}))
        outgoing = json.loads(self.provider.call_args.args[0].data)
        self.assertIn("Missing condition", outgoing["instructions"])
        self.assertIn("base item", outgoing["instructions"])
        self.assertEqual(json.loads(outgoing["input"])["condition"], "")
        self.provider.assert_called_once()

    def test_session_key_is_private_and_overrides_environment_only_for_this_server(self):
        key = "session-test-value"
        self.set_provider_response({"item": {field: "" for field in server.FIELDS}, "reviewFlags": []})
        with patch.dict(os.environ, {"OPENAI_API_KEY": "environment-test"}), \
             patch.object(server.sys, "stdin") as terminal, \
             patch.object(server.getpass, "getpass", return_value=key), \
             patch("sys.stdout", new_callable=io.StringIO) as output:
            terminal.isatty.return_value = True
            server.configure_session_key(self.app)
            self.assertNotIn(key, output.getvalue())
            self.assertIn("charges", output.getvalue())
            self.assertEqual(os.environ["OPENAI_API_KEY"], "environment-test")
            self.assertEqual(server.api_key_for(SimpleNamespace()), "environment-test")
            self.assertEqual(self.request("GET", "/api/status")[1], {"liveEnabled": True})
            self.provider.assert_not_called()
            status, result = self.identify({"image": PNG_DATA})
        self.assertEqual(status, 200)
        self.assertNotIn(key, json.dumps(result))
        self.assertEqual(self.provider.call_args.args[0].get_header("Authorization"), "Bearer " + key)

    def test_key_prompt_preserves_previous_key_on_cancel_or_unsafe_input(self):
        self.app.session_api_key = "previous-test-value"
        with patch.object(server.sys, "stdin") as terminal, \
             patch.object(server.getpass, "getpass") as prompt, \
             patch("sys.stdout", new_callable=io.StringIO):
            terminal.isatty.return_value = False
            server.configure_session_key(self.app)
            prompt.assert_not_called()
            terminal.isatty.return_value = True
            prompt.return_value = ""
            server.configure_session_key(self.app)
            # An unsuitable TTY can still trigger the stdlib's unmasked fallback.
            def warn_before_fallback(*args):
                warnings.warn("echo fallback", server.getpass.GetPassWarning)
                self.fail("getpass continued to echoed input")
            prompt.side_effect = warn_before_fallback
            server.configure_session_key(self.app)
        self.assertEqual(self.app.session_api_key, "previous-test-value")
        self.provider.assert_not_called()

    def test_local_mode_only_submits_decoded_bytes_to_local_recognizer(self):
        self.local.is_available.return_value = True
        # A valid result can leave every field empty when identification is uncertain.
        self.local.identify.return_value = {
            "source": "local",
            "item": {field: "" for field in server.FIELDS},
            "reviewFlags": ["Photograph one item against a plain background."],
        }
        with patch.dict(os.environ, {"OPENAI_API_KEY": "test-only"}):
            status, result = self.identify({"mode": "local", "image": PNG_DATA})
        self.assertEqual(status, 200)
        self.assertEqual(result, self.local.identify.return_value)
        self.local.identify.assert_called_once_with(base64.b64decode(PNG_DATA.split(",")[1]))
        self.provider.assert_not_called()

    def test_local_errors_have_no_cloud_fallback(self):
        payload = {"mode": "local", "image": PNG_DATA}
        with patch.dict(os.environ, {"OPENAI_API_KEY": "test-only"}):
            self.assertEqual(self.identify(payload)[0], 503)
            self.local.identify.assert_not_called()
            self.local.is_available.return_value = True
            for failure, expected in [(ValueError(), 400), (RuntimeError(), 503)]:
                with self.subTest(failure=type(failure).__name__):
                    self.local.identify.side_effect = failure
                    status, result = self.identify(payload)
                    self.assertEqual(status, expected)
                    self.assertTrue(result["error"])
        self.provider.assert_not_called()

    def test_sample_has_editable_fields_and_works_without_a_key(self):
        status, result = self.identify({"demo": True})
        self.assertEqual(status, 200)
        self.assertEqual(result["source"], "sample")
        self.assertEqual(result["item"]["category"], "Over-ear headphones")
        self.assertEqual(result["item"]["brand"], "")
        self.assertEqual(result["item"]["model"], "")
        self.assertIsInstance(result["reviewFlags"], list)
        self.provider.assert_not_called()

    def test_uploaded_photo_without_configuration(self):
        status, result = self.identify({"image": PNG_DATA})
        self.assertEqual(status, 503)
        self.assertTrue(result["error"])
        self.provider.assert_not_called()

    def test_rejects_invalid_json_and_unsupported_content_type(self):
        for body, mime_type, expected in [
            ("{", "application/json", 400),
            ("hello", "text/plain", 415),
        ]:
            with self.subTest(mime_type=mime_type):
                status, result = self.request("POST", "/api/identify", body, mime_type)
                self.assertEqual(status, expected)
                self.assertTrue(result["error"])
        self.provider.assert_not_called()

    def test_rejects_invalid_or_missing_image_before_provider_call(self):
        with patch.dict(os.environ, {"OPENAI_API_KEY": "test-only"}):
            for payload in [
                {},
                {"image": "invalid"},
                {"image": "data:image/png;base64,ew=="},
                {"demo": True, "image": PNG_DATA},
                {"mode": "local", "image": "invalid"},
                {"mode": "unknown", "image": PNG_DATA},
            ]:
                with self.subTest(payload=payload):
                    status, result = self.identify(payload)
                    self.assertEqual(status, 400)
                    self.assertTrue(result["error"])
        self.provider.assert_not_called()
        self.local.identify.assert_not_called()

    def test_all_gallery_views_reach_one_identification_request_in_order(self):
        webp = "data:image/webp;base64," + base64.b64encode((server.WEB_ROOT / "assets" / "headphones.webp").read_bytes()).decode()
        photos = [webp, PNG_DATA]
        self.set_provider_response({"item": dict.fromkeys(server.FIELDS, ""), "reviewFlags": []})
        self.app.session_api_key = "test-only"
        status, result = self.identify({"images": photos, "modelSelection": "gpt-6.2-sol"})
        self.assertEqual((status, result["source"]), (200, "live"))
        self.provider.assert_called_once()
        sent = json.loads(self.provider.call_args.args[0].data)
        self.assertEqual(sent["model"], "gpt-6.2-sol")
        self.assertEqual(len(sent["input"]), 1)
        content = sent["input"][0]["content"]
        self.assertEqual([part["image_url"] for part in content if part["type"] == "input_image"], photos)
        self.assertIn("first image is the cover", content[0]["text"].lower())
        self.local.identify.assert_not_called()

    def test_malformed_oversized_or_unsupported_galleries_make_no_provider_call(self):
        self.app.session_api_key = "test-only"
        for body in [{"images": []}, {"images": None}, {"images": PNG_DATA}, {"images": [PNG_DATA] * 6},
                     {"images": [PNG_DATA, "invalid"]}, {"images": [PNG_DATA], "image": PNG_DATA},
                     {"images": [PNG_DATA], "mode": "local"}, {"image": [PNG_DATA]}, {"images": [PNG_DATA], "demo": True}]:
            self.assertEqual(self.identify(body)[0], 400)
        size = len(base64.b64decode(PNG_DATA.partition(",")[2]))
        with patch.object(server, "MAX_GALLERY_BYTES", 2 * size):
            self.assertEqual(server.check_upload_photos([PNG_DATA, PNG_DATA]), [PNG_DATA, PNG_DATA])
            self.assertEqual(self.identify({"images": [PNG_DATA] * 3})[0], 413)
        with patch.object(server, "MAX_IMAGE_BYTES", size - 1):
            self.assertEqual(self.identify({"images": [PNG_DATA]})[0], 413)
        self.provider.assert_not_called()
        self.local.identify.assert_not_called()

    def test_provider_result_becomes_editable_live_identification(self):
        self.set_provider_response({
            "item": {
                "category": "Cordless drill", "brand": "Ryobi", "model": "",
                "color": "Green", "condition": "",
            },
            "reviewFlags": ["Confirm the model from the label."],
        })
        with patch.dict(os.environ, {"OPENAI_API_KEY": "test-only", "OPENAI_MODEL": ""}):
            status, result = self.identify({"image": PNG_DATA})
        self.assertEqual(status, 200)
        self.assertEqual(result["source"], "live")
        self.assertEqual(result["item"]["brand"], "Ryobi")
        self.assertEqual(result["item"]["model"], "")
        self.assertIn("Confirm the model from the label.", result["reviewFlags"])
        self.assertNotIn("listingHints", result)  # The legacy result remains usable.
        self.provider.assert_called_once()
        self.local.identify.assert_not_called()
        request = self.provider.call_args.args[0]
        sent = json.loads(request.data)
        self.assertEqual(sent["model"], "gpt-6.2-astra")
        self.assertEqual(sent["reasoning"]["effort"], "medium")
        self.assertGreater(sent["max_output_tokens"], 900)
        self.assertEqual(sent["instructions"], (server.WEB_ROOT / "assets" / "recognition-prompt.txt").read_text(encoding="utf-8").strip())
        images = [part["image_url"] for part in sent["input"][0]["content"]
                  if part["type"] == "input_image"]
        self.assertEqual(images, [PNG_DATA])
        self.assertTrue(sent["text"]["format"]["strict"])
        schema = sent["text"]["format"]["schema"]
        self.assertIn("listingHints", schema["required"])
        self.assertEqual(set(schema["properties"]["listingHints"]["required"]),
                         {"visibleDetails", "productSummary", "estimatedPriceUsd"})

    def test_explicit_identification_model_takes_precedence_over_environment(self):
        with patch.dict(os.environ, {"OPENAI_API_KEY": "test-only", "OPENAI_MODEL": "environment-only"}):
            for model in ("gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra"):
                with self.subTest(model=model):
                    self.set_provider_response({"item": dict.fromkeys(server.FIELDS, ""), "reviewFlags": []})
                    status, _ = self.identify({"image": PNG_DATA, "modelSelection": model})
                    self.assertEqual(status, 200)
                    sent = json.loads(self.provider.call_args.args[0].data)
                    self.assertEqual(sent["model"], model)
                    self.assertEqual(sent["reasoning"], {"effort": "medium"})

    def test_price_research_and_independent_estimate_use_separate_selected_models(self):
        request = {"item": {"category": "Coffee mug"},
                   "models": {"research": "gpt-6.1-terra", "estimate": "gpt-6.2-sol"}}
        self.app.session_api_key = "test-only"
        with patch.dict(os.environ, {"OPENAI_PRICE_MODEL": "environment-only"}), \
             patch.object(server, "call_openai", return_value={}) as provider, \
             patch.object(server.prices, "extract_sales", return_value={"comparables": [], "estimateUsd": None}), \
             patch.object(server.prices, "extract_estimate", return_value={"estimateUsd": 8}):
            status, result = self.request("POST", "/api/price-check", json.dumps(request))
        self.assertEqual((status, result["estimateUsd"]), (200, 8))
        research, estimate = [call.args[0] for call in provider.call_args_list]
        self.assertEqual(research["model"], "gpt-6.1-terra")
        self.assertEqual(estimate["model"], "gpt-6.2-sol")
        self.assertIn("tools", research)
        self.assertNotIn("tools", estimate)

    def test_invalid_explicit_model_selections_never_contact_provider(self):
        for invalid in ("", "not-allowed", None, [], {"model": "gpt-6.2-sol"}):
            with self.subTest(invalid=invalid):
                self.assertEqual(self.identify({"image": PNG_DATA, "modelSelection": invalid})[0], 400)
                for stage in ("research", "estimate"):
                    models = {"research": "gpt-6.2-astra", "estimate": "gpt-6.2-sol", stage: invalid}
                    status, _ = self.request("POST", "/api/price-check", json.dumps({"item": {}, "models": models}))
                    self.assertEqual(status, 400)
        for invalid in (None, {}, [], {"research": "gpt-6.2-sol"}):
            status, _ = self.request("POST", "/api/price-check", json.dumps({"item": {}, "models": invalid}))
            self.assertEqual(status, 400)
        self.provider.assert_not_called()

    def test_image_model_override_supports_sol_and_the_previous_mini(self):
        for model in ("gpt-6.2-sol", "gpt-4.1-mini"):
            with self.subTest(model=model), patch.dict(os.environ, {"OPENAI_API_KEY": "test-only", "OPENAI_MODEL": model}):
                self.set_provider_response({"item": dict.fromkeys(server.FIELDS, ""), "reviewFlags": []})
                status, _ = self.identify({"image": PNG_DATA})
                self.assertEqual(status, 200)
                sent = json.loads(self.provider.call_args.args[0].data)
                self.assertEqual(sent["model"], model)
                self.assertEqual("reasoning" in sent, model == "gpt-6.2-sol")

    def test_price_check_requests_an_as_is_estimate_for_identified_damaged_items(self):
        item = {"category": "Wireless headphones", "model": "X200", "condition": "Does not work"}
        self.app.session_api_key = "test-only"
        self.provider.return_value = io.BytesIO(json.dumps({"status": "completed", "output": [
            {"type": "web_search_call", "status": "completed", "action": {"type": "search", "sources": []}},
            {"type": "message", "content": [{"type": "output_text", "text": '{"comparables":[],"estimateUsd":8}'}]}
        ]}).encode())
        status, result = self.request("POST", "/api/price-check", json.dumps({"item": item}))
        self.assertEqual((status, result), (200, {"comparables": [], "estimateUsd": 8}))
        actual = json.loads(self.provider.call_args.args[0].data)
        self.assertEqual(json.loads(actual["input"])["condition"], "Does not work")

    def test_photo_details_and_optional_price_reach_the_browser(self):
        item = dict.fromkeys(server.FIELDS, "")
        with patch.dict(os.environ, {"OPENAI_API_KEY": "test-only"}):
            for category, price, expected in [
                ("Coffee mug", 12.50, 12.50), ("Coffee mug", None, None), ("", 12.50, None),
            ]:
                with self.subTest(category=category, price=price):
                    item["category"] = category
                    self.set_provider_response({
                        "item": item,
                        "reviewFlags": [],
                        "listingHints": {"visibleDetails": "  A chip is visible on the rim.  ",
                                         "estimatedPriceUsd": price},
                    })
                    status, result = self.identify({"image": PNG_DATA})
                    self.assertEqual(status, 200)
                    self.assertEqual(result["listingHints"],
                                     {"visibleDetails": "A chip is visible on the rim.", "estimatedPriceUsd": expected})

    def test_malformed_photo_details_or_price_are_rejected(self):
        item = dict.fromkeys(server.FIELDS, "")
        def hints(details="", price=None):
            return {"visibleDetails": details, "estimatedPriceUsd": price}

        with patch.dict(os.environ, {"OPENAI_API_KEY": "test-only"}):
            for invalid in [
                None, {}, {"visibleDetails": ""}, {**hints(), "extra": 3}, hints(details=42),
                {**hints(), "productSummary": None}, {**hints(), "productSummary": "x" * 351},
                hints(details="x" * 601), hints(price=True), hints(price="12"), hints(price=-1),
                hints(price=0), hints(price=0.001), hints(price=1_000_001),
                hints(price=float("nan")), hints(price=float("inf")),
            ]:
                with self.subTest(invalid=invalid):
                    self.set_provider_response({"item": item, "reviewFlags": [], "listingHints": invalid})
                    self.assertEqual(self.identify({"image": PNG_DATA})[0], 502)

    def test_buyer_summary_and_original_observations_reach_the_draft_separately(self):
        hints = {"visibleDetails": "LCD beneath the sensor.", "estimatedPriceUsd": 42,
                 "productSummary": "  Measures the speed of rotating equipment without contact.  "}
        self.set_provider_response({"item": {**dict.fromkeys(server.FIELDS, ""), "category": "Optical tachometer"},
                                    "reviewFlags": [], "listingHints": hints})
        self.app.session_api_key = "test-only"
        status, result = self.identify({"image": PNG_DATA})
        self.assertEqual(status, 200)
        self.assertEqual(result["listingHints"], {**hints, "productSummary": hints["productSummary"].strip()})

    def test_provider_unavailable_or_invalid_output_has_recoverable_error(self):
        with patch.dict(os.environ, {"OPENAI_API_KEY": "test-only"}):
            self.provider.side_effect = URLError("unavailable")
            status, result = self.identify({"image": PNG_DATA})
            self.assertEqual(status, 502)
            self.assertTrue(result["error"])

            self.provider.side_effect = None
            self.set_provider_response({"unexpected": "format"})
            status, result = self.identify({"image": PNG_DATA})
            self.assertEqual(status, 502)
            self.assertTrue(result["error"])


if __name__ == "__main__":
    unittest.main()
