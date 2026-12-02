"""Run the local account and simulated-listing routes against disposable databases."""

import base64
import hashlib
import http.client
import json
import os
import sqlite3
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from threading import Thread
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import accounts
import server


# A one-pixel grayscale JPEG. JPEG marker fill bytes let the limit test use the full preview budget.
JPEG = base64.b64decode("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP7//2Q==")


def photo_entry(name, extra_bytes=0):
    data = JPEG[:2] + b"\xff" * extra_bytes + JPEG[2:]
    return {"photo": "data:image/jpeg;base64," + base64.b64encode(data).decode(), "photoName": name}


class SilentHandler(server.Handler):
    def log_message(self, *args):
        pass


class AccountTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "data" / "test.sqlite3"
        self.provider = self.enter_patch(patch.object(server, "urlopen", side_effect=AssertionError("Unexpected provider call")))
        self.start_server()
        self.addCleanup(self.stop_server)

    def enter_patch(self, context):
        value = context.start()
        self.addCleanup(context.stop)
        return value

    def start_server(self):
        self.app = server.LocalServer(("127.0.0.1", 0), SilentHandler, account_db_path=self.path)
        self.worker = Thread(target=self.app.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True)
        self.worker.start()

    def stop_server(self):
        self.app.shutdown()
        self.worker.join(2)
        self.app.server_close()

    def call(self, method, path, body=None, cookie=None, headers=None):
        fields = {"Content-Type": "application/json", **(headers or {})}
        if cookie:
            fields["Cookie"] = cookie.split(";", 1)[0]
        raw = json.dumps(body, allow_nan=False) if body is not None else None
        with closing(http.client.HTTPConnection("127.0.0.1", self.app.server_port, timeout=10)) as conn:
            conn.request(method, path, raw, headers=fields)
            response = conn.getresponse()
            return response.status, json.loads(response.read()), response.getheader("Set-Cookie")

    def signup(self, username):
        code, value, cookie = self.call("POST", "/api/auth/signup", {"username": username, "password": "password for local testing"})
        self.assertEqual(code, 201, value)
        return cookie

    def payload(self, username="Owner", request_id="draft-123"):
        return {"username": username, "requestId": request_id, "listing": {
            "title": "Studio headphones", "description": "Black over-ear headphones in good condition.",
            "marketplace": "ebay", "price": 21.25, "photo": "./assets/headphones.webp", "photoName": "headphones.webp",
            "item": {"name": "Studio headphones", "category": "Headphones", "notes": "Local pickup"},
            "options": {"ebay-format": "Auction", "ebay-returns": "30-day returns"}, "nominal": False,
        }}

    def test_authentication_demo_account_password_hashes_and_session_rotation(self):
        self.assertEqual(self.call("GET", "/api/auth/me")[:2], (200, {"user": None}))
        self.assertEqual(self.call("GET", "/api/listings")[0], 401)
        self.assertEqual(self.call("POST", "/api/auth/signup", {"username": "DEV", "password": "abcdefgh"})[0], 409)
        self.assertEqual(self.call("POST", "/api/auth/signup", {"username": "space name", "password": "abcdefgh"})[0], 400)
        for short in ("", "seven"):
            code, body, _ = self.call("POST", "/api/auth/signup", {"username": "seller", "password": short})
            self.assertEqual((code, body["error"]), (400, "Password must be 8 characters or more."))
        owner = self.signup("Owner")
        self.assertIn("HttpOnly", owner)
        self.assertIn("SameSite=Strict", owner)
        self.assertEqual(self.call("POST", "/api/auth/signup", {"username": " owner ", "password": "abcdefgh"})[0], 409)
        self.assertEqual(self.call("POST", "/api/auth/login", {"username": "Owner", "password": "wrong"}, owner)[0], 401)
        self.assertEqual(self.call("GET", "/api/auth/me", cookie=owner)[1], {"user": {"username": "Owner"}})
        with closing(sqlite3.connect(self.path)) as db:
            salt, digest, rounds = db.execute("SELECT salt,password_hash,iterations FROM users WHERE username='Owner'").fetchone()
            self.assertGreaterEqual(len(salt), 16)
            self.assertEqual(digest, hashlib.pbkdf2_hmac("sha256", b"password for local testing", salt, rounds))
            token = owner.split(";", 1)[0].split("=", 1)[1]
            self.assertEqual(db.execute("SELECT token_hash FROM sessions").fetchone()[0], hashlib.sha256(token.encode()).hexdigest())
        code, value, demo = self.call("POST", "/api/auth/login", {"username": " Dev ", "password": "dev"}, owner)
        self.assertEqual((code, value), (200, {"user": {"username": "dev"}}))
        self.assertNotEqual(demo, owner)
        self.assertIsNone(self.call("GET", "/api/auth/me", cookie=owner)[1]["user"])
        self.assertIn("Max-Age=0", self.call("POST", "/api/auth/logout", {}, demo)[2])
        self.assertEqual(self.call("GET", "/api/listings", cookie=demo)[0], 401)

    def test_restart_idempotency_and_account_isolation(self):
        owner, second = self.signup("Owner"), self.signup("Second")
        post = self.payload()
        with ThreadPoolExecutor(max_workers=2) as threads:
            copies = list(threads.map(lambda _: self.call("POST", "/api/listings", post, owner), range(2)))
        self.assertEqual(sorted(code for code, _, _ in copies), [200, 201])
        created = copies[0][1]["listing"]
        self.assertEqual(created, copies[1][1]["listing"])
        route = "/api/listings/" + created["id"]
        self.assertEqual(self.call("GET", "/api/listings", cookie=second)[1], {"username": "Second", "listings": []})
        self.assertEqual(self.call("GET", route, cookie=second)[0], 404)
        self.assertEqual(self.call("POST", route, {"username": "Second", "listing": post["listing"]}, second)[0], 404)
        self.assertEqual(self.call("POST", "/api/listings", post, second)[0], 409)
        other = self.call("POST", "/api/listings", {**post, "username": "Second"}, second)[1]["listing"]
        self.assertNotEqual(other["id"], created["id"])
        change = {**post["listing"], "price": 0, "title": "Updated headphones"}
        self.assertEqual(self.call("POST", "/api/listings", {**post, "listing": change}, owner)[0], 409)
        code, value, _ = self.call("POST", route, {"username": "owner", "listing": change}, owner)
        self.assertEqual(code, 200)
        updated = value["listing"]
        self.assertEqual(updated["id"], created["id"])
        self.assertEqual(updated["createdAt"], created["createdAt"])
        self.assertGreater(updated["updatedAt"], created["updatedAt"])
        self.assertEqual(updated["price"], 0)
        self.assertEqual(self.call("POST", route, {"username": "owner", "listing": change}, owner)[1]["listing"], updated)
        self.assertEqual(self.call("POST", "/api/listings", post, owner)[1]["listing"], updated)
        self.stop_server()
        self.start_server()
        self.assertEqual(self.call("GET", "/api/listings", cookie=owner)[1], {"username": "Owner", "listings": [updated]})
        self.assertEqual(self.call("GET", route, cookie=owner)[1], {"listing": updated})
        self.assertEqual(self.call("GET", "/api/listings", cookie=second)[1], {"username": "Second", "listings": [other]})
        self.provider.assert_not_called()

    def test_cross_origin_rejection_precedes_storage_and_payload_validation(self):
        for endpoint in ["/api/auth/login", "/api/listings"]:
            for headers in [{"Origin": "https://example.org"}, {"Host": "example.org"}]:
                self.assertEqual(self.call("POST", endpoint, {}, headers=headers)[0], 403)
        self.assertFalse(self.path.exists())
        owner = self.signup("Owner")
        post = self.payload()
        for changes in [{"price": 4.305}, {"price": 0.000000001}, {"price": -1}, {"price": True}, {"marketplace": "other"}, {"title": "  "},
                        {"photo": "https://example.org/seller.jpg"}, {"photo": "data:image/jpeg;base64,QQ=="},
                        {"options": {"facebook-delivery": "Shipping"}}, {"item": {"notes": "x"*1001}}, {"nominal": 1}]:
            code, _, _ = self.call("POST", "/api/listings", {**post, "listing": {**post["listing"], **changes}}, owner)
            self.assertEqual(code, 400, changes)
        self.assertEqual(self.call("GET", "/api/listings", cookie=owner)[1]["listings"], [])
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("UPDATE sessions SET expires=0")
        self.assertIsNone(self.call("GET", "/api/auth/me", cookie=owner)[1]["user"])

    def test_versioned_edits_detect_conflicts_and_accept_acknowledgement_retries(self):
        owner = self.signup("Owner")
        post = self.payload()
        created = self.call("POST", "/api/listings", post, owner)[1]["listing"]
        url = "/api/listings/" + created["id"]

        def edit(title, expected):
            return self.call("POST", url, {"username": "Owner", "listing": {**post["listing"], "title": title}, "expectedUpdatedAt": expected}, owner)

        first_status, first, _ = edit("First edit", created["updatedAt"])
        self.assertEqual(first_status, 200)
        first = first["listing"]
        self.assertGreater(first["updatedAt"], created["updatedAt"])
        status, error, _ = edit("Conflicting edit", created["updatedAt"])
        self.assertEqual((status, error["code"]), (409, "listing_conflict"))
        self.assertIn("Reopen", error["error"])
        self.assertEqual(self.call("GET", url, cookie=owner)[1]["listing"], first)
        self.assertEqual(edit("First edit", created["updatedAt"])[:2], (200, {"listing": first}))
        self.assertEqual(edit("Invalid token", True)[0], 400)
        self.assertEqual(edit("Second edit", first["updatedAt"])[0], 200)
        self.assertGreater(accounts.next_timestamp("2090-01-01T11:00:00.000000Z"), "2090-01-01T11:00:00.000000Z")

    def test_confirmed_delete_requires_the_current_owner_and_seen_version(self):
        owner, other = self.signup("Owner"), self.signup("Other")
        post = self.payload()
        listing = self.call("POST", "/api/listings", post, owner)[1]["listing"]
        url = "/api/listings/" + listing["id"]
        delete = url + "/delete"
        confirm = {"username": "Owner", "expectedUpdatedAt": listing["updatedAt"]}
        self.assertEqual(self.call("GET", delete, cookie=owner)[0], 405)
        self.assertEqual(self.call("POST", delete, confirm)[0], 401)
        self.assertEqual(self.call("POST", delete, confirm, owner, {"Origin": "https://example.org"})[0], 403)
        self.assertEqual(self.call("POST", delete, confirm, other)[0], 409)
        self.assertEqual(self.call("POST", delete, {**confirm, "username": "Other"}, other)[0], 404)
        for bad in [{"username": "Owner"}, {"expectedUpdatedAt": listing["updatedAt"]}, {**confirm, "expectedUpdatedAt": None}]:
            self.assertEqual(self.call("POST", delete, bad, owner)[0], 400)
        updated = self.call("POST", url, {"username": "Owner", "listing": {**post["listing"], "price": 18}}, owner)[1]["listing"]
        code, conflict, _ = self.call("POST", delete, confirm, owner)
        self.assertEqual((code, conflict["code"]), (409, "listing_conflict"))
        self.assertEqual(self.call("GET", url, cookie=owner)[1]["listing"], updated)
        self.assertEqual(self.call("POST", delete, {**confirm, "expectedUpdatedAt": updated["updatedAt"]}, owner)[:2],
                         (200, {"deleted": True, "id": listing["id"]}))

    def test_deleted_gallery_and_delayed_writes_do_not_return_after_restart(self):
        owner, other = self.signup("Owner"), self.signup("Other")
        post = self.payload()
        cover = {k: post["listing"][k] for k in ("photo", "photoName")}
        post["listing"]["photos"] = [cover, photo_entry("rear-view.jpg")]
        saved = self.call("POST", "/api/listings", post, owner)[1]["listing"]
        url = "/api/listings/" + saved["id"]
        confirm = {"username": "Owner", "expectedUpdatedAt": saved["updatedAt"]}
        self.assertEqual(self.call("POST", url + "/delete", confirm, owner)[0], 200)
        self.stop_server()
        self.start_server()
        self.assertEqual(self.call("GET", "/api/listings?summary=1", cookie=owner)[1]["listings"], [])
        self.assertEqual(self.call("GET", "/api/listings", cookie=owner)[1]["listings"], [])
        self.assertEqual(self.call("GET", url, cookie=owner)[0], 404)
        self.assertEqual(self.call("POST", url + "/delete", confirm, owner)[0], 404)
        self.assertEqual(self.call("POST", url, {**confirm, "listing": post["listing"]}, owner)[0], 404)
        self.assertEqual(self.call("POST", url, {"username": "Owner", "listing": post["listing"]}, owner)[0], 404)
        code, error, _ = self.call("POST", "/api/listings", post, owner)
        self.assertEqual((code, error["code"]), (409, "listing_deleted"))
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM listings").fetchone()[0], 0)
            self.assertEqual([r[1] for r in db.execute("PRAGMA table_info(deleted_listing_requests)")], ["user_id", "request_id"])
        new = self.call("POST", "/api/listings", {**post, "requestId": "fresh-draft"}, owner)
        self.assertEqual(new[0], 201)
        self.assertNotEqual(new[1]["listing"]["id"], saved["id"])
        self.assertEqual(self.call("POST", "/api/listings", {**post, "username": "Other"}, other)[0], 201)
        self.provider.assert_not_called()

    def test_gallery_persistence_summary_and_legacy_edits(self):
        owner = self.signup("Owner")
        post = self.payload()
        listing = post["listing"]
        sample = {k: listing[k] for k in ("photo", "photoName")}
        gallery = [sample, photo_entry("rear-panel.jpg"), photo_entry("model-label.png", 1)]
        listing["photos"] = gallery
        code, value, _ = self.call("POST", "/api/listings", post, owner)
        self.assertEqual(code, 201, value.get("error"))
        entry = value["listing"]
        url = "/api/listings/" + entry["id"]
        self.assertEqual(entry["photos"], gallery)
        self.stop_server()
        self.start_server()
        self.assertEqual(self.call("GET", url, cookie=owner)[1]["listing"]["photos"], gallery)
        summary = self.call("GET", "/api/listings?summary=1", cookie=owner)[1]["listings"][0]
        self.assertEqual((summary["photoCount"], summary["photo"]), (3, sample["photo"]))
        self.assertNotIn("photos", summary)
        self.assertNotIn("rear-panel.jpg", json.dumps(summary))
        self.assertNotIn("description", summary)
        self.assertEqual(self.call("POST", "/api/listings", post, owner)[1]["listing"], entry)
        legacy = {k: v for k, v in listing.items() if k != "photos"}
        legacy["title"] = "Updated older client title"
        edited = self.call("POST", url, {"username": "Owner", "listing": legacy}, owner)[1]["listing"]
        self.assertEqual(edited["photos"], gallery)
        self.assertEqual(edited["title"], legacy["title"])
        # A gallery-aware client can explicitly remove other views or replace the cover.
        only = gallery[2]
        replaced = self.call("POST", url, {"username": "Owner", "listing": {**legacy, **only, "photos": [only]}}, owner)[1]["listing"]
        self.assertEqual((replaced["photos"], replaced["photo"]), ([only], only["photo"]))
        self.provider.assert_not_called()

    def test_old_format_records_and_idempotency_hashes_survive_gallery_upgrade(self):
        owner = self.signup("Owner")
        post = self.payload()
        # Insert exactly the original flat on-disk payload and its original create hash.
        payload = json.dumps(post["listing"], sort_keys=True, separators=(",", ":"))
        digest = hashlib.sha256(payload.encode()).hexdigest()
        with closing(sqlite3.connect(self.path)) as db, db:
            user_id = db.execute("SELECT id FROM users WHERE username='Owner'").fetchone()[0]
            db.execute("INSERT INTO listings VALUES (?,?,?,?,?,?,?)", ("1"*32, user_id, post["requestId"], digest, payload, "2026-12-01T00:00:00.000000Z", "2026-12-01T00:00:00.000000Z"))
        expected = [{k: post["listing"][k] for k in ("photo", "photoName")}]
        for submitted in (post, {**post, "listing": {**post["listing"], "photos": expected}}):
            code, result, _ = self.call("POST", "/api/listings", submitted, owner)
            self.assertEqual(code, 200, result)
            self.assertEqual(result["listing"]["photos"], expected)
        self.assertEqual(self.call("GET", "/api/listings?summary=1", cookie=owner)[1]["listings"][0]["photoCount"], 1)

    def test_gallery_bounds_cover_consistency_and_maximum_wire_payload(self):
        owner = self.signup("Owner")
        post = self.payload()
        listing = post["listing"]
        sample = {k: listing[k] for k in ("photo", "photoName")}
        for photos in [[], None, [sample] * 6, [sample, {"photo": "https://example.org/p.jpg", "photoName": "p.jpg"}],
                       [sample, {**sample, "photoName": "x" * 256}], [photo_entry("other.jpg")]]:
            code, body, _ = self.call("POST", "/api/listings", {**post, "listing": {**listing, "photos": photos}}, owner)
            self.assertEqual(code, 400, body)
        big = photo_entry("cover.jpg", accounts.MAX_PHOTO_BYTES - len(JPEG))
        photos = [big, *[{**big, "photoName": f"angle-{n}.jpg"} for n in range(1, 5)]]
        code, body, _ = self.call("POST", "/api/listings", {**post, "listing": {**listing, **big, "photos": photos}}, owner)
        self.assertEqual(code, 201, body.get("error"))
        self.assertEqual([p["photoName"] for p in body["listing"]["photos"]], [p["photoName"] for p in photos])

    def test_db_override_is_lazy_and_isolated(self):
        with patch.dict(os.environ, {"RESELLIO_ACCOUNT_DB": str(self.path)}):
            self.assertEqual(accounts.default_db_path(), self.path)
            self.assertFalse(self.path.exists())
