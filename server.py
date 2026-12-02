"""Local Resellio photo-identification POC. Start with python server.py."""

import argparse
import base64
import binascii
import getpass
import json
import mimetypes
import os
import socket
import sqlite3
import sys
import warnings
import webbrowser
from contextlib import nullcontext
from datetime import date
from http.client import HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Event, Thread
from urllib.error import HTTPError, URLError
from urllib.parse import unquote
from urllib.request import Request, urlopen
import accounts
from recognition import prices

try:
    from recognition import local as local_recognizer
except (ImportError, OSError):
    local_recognizer = None


WEB_ROOT = Path(__file__).resolve().parent / "web"
MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_GALLERY_BYTES = 20 * 1024 * 1024
MAX_PHOTOS = accounts.MAX_PHOTOS
MAX_REQUEST_BYTES = ((MAX_GALLERY_BYTES + 2) // 3) * 4 + 2048
MAX_PROVIDER_BYTES = 256 * 1024
FIELDS = ("category", "brand", "model", "color", "condition")
MAX_VISIBLE_DETAILS = 600
MAX_PRODUCT_SUMMARY = 350
MAX_ESTIMATED_PRICE_USD = 1_000_000
DEFAULT_IMAGE_MODEL = "gpt-6.2-astra"
IDENTIFICATION_ACTION = "Black Box identification"
PRICE_CHECK_ACTION = "Black Box price check"
RESULT_SCHEMA = {
    "type": "object",
    "properties": {
        "item": {
            "type": "object",
            "properties": {field: {"type": "string"} for field in FIELDS},
            "required": list(FIELDS),
            "additionalProperties": False,
        },
        "reviewFlags": {"type": "array", "items": {"type": "string"}},
        "listingHints": {
            "type": "object",
            "properties": {
                "visibleDetails": {"type": "string"},
                "productSummary": {"type": "string"},
                "estimatedPriceUsd": {"type": ["number", "null"]},
            },
            "required": ["visibleDetails", "productSummary", "estimatedPriceUsd"],
            "additionalProperties": False,
        },
    },
    "required": ["item", "reviewFlags", "listingHints"],
    "additionalProperties": False,
}

# The static demo and API share one reviewed fixture for the bundled photograph.
SAMPLE = json.loads((WEB_ROOT / "assets" / "sample.json").read_text(encoding="utf-8"))
RECOGNITION_PROMPT = (WEB_ROOT / "assets" / "recognition-prompt.txt").read_text(encoding="utf-8").strip()


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


class WebSearchUnavailable(ApiError):
    """The selected model can still estimate the price without the web tool."""


class UnreadableResponse(ApiError):
    """OpenAI responded but the response body could not be parsed."""


def unsupported_web_search(error):
    if not isinstance(error, dict):
        return False
    details = " ".join(str(error.get(key, "")) for key in ("param", "code", "message")).lower().replace("_", " ")
    return ("web search" in details or "tools" in details) and any(
        phrase in details for phrase in ("not supported", "does not support", "unsupported", "not available",
                                         "unavailable", "not enabled", "cannot be used", "incompatible")
    )


def decode_image(image):
    if not isinstance(image, str):
        raise ApiError(400, "Choose one JPEG, PNG, or WebP photo.")
    header, comma, encoded = image.partition(",")
    accepted = ("data:image/jpeg;base64", "data:image/png;base64", "data:image/webp;base64")
    if not comma or header not in accepted:
        raise ApiError(400, "Choose one JPEG, PNG, or WebP photo.")
    if len(encoded) > 4 * ((MAX_IMAGE_BYTES + 2) // 3):
        raise ApiError(413, "Each photo must be 8 MiB or smaller.")
    try:
        raw = base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error):
        raise ApiError(400, "The photo could not be read. Choose the file again.") from None
    if len(raw) > MAX_IMAGE_BYTES:
        raise ApiError(413, "Choose a photo smaller than or equal to 8 MiB.")

    # Check the file container as well as the browser's MIME declaration.
    if header == accepted[0]:
        valid = raw.startswith(b"\xff\xd8\xff") and raw.rstrip(b"\0\r\n ").endswith(b"\xff\xd9")
    elif header == accepted[1]:
        valid = raw.startswith(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR") and b"IEND" in raw[-12:]
    else:
        valid = raw[:4] == b"RIFF" and raw[8:16] in (b"WEBPVP8 ", b"WEBPVP8L", b"WEBPVP8X")
    if not valid:
        raise ApiError(400, "The file does not match its image format. Choose another photo.")
    return raw


def check_upload_photos(images):
    if not isinstance(images, list) or not 1 <= len(images) <= MAX_PHOTOS:
        raise ApiError(400, f"Choose between one and {MAX_PHOTOS} photos of the same item.")
    total = 0
    for image in images:
        total += len(decode_image(image))
        if total > MAX_GALLERY_BYTES:
            raise ApiError(413, "The selected photos must total 20 MiB or less.")
    return images


def local_available():
    try:
        return local_recognizer is not None and local_recognizer.is_available()
    except (ImportError, OSError, RuntimeError):
        return False


def identify_locally(image_bytes):
    if not local_available():
        raise ApiError(503, "The local recognition model is unavailable. Check the local setup or enter details manually.")
    try:
        return local_recognizer.identify(image_bytes)
    except ValueError:
        raise ApiError(400, "The local model could not read this photo. Try a different image.") from None
    except (ImportError, OSError, RuntimeError):
        raise ApiError(503, "Local identification could not finish. Retry or enter details manually.") from None


def parse_provider_response(response):
    """Validate both the Responses API envelope and the item schema before returning."""
    invalid = ApiError(502, "Black Box identification was incomplete. Submit another photo or enter the item details.")
    if (isinstance(response, dict) and response.get("status") == "incomplete"
            and response.get("incomplete_details") == {"reason": "max_output_tokens"}):
        raise ApiError(502, "Black Box identification reached its response limit. Submit a closer photo of the item or its label.")
    if not isinstance(response, dict) or response.get("status") != "completed":
        raise invalid
    output = response.get("output")
    if not isinstance(output, list):
        raise invalid
    for message in output:
        if not isinstance(message, dict) or message.get("type") != "message":
            continue
        content = message.get("content")
        if not isinstance(content, list):
            raise invalid
        for part in content:
            if not isinstance(part, dict) or part.get("type") != "output_text":
                continue
            try:
                result = json.loads(part["text"])
            except (KeyError, TypeError, ValueError, RecursionError):
                raise invalid from None
            if not isinstance(result, dict) or set(result) not in (
                {"item", "reviewFlags"}, {"item", "reviewFlags", "listingHints"},
            ):
                raise invalid
            item, flags = result["item"], result["reviewFlags"]
            if not isinstance(item, dict) or set(item) != set(FIELDS):
                raise invalid
            if any(not isinstance(value, str) or len(value) > 240 for value in item.values()):
                raise invalid
            if not isinstance(flags, list) or len(flags) > 10:
                raise invalid
            if any(not isinstance(flag, str) or not flag.strip() or len(flag) > 400 for flag in flags):
                raise invalid
            reviewed = {
                "source": "live",
                "item": {field: item[field].strip() for field in FIELDS},
                "reviewFlags": [flag.strip() for flag in flags],
            }
            if "listingHints" in result:
                hints = result["listingHints"]
                if not isinstance(hints, dict) or set(hints) not in (
                    {"visibleDetails", "estimatedPriceUsd"}, {"visibleDetails", "estimatedPriceUsd", "productSummary"},
                ):
                    raise invalid
                details, price = hints["visibleDetails"], hints["estimatedPriceUsd"]
                if not isinstance(details, str) or len(details) > MAX_VISIBLE_DETAILS:
                    raise invalid
                if price is not None and (
                    type(price) not in (int, float) or not 0 < price <= MAX_ESTIMATED_PRICE_USD
                    or price != round(price, 2)
                ):
                    raise invalid
                reviewed["listingHints"] = {
                    "visibleDetails": details.strip(),
                    "estimatedPriceUsd": price if reviewed["item"]["category"] else None,
                }
                if "productSummary" in hints:
                    summary = hints["productSummary"]
                    if not isinstance(summary, str) or len(summary) > MAX_PRODUCT_SUMMARY:
                        raise invalid
                    reviewed["listingHints"]["productSummary"] = summary.strip()
            return reviewed
    raise invalid


def api_key_for(app):
    return getattr(app, "session_api_key", "") or os.getenv("OPENAI_API_KEY", "").strip()


def selected_model(value):
    if not isinstance(value, str) or value not in prices.SELECTABLE_MODELS:
        raise ApiError(400, "Choose a supported OpenAI model in Advanced.")
    return value


def identify_upload(image, api_key, model=None):
    images = [image] if isinstance(image, str) else image
    model = model or (os.getenv("OPENAI_MODEL") or "").strip() or DEFAULT_IMAGE_MODEL
    uses_reasoning = prices.supports_medium_reasoning(model)
    payload = {
        "model": model,
        "store": False,
        # Responses counts reasoning tokens and the final JSON against the same limit.
        "max_output_tokens": 8192 if uses_reasoning else 900,
        "instructions": RECOGNITION_PROMPT,
        "input": [{
            "role": "user",
            "content": [
                {"type": "input_text", "text": "Identify one resale item using all attached views. The first image is the cover."},
                *[{"type": "input_image", "image_url": photo, "detail": "auto"} for photo in images],
            ],
        }],
        "text": {"format": {
            "type": "json_schema", "name": "item_review", "strict": True, "schema": RESULT_SCHEMA,
        }},
    }
    if uses_reasoning:
        payload["reasoning"] = {"effort": "medium"}
    return parse_provider_response(call_openai(payload, api_key, IDENTIFICATION_ACTION, timeout=90 if uses_reasoning else 40))


def call_openai(payload, api_key, action, timeout):
    if not api_key:
        raise ApiError(503, f"{action} needs an OpenAI API key. In the launcher, choose Enter API Key, then Save key.")
    if not api_key.isascii() or not api_key.isprintable() or " " in api_key:
        raise ApiError(503, "The configured API key contains unsupported characters. Re-enter it in the launcher.")
    request = Request(
        "https://api.openai.com/v1/responses",
        data=json.dumps(payload).encode(),
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urlopen(request, timeout=timeout) as upstream:
            raw = upstream.read(MAX_PROVIDER_BYTES + 1)
    except HTTPError as exc:
        try:
            if payload.get("tools") and exc.code in (408, 504):
                raise WebSearchUnavailable(502, "The web search timed out.") from None
            if payload.get("tools") and exc.code in (400, 422):
                try:
                    details = json.loads(exc.read(8192))
                except (ValueError, RecursionError, OSError, HTTPException):
                    details = None
                if isinstance(details, dict) and unsupported_web_search(details.get("error")):
                    raise WebSearchUnavailable(502, "Web search is unavailable for the configured price model.") from None
        finally:
            exc.close()
        if exc.code == 401:
            raise ApiError(502, f"{action} could not authenticate. Check the server's API key.") from None
        if exc.code in (403, 404):
            raise ApiError(502, f"{action} could not access the selected model. Check the API project's model permissions or choose an available model in Advanced for a new item.") from None
        if exc.code == 429:
            raise ApiError(502, f"{action} reached its provider limit. Try again later or continue manually.") from None
        raise ApiError(502, f"{action} is unavailable for this request or model. Continue manually or try again later.") from None
    except (URLError, OSError, HTTPException) as exc:
        if payload.get("tools") and isinstance(getattr(exc, "reason", exc), TimeoutError):
            raise WebSearchUnavailable(502, "The web search timed out.") from None
        raise ApiError(502, f"{action} could not reach OpenAI. Try again or continue manually.") from None
    if len(raw) > MAX_PROVIDER_BYTES:
        raise UnreadableResponse(502, f"{action} received an unreadable response.")
    try:
        return json.loads(raw)
    except (ValueError, RecursionError):
        raise UnreadableResponse(502, f"{action} received an unreadable response.") from None


def check_price(body, api_key):
    research_model = estimate_model = None
    if "models" in body:
        options = body["models"]
        if not isinstance(options, dict) or set(options) != {"research", "estimate"}:
            raise ApiError(400, "Choose one model each for price research and the fallback estimate.")
        research_model = selected_model(options["research"])
        estimate_model = selected_model(options["estimate"])
        body = {key: value for key, value in body.items() if key != "models"}
    try:
        item = prices.reviewed_item(body)
    except ValueError as exc:
        raise ApiError(400, str(exc)) from None
    if not prices.pricing_identity(item):
        return {"comparables": [], "estimateUsd": None}
    today = date.today()
    result = {"comparables": [], "estimateUsd": None}
    try:
        response = call_openai(prices.search_request(item, today, research_model), api_key, PRICE_CHECK_ACTION, timeout=90)
        if isinstance(response, dict) and response.get("status") == "failed":
            if unsupported_web_search(response.get("error")):
                raise WebSearchUnavailable(502, "The web search could not complete.")
            raise ApiError(502, "The Black Box price check could not complete the search.")
        if isinstance(response, dict) and response.get("incomplete_details") == {"reason": "content_filter"}:
            raise prices.PriceRefusal("The Black Box price check returned no price. Enter an asking price.")
        result = prices.extract_sales(response, today, item)
    except prices.PriceRefusal as exc:
        raise ApiError(502, str(exc)) from None
    except (WebSearchUnavailable, UnreadableResponse, ValueError):
        pass
    # A tight cluster already gives the browser a usable sold-price range. If prices
    # disagree, get an independent estimate in case the browser rejects that range.
    amounts = [sale["price"] for sale in result["comparables"]]
    agreed_sales = len(amounts) >= 3 and max(amounts) <= min(amounts) * 1.35
    estimate = result["estimateUsd"]
    # A dollar can be a real sale price. Double-check an unsupported one-dollar
    # estimate independently, without showing that number to the second request.
    dollar_has_support = any(0.75 <= price <= 1.25 for price in amounts)
    if (estimate is None and agreed_sales) or (estimate is not None and (estimate != 1 or dollar_has_support)):
        return result
    try:
        response = call_openai(prices.estimate_request(item, estimate_model), api_key, PRICE_CHECK_ACTION, timeout=75)
        independent = prices.extract_estimate(response, item)["estimateUsd"]
        if independent is not None:
            result["estimateUsd"] = independent
    except (ApiError, ValueError) as exc:
        if not amounts and estimate is None:
            if isinstance(exc, ApiError):
                raise
            raise ApiError(502, str(exc)) from None
    return result


class Handler(BaseHTTPRequestHandler):
    def send_bytes(self, status, data, media_type, cookie=None):
        self.send_response(status)
        self.send_header("Content-Type", media_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def send_json(self, status, value, cookie=None):
        self.send_bytes(status, json.dumps(value).encode(), "application/json; charset=utf-8", cookie)

    def check_local_origin(self):
        host = self.headers.get("Host", "").lower()
        local_hosts = {f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}"}
        if self.server.server_port == 80:
            local_hosts.update(("127.0.0.1", "localhost"))
        origin = self.headers.get("Origin")
        if host not in local_hosts or (origin is not None and origin.lower() != f"http://{host}"):
            raise ApiError(403, "Open Resellio from its local server to use this feature.")

    def account_request(self, path, summary=False):
        try:
            self.check_local_origin()
            limit = accounts.MAX_LISTING_BYTES if path.startswith("/api/listings") and not path.endswith("/delete") else 4096
            body = self.read_request(limit) if self.command == "POST" else {}
            status, result, cookie = self.server.account_store.handle(self.command, path, body, self.headers.get("Cookie"), summary=summary)
        except accounts.AccountError as exc:
            error = {"error": str(exc)}
            if exc.code:
                error["code"] = exc.code
            self.send_json(exc.status, error)
            return
        except ApiError as exc:
            self.send_json(exc.status, {"error": str(exc)})
            return
        except (OSError, sqlite3.Error):
            self.send_json(503, {"error": "Local account storage is unavailable. Try again."})
            return
        self.send_json(status, result, cookie)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = unquote(self.path.partition("?")[0])
        if accounts.account_route(path):
            self.account_request(path, summary=path == "/api/listings" and "summary=1" in self.path.partition("?")[2].split("&"))
            return
        if path == "/api/status":
            self.send_json(200, {
                "liveEnabled": bool(api_key_for(self.server)),
            })
            return
        try:
            file = (WEB_ROOT / (path.lstrip("/") or "index.html")).resolve()
            if not file.is_relative_to(WEB_ROOT) or not file.is_file():
                raise FileNotFoundError
            content = file.read_bytes()
        except (OSError, ValueError, RuntimeError):
            self.send_json(404, {"error": "File not found."})
            return
        media_type = mimetypes.guess_type(file.name)[0] or "application/octet-stream"
        self.send_bytes(200, content, media_type)

    def read_request(self, max_bytes=MAX_REQUEST_BYTES):
        if self.headers.get_content_type() != "application/json":
            raise ApiError(415, "Send a JSON request.")
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            raise ApiError(400, "The request length is missing or invalid.") from None
        if length <= 0:
            raise ApiError(400, "The request is empty.")
        if length > max_bytes:
            raise ApiError(413, "The request is too large.")
        try:
            body = json.loads(self.rfile.read(length))
        except (ValueError, RecursionError):
            raise ApiError(400, "The request must contain valid JSON.") from None
        if not isinstance(body, dict):
            raise ApiError(400, "The request must contain a JSON object.")
        return body

    def do_POST(self):
        path = self.path.partition("?")[0]
        if accounts.account_route(path):
            self.account_request(path)
            return
        if path not in {"/api/identify", "/api/price-check"}:
            self.send_json(404, {"error": "Endpoint not found."})
            return
        try:
            self.check_local_origin()
            body = self.read_request(20 * 1024 if path == "/api/price-check" else MAX_REQUEST_BYTES)
            if path == "/api/price-check":
                result = check_price(body, api_key_for(self.server))
            elif set(body) == {"demo"} and body["demo"] is True:
                result = SAMPLE
            elif set(body) == {"image", "mode"} and body["mode"] == "local":
                result = identify_locally(decode_image(body["image"]))
            elif body.keys() - {"modelSelection"} in ({"image"}, {"images"}):
                model = selected_model(body["modelSelection"]) if "modelSelection" in body else None
                photos = check_upload_photos(body["images"] if "images" in body else [body["image"]])
                result = identify_upload(photos, api_key_for(self.server), model)
            else:
                raise ApiError(400, "Send photos of one item or select the sample.")
        except ApiError as exc:
            self.send_json(exc.status, {"error": str(exc)})
            return
        self.send_json(200, result)


class LocalServer(ThreadingHTTPServer):
    allow_reuse_address = os.name != "nt"

    def __init__(self, server_address, handler_class, bind_and_activate=True, *, account_db_path=None):
        self.account_store = accounts.Store(account_db_path if account_db_path is not None else accounts.default_db_path())
        super().__init__(server_address, handler_class, bind_and_activate)

    def server_bind(self):
        if os.name == "nt":
            # Keep two Windows launchers from sharing the same listening port.
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def configure_session_key(app):
    if sys.stdin is None or not sys.stdin.isatty():
        print("Open the launcher in an interactive terminal to enter an API key.")
        return
    print("Black Box identification sends the selected photo to OpenAI. The Black Box price check sends item details. API charges may apply.")
    try:
        # Some terminals make getpass fall back to an echoed read. Stop before that read.
        with warnings.catch_warnings():
            warnings.simplefilter("error", getpass.GetPassWarning)
            key = getpass.getpass("OpenAI API key for this session (hidden, Enter to cancel): ").strip()
    except (getpass.GetPassWarning, OSError):
        print("Hidden input is unavailable. Use an interactive terminal.")
        return
    except (EOFError, KeyboardInterrupt):
        print("\nKey setup canceled.")
        return
    if not key:
        return
    if not key.isascii() or not key.isprintable() or " " in key:
        print("Enter a single API key without spaces or control characters.")
        return
    app.session_api_key = key
    print("API key set for this session. OpenAI validates it on the first request.")


def read_launcher_commands(app, finished):
    url = f"http://127.0.0.1:{app.server_port}/"
    try:
        while not finished.is_set():
            command = input("\n[K] Set API key   [O] Open Resellio   [Enter] Stop\n> ").strip().lower()
            if not command:
                break
            if command == "o":
                try:
                    if not webbrowser.open(url):
                        print("Open the address above in your browser.")
                except (OSError, webbrowser.Error):
                    print("Open the address above in your browser.")
            elif command == "k":
                configure_session_key(app)
    except (EOFError, KeyboardInterrupt):
        pass
    finally:
        finished.set()


def run_server(app, launcher, stop_requested):
    finished = Event()
    url = f"http://127.0.0.1:{app.server_port}/"
    if launcher:
        print(f"Resellio is running at {url}", flush=True)
        # The HTTP loop can stop even if the console is waiting for input or a hidden key.
        Thread(target=read_launcher_commands, args=(app, finished), daemon=True).start()
    else:
        print(f"Open {url} for Resellio. Press Ctrl+C to stop.", flush=True)
    try:
        app.timeout = 0.25
        while not finished.is_set() and not stop_requested():
            app.handle_request()
    except KeyboardInterrupt:
        pass
    finally:
        finished.set()
        app.session_api_key = ""


class LauncherHandler(Handler):
    def log_request(self, code="-", size="-"):
        # Keep the stop prompt readable while the browser loads photos and scripts.
        if isinstance(code, int) and code >= 400:
            super().log_request(code, size)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8000, help="Local port (default: 8000)")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--launcher", action="store_true", help="Interactive launcher: K sets the key, O opens the browser, Enter stops the server")
    mode.add_argument("--stop", action="store_true", help="Stop this project's Windows server on the selected port")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535 or (args.stop and args.port == 0):
        parser.exit(1, "Choose a valid TCP port. Stop requires a port from 1 to 65535.\n")
    if os.name == "nt":
        import windows_stop
    if args.stop:
        if os.name != "nt":
            parser.exit(1, "The external stop command is available on Windows. Use Ctrl+C in the server terminal.\n")
        try:
            code = windows_stop.stop_instance(args.port)
        except OSError as exc:
            parser.exit(1, f"Resellio could not check the local stop signal: {exc}\n")
        parser.exit(code)
    try:
        app = LocalServer(("127.0.0.1", args.port), LauncherHandler if args.launcher else Handler)
    except OSError as exc:
        hint = ""
        if os.name == "nt":
            stop_command = f"python server.py --stop --port {args.port}"
            hint = f" To stop this project's existing server, run {stop_command} in this folder."
        parser.exit(1, f"Resellio could not open local port {args.port}.{hint}\n{exc}\n")
    control = windows_stop.stop_signal(app.server_port) if os.name == "nt" else nullcontext(lambda: False)
    try:
        with control as stop_requested:
            # Close the listening socket before acknowledging completion to the Stop launcher.
            with app:
                run_server(app, args.launcher, stop_requested)
    except OSError as exc:
        app.server_close()  # Also covers failure while opening the stop signal.
        parser.exit(1, f"Resellio could not run on local port {app.server_port}: {exc}\n")
    print("Resellio stopped.", flush=True)
