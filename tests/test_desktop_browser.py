"""Windows launcher regressions. All profiles and browser handles belong to the test."""

import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

if os.name == "nt":
    import desktop_browser as desktop


@unittest.skipUnless(os.name == "nt", "Windows app-window launcher")
class DesktopBrowserTests(unittest.TestCase):
    def test_keeps_separate_profile_across_restarts_and_excludes_api_key(self):
        browser = ("Chrome", Path("C:/test-browser/chrome.exe"))
        process = Mock()
        process.poll.return_value = 0
        with (tempfile.TemporaryDirectory() as root,
              patch.object(desktop, "find_browser", return_value=browser),
              patch.object(desktop.subprocess, "Popen", return_value=process) as start,
              patch.dict(os.environ, {"OPENAI_API_KEY": "test-value"})):
            first = desktop.AppWindow("project-port", root)
            first.open("http://127.0.0.1:12345/")
            expected = Path(root) / "project-port" / "Chrome"
            self.assertTrue(expected.is_dir())
            args, kwargs = start.call_args
            self.assertIn("--app=http://127.0.0.1:12345/", args[0])
            self.assertIn("--user-data-dir=" + str(expected), args[0])
            self.assertNotIn("OPENAI_API_KEY", kwargs["env"])
            (expected / "session-marker").touch()
            first.close()
            second = desktop.AppWindow("project-port", root)
            second.open("http://127.0.0.1:12345/")
            self.assertTrue((second.profile / "session-marker").is_file())
            second.close()

    def test_reopens_window_when_browser_process_is_still_in_background(self):
        background, forwarder = Mock(), Mock()
        background.poll.return_value = None
        forwarder.poll.return_value = 0
        with (tempfile.TemporaryDirectory() as root,
              patch.object(desktop, "find_browser", return_value=("Edge", Path("msedge.exe"))),
              patch.object(desktop, "owned_windows", return_value=[]),
              patch.object(desktop.subprocess, "Popen", return_value=forwarder) as start):
            app = desktop.AppWindow("project-port", root)
            app.process = background
            app.open("http://127.0.0.1:12345/")
            start.assert_called_once()
            self.assertIs(app.process, background)
            app.close()
            background.wait.assert_called()

    def test_reports_missing_browser_before_writing_a_profile(self):
        with tempfile.TemporaryDirectory() as root, patch.object(desktop, "find_browser", return_value=None):
            app = desktop.AppWindow("project-port", root)
            with self.assertRaises(FileNotFoundError):
                app.open("http://127.0.0.1:12345/")
            self.assertFalse(any(Path(root).iterdir()))
