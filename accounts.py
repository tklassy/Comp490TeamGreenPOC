"""Local Resellio accounts, browser sessions and simulated marketplace listings."""

import base64
import binascii
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import sys
import time
from contextlib import closing, contextmanager
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from http.cookies import CookieError, SimpleCookie
from pathlib import Path
from threading import Lock


SESSION_SECONDS = 30 * 86400
COOKIE_NAME = "resellio_session"
MAX_PHOTOS = 5
MAX_PHOTO_BYTES = 900 * 1024
# A current client sends the cover both in its legacy fields and as the first gallery entry.
MAX_LISTING_BYTES = (MAX_PHOTOS + 1) * 4 * ((MAX_PHOTO_BYTES + 2) // 3) + 192 * 1024
ITERATIONS = 600_000
USERNAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{2,31}\Z")
REQUEST_ID = re.compile(r"[A-Za-z0-9_-]{1,100}\Z")
ITEM_LIMITS = {"name": 240, "category": 240, "brand": 240, "model": 240, "color": 240,
               "condition": 300, "visibleDetails": 600, "included": 300, "notes": 1000}
OPTIONS = {
    "ebay": {"ebay-format": ("Fixed price", "Auction"), "ebay-returns": ("No returns", "30-day returns")},
    "facebook": {"facebook-delivery": ("Local pickup", "Shipping", "Pickup or shipping"),
                 "facebook-availability": ("Single item", "Multiple available")},
    "offerup": {"offerup-pricing": ("Open to offers", "Firm price"), "offerup-pickup": ("Public meetup", "Buyer pickup")},
}
LISTING_ID = re.compile(r"/api/listings/([a-f0-9]{32})(/delete)?\Z")
AUTH_PATHS = {"/api/auth/me", "/api/auth/signup", "/api/auth/login", "/api/auth/logout"}


class AccountError(Exception):
    def __init__(self, status, message, code=None):
        super().__init__(message)
        self.status = status
        self.code = code


def default_db_path():
    override = os.getenv("RESELLIO_ACCOUNT_DB")
    if override:
        return Path(override).expanduser()
    if os.name == "nt":
        root = Path(os.getenv("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    elif sys.platform == "darwin":
        root = Path.home() / "Library" / "Application Support"
    else:
        root = Path(os.getenv("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    return root / "Resellio" / "accounts.sqlite3"


def account_route(path):
    return path in AUTH_PATHS or path == "/api/listings" or LISTING_ID.fullmatch(path) is not None


def read_session(header):
    cookies = SimpleCookie()
    try:
        cookies.load(header or "")
    except CookieError:
        return ""
    cookie = cookies.get(COOKIE_NAME)
    if not cookie or not re.fullmatch(r"[A-Za-z0-9_-]{43}", cookie.value):
        return ""
    return hashlib.sha256(cookie.value.encode("ascii")).hexdigest()


def session_cookie(token=""):
    return f"{COOKIE_NAME}={token}; Path=/; Max-Age={SESSION_SECONDS if token else 0}; HttpOnly; SameSite=Strict"


def password_hash(password, salt, rounds=ITERATIONS):
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, rounds)


def next_timestamp(previous=None):
    moment = datetime.now(timezone.utc)
    if previous:
        # Keep each record's version increasing even if the system clock repeats or moves back.
        last = datetime.fromisoformat(previous.replace("Z", "+00:00"))
        moment = max(moment, last + timedelta(microseconds=1))
    return moment.isoformat(timespec="microseconds").replace("+00:00", "Z")


def validate_text(value, limit, label, required=False):
    if not isinstance(value, str) or len(value) > limit or (required and not value.strip()):
        raise AccountError(400, f"Enter a valid {label} of up to {limit} characters.")
    return value.strip()


def valid_photo(photo):
    if photo == "./assets/headphones.webp":
        return photo
    prefix = "data:image/jpeg;base64,"
    if isinstance(photo, str) and photo.startswith(prefix) and len(photo) <= len(prefix) + 4 * ((MAX_PHOTO_BYTES + 2) // 3):
        try:
            raw = base64.b64decode(photo[len(prefix):], validate=True)
        except (ValueError, binascii.Error):
            raw = b""
        if len(raw) <= MAX_PHOTO_BYTES and raw.startswith(b"\xff\xd8\xff") and raw.endswith(b"\xff\xd9"):
            return photo
    raise AccountError(400, "Use the sample photo or a JPEG preview of up to 900 KiB.")


def listing_photos(value):
    if "photos" not in value:
        return [{"photo": valid_photo(value.get("photo")), "photoName": validate_text(value.get("photoName", ""), 255, "photo name")}]
    entries = value["photos"]
    if not isinstance(entries, list) or not 1 <= len(entries) <= MAX_PHOTOS:
        raise AccountError(400, f"Save between one and {MAX_PHOTOS} listing photos.")
    photos = []
    for entry in entries:
        if not isinstance(entry, dict) or set(entry) != {"photo", "photoName"}:
            raise AccountError(400, "Each gallery photo needs its preview and original name.")
        photos.append({"photo": valid_photo(entry["photo"]), "photoName": validate_text(entry["photoName"], 255, "photo name")})
    if ("photo" in value and value["photo"] != photos[0]["photo"]) or ("photoName" in value and validate_text(value["photoName"], 255, "photo name") != photos[0]["photoName"]):
        raise AccountError(400, "The first gallery image must match the listing cover and its name.")
    return photos


def validated_listing(value):
    allowed = {"marketplace", "title", "description", "price", "photo", "photoName", "photos", "item", "options", "nominal"}
    if not isinstance(value, dict) or not value.keys() <= allowed:
        raise AccountError(400, "Send the reviewed simulated listing fields.")
    market = value.get("marketplace")
    if not isinstance(market, str) or market not in OPTIONS:
        raise AccountError(400, "Select an available marketplace.")
    price = value.get("price")
    if (type(price) not in (float, int) or not 0 <= price <= 99_999_999.99
            or (Decimal(str(price)) * 100) % 1 != 0):
        raise AccountError(400, "Enter a valid nonnegative USD price with up to two decimal places.")
    fields = value.get("item", {})
    if not isinstance(fields, dict) or not fields.keys() <= ITEM_LIMITS.keys():
        raise AccountError(400, "The reviewed item contains an unsupported field.")
    options = value.get("options", {})
    if not isinstance(options, dict) or any(k not in OPTIONS[market] or v not in OPTIONS[market][k] for k, v in options.items()):
        raise AccountError(400, "An option does not belong to the selected marketplace.")
    nominal = value.get("nominal", False)
    if type(nominal) is not bool:
        raise AccountError(400, "Send a valid placeholder price status.")
    photos = listing_photos(value)
    clean = {"marketplace": market, "title": validate_text(value.get("title"), 250, "title", True),
            "description": validate_text(value.get("description"), 10000, "description", True), "price": float(price),
            **photos[0],
            "item": {k: validate_text(v, ITEM_LIMITS[k], k) for k, v in fields.items()}, "options": options, "nominal": nominal}
    # Keep the stored representation and idempotency hash of all pre-gallery one-photo records stable.
    if len(photos) > 1:
        clean["additionalPhotos"] = photos[1:]
    return clean


SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    salt BLOB NOT NULL, password_hash BLOB NOT NULL, iterations INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS listings (
    id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), request_id TEXT NOT NULL,
    original_hash TEXT NOT NULL, payload TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL,
    UNIQUE(user_id, request_id)
);
CREATE INDEX IF NOT EXISTS listings_by_user ON listings(user_id, updated DESC);
CREATE TABLE IF NOT EXISTS deleted_listing_requests (
    user_id INTEGER NOT NULL REFERENCES users(id), request_id TEXT NOT NULL, PRIMARY KEY(user_id, request_id)
);
"""


class Store:
    def __init__(self, path):
        self.path = Path(path)
        self.ready = False
        self.init_lock = Lock()

    def initialize(self):
        if self.ready:
            return
        with self.init_lock:
            if self.ready:
                return
            self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            with closing(sqlite3.connect(self.path, timeout=10)) as db, db:
                db.executescript(SCHEMA)
                if not db.execute("SELECT 1 FROM users WHERE username = 'dev'").fetchone():
                    salt = secrets.token_bytes(16)
                    db.execute("INSERT OR IGNORE INTO users(username,salt,password_hash,iterations) VALUES ('dev',?,?,?)",
                               (salt, password_hash("dev", salt), ITERATIONS))
            self.ready = True

    @contextmanager
    def connection(self, write=False):
        self.initialize()
        with closing(sqlite3.connect(self.path, timeout=10)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield db

    def authenticate(self, action, body, old_session):
        username, password = body.get("username"), body.get("password")
        signup = action == "signup"
        valid_name = isinstance(username, str) and USERNAME.fullmatch(username.strip())
        valid_password = (isinstance(password, str) and (signup or bool(password)) and len(password) <= 128
                          and not any(0xD800 <= ord(c) <= 0xDFFF for c in password))
        if set(body) != {"username", "password"} or not valid_name or not valid_password:
            if signup:
                raise AccountError(400, "Use a 3–32 character username and a password of 8–128 characters.")
            raise AccountError(401, "The username or password is incorrect.")
        username = username.strip()
        if signup and len(password) < 8:
            raise AccountError(400, "Password must be 8 characters or more.")
        if signup:
            salt = secrets.token_bytes(16)
            digest = password_hash(password, salt)
        else:
            with self.connection() as db:
                user = db.execute("SELECT * FROM users WHERE username=?", (username,)).fetchone()
            # Use the same password algorithm even if no account has this name.
            digest = password_hash(password, user["salt"] if user else bytes(16), user["iterations"] if user else ITERATIONS)
            if not user or not hmac.compare_digest(user["password_hash"], digest):
                raise AccountError(401, "The username or password is incorrect.")
        token = secrets.token_urlsafe(32)
        now = int(time.time())
        with self.connection(write=True) as db:
            if signup:
                try:
                    new_user = db.execute("INSERT INTO users(username,salt,password_hash,iterations) VALUES (?,?,?,?)", (username, salt, digest, ITERATIONS))
                except sqlite3.IntegrityError:
                    raise AccountError(409, "That username is already in use.") from None
                user_id = new_user.lastrowid
            else:
                username, user_id = user["username"], user["id"]
            db.execute("DELETE FROM sessions WHERE token_hash=? OR expires<=?", (old_session, now))
            db.execute("INSERT INTO sessions(token_hash,user_id,expires) VALUES (?,?,?)", (hashlib.sha256(token.encode("ascii")).hexdigest(), user_id, now + SESSION_SECONDS))
        return (201 if signup else 200), {"user": {"username": username}}, session_cookie(token)

    def handle(self, method, path, body, cookie_header, *, summary=False):
        session = read_session(cookie_header)
        if method == "POST" and path in ("/api/auth/signup", "/api/auth/login"):
            return self.authenticate(path.rsplit("/", 1)[1], body, session)
        if method == "POST" and path == "/api/auth/logout":
            if body:
                raise AccountError(400, "Sign out with an empty request.")
            with self.connection(write=True) as db:
                db.execute("DELETE FROM sessions WHERE token_hash=?", (session,))
            return 200, {"user": None}, session_cookie()
        read = method in ("GET", "HEAD")
        match = LISTING_ID.fullmatch(path)
        deleting = bool(match and match[2])
        if deleting and method != "POST":
            raise AccountError(405, "Delete a saved listing with a confirmed POST request.")
        if not (path == "/api/auth/me" and read or path == "/api/listings" or match):
            raise AccountError(405, "This account endpoint requires a different request method.")
        with self.connection(write=not read) as db:
            user = db.execute("SELECT u.id,u.username FROM sessions s JOIN users u ON s.user_id=u.id WHERE s.token_hash=? AND s.expires>?",
                              (session, int(time.time()))).fetchone()
            if path == "/api/auth/me":
                return 200, {"user": {"username": user["username"]} if user else None}, None
            if not user:
                raise AccountError(401, "Sign in to access your saved listings.")
            if read and not match:
                rows = db.execute("SELECT id,payload,created,updated FROM listings WHERE user_id=? ORDER BY updated DESC, id", (user["id"],))
                return 200, {"username": user["username"], "listings": [self.record(row, summary=summary) for row in rows]}, None
            if read:
                return 200, {"listing": self.record(self.owned_listing(db, user["id"], match[1]))}, None
            if deleting:
                fields = {"username", "expectedUpdatedAt"}
            else:
                fields = {"username", "listing"} if match else {"username", "requestId", "listing"}
            allowed = fields | {"expectedUpdatedAt"} if match else fields
            if not fields <= body.keys() <= allowed:
                if deleting:
                    raise AccountError(400, "Send the active username and the listing's expectedUpdatedAt value to delete it.")
                raise AccountError(400, "Send the active account and simulated listing details.")
            if not isinstance(body["username"], str) or user["username"].lower() != body["username"].strip().lower():
                raise AccountError(409, "The signed-in account changed. Reopen your listings to continue.")
            if "expectedUpdatedAt" in body and (not isinstance(body["expectedUpdatedAt"], str)
                    or not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z", body["expectedUpdatedAt"])):
                raise AccountError(400, "Send the saved listing's updatedAt value as expectedUpdatedAt.")
            if deleting:
                return self.delete_listing(db, user["id"], match[1], body["expectedUpdatedAt"])
            listing = validated_listing(body["listing"])
            if match:
                existing = self.owned_listing(db, user["id"], match[1])
                if "photos" not in body["listing"]:
                    # Older clients only edit the cover. Keep the existing additional views.
                    additional = json.loads(existing["payload"]).get("additionalPhotos")
                    if additional:
                        listing["additionalPhotos"] = additional
                payload = json.dumps(listing, sort_keys=True, separators=(",", ":"))
                if existing["payload"] != payload:
                    if "expectedUpdatedAt" in body and body["expectedUpdatedAt"] != existing["updated"]:
                        raise AccountError(409, "This listing changed in another tab. Reopen it from your account before saving changes.", "listing_conflict")
                    now = next_timestamp(existing["updated"])
                    db.execute("UPDATE listings SET payload=?, updated=? WHERE user_id=? AND id=?", (payload, now, user["id"], match[1]))
                return 200, {"listing": self.record(self.owned_listing(db, user["id"], match[1]))}, None
            request_id = body["requestId"]
            if not isinstance(request_id, str) or not REQUEST_ID.fullmatch(request_id):
                raise AccountError(400, "A valid listing request ID is required.")
            if db.execute("SELECT 1 FROM deleted_listing_requests WHERE user_id=? AND request_id=?", (user["id"], request_id)).fetchone():
                raise AccountError(409, "This listing was deleted. Start a new listing to post again.", "listing_deleted")
            payload = json.dumps(listing, sort_keys=True, separators=(",", ":"))
            digest = hashlib.sha256(payload.encode("ascii")).hexdigest()
            prior = db.execute("SELECT id,original_hash,payload,created,updated FROM listings WHERE user_id=? AND request_id=?", (user["id"], request_id)).fetchone()
            if prior:
                if not hmac.compare_digest(prior["original_hash"], digest):
                    raise AccountError(409, "That request ID was already used for a different listing.")
                return 200, {"listing": self.record(prior)}, None
            key = secrets.token_hex(16)
            now = next_timestamp()
            db.execute("INSERT INTO listings(id,user_id,request_id,original_hash,payload,created,updated) VALUES (?,?,?,?,?,?,?)",
                       (key, user["id"], request_id, digest, payload, now, now))
            return 201, {"listing": self.record(self.owned_listing(db, user["id"], key))}, None

    @staticmethod
    def delete_listing(db, user_id, listing_id, expected):
        row = db.execute("SELECT updated,request_id FROM listings WHERE user_id=? AND id=?", (user_id, listing_id)).fetchone()
        if not row:
            raise AccountError(404, "This listing was not found in your account.")
        if row["updated"] != expected:
            raise AccountError(409, "This listing changed in another tab. Reopen it from your account before deleting.", "listing_conflict")
        # Preserve only the create request ID so a delayed network retry cannot recreate the deleted post.
        db.execute("INSERT INTO deleted_listing_requests(user_id,request_id) VALUES (?,?)", (user_id, row["request_id"]))
        db.execute("DELETE FROM listings WHERE user_id=? AND id=?", (user_id, listing_id))
        return 200, {"deleted": True, "id": listing_id}, None

    @staticmethod
    def record(row, *, summary=False):
        listing = json.loads(row["payload"])
        additional = listing.pop("additionalPhotos", [])
        if summary:
            listing = {k: listing[k] for k in ("marketplace", "title", "price", "photo", "photoName")}
            listing["photoCount"] = 1 + len(additional)
        else:
            listing["photos"] = [{"photo": listing["photo"], "photoName": listing["photoName"]}, *additional]
        return {**listing, "id": row["id"], "createdAt": row["created"], "updatedAt": row["updated"]}

    @staticmethod
    def owned_listing(db, user_id, listing_id):
        row = db.execute("SELECT id,payload,created,updated FROM listings WHERE user_id=? AND id=?", (user_id, listing_id)).fetchone()
        if not row:
            raise AccountError(404, "This listing was not found in your account.")
        return row
