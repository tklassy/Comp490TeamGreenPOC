"""Run the Linux launcher with a real loopback server and simulated desktop apps."""

import http.client
import importlib.machinery
import importlib.util
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
loader = importlib.machinery.SourceFileLoader("resellio_linux_launcher", str(ROOT / "ResellioLinuxLauncher"))
launcher = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
loader.exec_module(launcher)


class LinuxServerTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        environment = patch.dict(os.environ, {
            "RESELLIO_ACCOUNT_DB": str(Path(temp.name) / "accounts.sqlite3"), "OPENAI_API_KEY": "",
        })
        environment.start()
        self.addCleanup(environment.stop)
        provider = patch("server.urlopen", side_effect=AssertionError("Unexpected provider request"))
        provider.start()
        self.addCleanup(provider.stop)

    def studio(self, port):
        app = launcher.StudioServer(port)
        self.addCleanup(app.close)
        return app

    def status(self, address):
        url = urlsplit(address)
        self.assertEqual((url.scheme, url.hostname, url.path), ("http", "127.0.0.1", "/"))
        self.assertGreater(url.port, 0)
        conn = http.client.HTTPConnection(url.hostname, url.port, timeout=3)
        try:
            conn.request("GET", "/api/status")
            response = conn.getresponse()
            self.assertEqual(response.status, 200)
            return json.load(response)
        finally:
            conn.close()

    def test_configures_key_before_or_after_start_without_exposing_it_in_status(self):
        app = self.studio(0)
        address = app.start()
        self.assertEqual(self.status(address), {"liveEnabled": False})
        with self.assertRaises(ValueError):
            app.set_key(" ")
        app.set_key("fixture-after-opening")
        self.assertEqual(self.status(address), {"liveEnabled": True})
        self.assertEqual(app.start(), address)
        self.assertEqual(os.environ["OPENAI_API_KEY"], "")

        app.close()
        self.assertEqual(self.status(app.start()), {"liveEnabled": False})
        app.close()
        app.set_key("fixture-before-opening")
        self.assertEqual(self.status(app.start()), {"liveEnabled": True})

    def test_inherited_key_enables_the_local_service(self):
        with patch.dict(os.environ, {"OPENAI_API_KEY": "fixture-environment"}):
            app = self.studio(0)
            self.assertEqual(self.status(app.start()), {"liveEnabled": True})
            app.close()
            self.assertEqual(os.environ["OPENAI_API_KEY"], "fixture-environment")

    def test_collision_preserves_the_other_listener_then_shutdown_releases_the_port(self):
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen(1)
            address = listener.getsockname()
            app = self.studio(address[1])
            with self.assertRaises(OSError):
                app.start()
            app.close()
            listener.settimeout(3)
            with socket.create_connection(address, timeout=3) as client:
                connection, _ = listener.accept()
                with connection:
                    connection.sendall(b"ok")
                    self.assertEqual(client.recv(2), b"ok")
        expected = f"http://127.0.0.1:{address[1]}/"
        self.assertEqual(app.start(), expected)
        self.assertEqual(self.status(expected), {"liveEnabled": False})
        app.close()
        replacement = self.studio(address[1])
        self.assertEqual(replacement.start(), expected)
        self.assertEqual(self.status(expected), {"liveEnabled": False})


class LinuxBrowserTests(unittest.TestCase):
    def test_system_browser_and_owned_applet_use_distinct_launches_without_the_key(self):
        system, applet = Mock(), Mock()
        system.wait.return_value = 0
        system.poll.return_value = None
        applet.wait.side_effect = [subprocess.TimeoutExpired("chromium", 0.35), 0]
        applet.poll.return_value = None
        paths = {"chromium": "/test/bin/chromium", "xdg-open": "/test/bin/xdg-open"}
        url = "http://127.0.0.1:8765/"
        with (tempfile.TemporaryDirectory() as data, patch.dict(os.environ, {
            "XDG_DATA_HOME": data, "OPENAI_API_KEY": "fixture-browser",
        }), patch.object(launcher.shutil, "which", side_effect=paths.get),
              patch.object(launcher.subprocess, "Popen", side_effect=[system, applet]) as start):
            browsers = launcher.LinuxBrowsers(8765)
            browsers.open_default(url)
            browsers.open_app(url)
            default_launch, app_launch = start.call_args_list
            self.assertEqual(default_launch.args[0], [paths["xdg-open"], url])
            self.assertIn("--app=" + url, app_launch.args[0])
            profile_flag = next(arg for arg in app_launch.args[0] if arg.startswith("--user-data-dir="))
            profile = Path(profile_flag.split("=", 1)[1])
            self.assertTrue(profile.is_relative_to(data) and profile.is_dir())
            for launch in (default_launch, app_launch):
                self.assertNotIn("OPENAI_API_KEY", launch.kwargs["env"])
                self.assertFalse(launch.kwargs.get("shell", False))
            browsers.close()
            self.assertTrue(profile.is_dir())
            system.terminate.assert_not_called()
            system.kill.assert_not_called()
            applet.terminate.assert_called_once()

    def test_missing_chromium_leaves_default_browser_available(self):
        system = Mock()
        system.wait.return_value = 0
        with (patch.object(launcher.shutil, "which", side_effect={"gio": "/test/bin/gio"}.get),
              patch.object(launcher.subprocess, "Popen", return_value=system) as start):
            browsers = launcher.LinuxBrowsers(8765)
            self.assertIsNone(browsers.executable)
            with self.assertRaises(OSError):
                browsers.open_app("http://127.0.0.1:8765/")
            start.assert_not_called()
            browsers.open_default("http://127.0.0.1:8765/")
            self.assertEqual(start.call_args.args[0], ["/test/bin/gio", "open", "http://127.0.0.1:8765/"])
            browsers.close()
