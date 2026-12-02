"""Exercise launcher frame styling without starting a server or opening a browser."""

import ctypes
import os
import unittest
from unittest.mock import patch

if os.name == "nt":
    from ctypes import wintypes
    import desktop_launcher as launcher
    import desktop_style as style


@unittest.skipUnless(os.name == "nt", "Windows native launcher")
class DesktopCaptionTests(unittest.TestCase):
    def render_dialog(self, high_contrast):
        requests = []
        native_set = style.set_window_attribute

        def read_contrast(_action, _size, result, _options):
            ctypes.cast(result, ctypes.POINTER(style.HighContrast)).contents.flags = int(high_contrast)
            return True

        with patch.object(style, "system_parameters", side_effect=read_contrast):
            appearance = style.Appearance()

        def set_attribute(window, attribute, data, size):
            requests.append((attribute, ctypes.cast(data, ctypes.POINTER(wintypes.DWORD)).contents.value))
            return native_set(window, attribute, data, size)

        def close_before_showing(window, message, command, argument):
            if message == launcher.WM_INITDIALOG:
                launcher.end_dialog(window, 0)
                return 1
            return 0

        try:
            with patch.object(style, "set_window_attribute", side_effect=set_attribute):
                launcher.dialog("Resellio", (100, 45), [], close_before_showing, appearance=appearance)
        finally:
            appearance.close()
        return requests

    def test_deep_green_system_caption_with_light_text(self):
        self.assertEqual(self.render_dialog(False), [
            (style.DWMWA_USE_IMMERSIVE_DARK_MODE, 1),
            (style.DWMWA_CAPTION_COLOR, style.INK),
            (style.DWMWA_TEXT_COLOR, style.PAPER),
        ])

    def test_high_contrast_leaves_caption_colors_to_windows(self):
        self.assertEqual(self.render_dialog(True), [])
