"""Exercise the Resellio HTTP API with local fixtures and a simulated vision provider."""

import http.client
import io
import json
import os
import sys
import unittest
from contextlib import ExitStack
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from urllib.error import URLError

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


class IdentificationTests(unittest.TestCase):
    def setUp(self):
        # Even on a developer's configured machine, never issue a paid request.
        contexts = ExitStack()
        self.addCleanup(contexts.close)
        contexts.enter_context(patch.dict(os.environ, {"OPENAI_API_KEY": ""}))
        contexts.enter_context(patch.object(server.Handler, "log_message"))
        self.provider = contexts.enter_context(patch.object(server, "urlopen"))

    def request(self, method, path, body=None, content_type="application/json"):
        payload = (body or "").encode()
        headers = (f"{method} {path} HTTP/1.0\r\n"
                   "Host: 127.0.0.1:8000\r\n"
                   f"Content-Type: {content_type}\r\n"
                   f"Content-Length: {len(payload)}\r\n\r\n")
        exchange = MemorySocket(headers.encode("ascii") + payload)
        server.Handler(exchange, ("127.0.0.1", 0), SimpleNamespace(server_port=8000))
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
        self.assertEqual(self.request("GET", "/api/status")[1]["liveEnabled"], False)
        with patch.dict(os.environ, {"OPENAI_API_KEY": "test-only"}):
            self.assertEqual(self.request("GET", "/api/status")[1]["liveEnabled"], True)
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
            ]:
                with self.subTest(payload=payload):
                    status, result = self.identify(payload)
                    self.assertEqual(status, 400)
                    self.assertTrue(result["error"])
        self.provider.assert_not_called()

    def test_provider_result_becomes_editable_live_identification(self):
        self.set_provider_response({
            "item": {
                "category": "Cordless drill", "brand": "Ryobi", "model": "",
                "color": "Green", "condition": "",
            },
            "reviewFlags": ["Confirm the model from the label."],
        })
        with patch.dict(os.environ, {"OPENAI_API_KEY": "test-only"}):
            status, result = self.identify({"image": PNG_DATA})
        self.assertEqual(status, 200)
        self.assertEqual(result["source"], "live")
        self.assertEqual(result["item"]["brand"], "Ryobi")
        self.assertEqual(result["item"]["model"], "")
        self.assertIn("Confirm the model from the label.", result["reviewFlags"])
        self.provider.assert_called_once()
        request = self.provider.call_args.args[0]
        sent = json.loads(request.data)
        images = [part["image_url"] for part in sent["input"][0]["content"]
                  if part["type"] == "input_image"]
        self.assertEqual(images, [PNG_DATA])
        self.assertTrue(sent["text"]["format"]["strict"])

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
