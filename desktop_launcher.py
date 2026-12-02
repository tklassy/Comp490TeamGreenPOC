"""Native Windows launcher. The GUI owns the server and its session key."""

import argparse
import ctypes
from ctypes import wintypes as wt
import hashlib
import os
from pathlib import Path
import struct
import subprocess
import sys
from threading import Event, Thread

import server
import windows_stop
from desktop_browser import AppWindow
from desktop_style import Appearance, TITLE, RULE


user = ctypes.WinDLL("user32", use_last_error=True)
kernel = ctypes.WinDLL("kernel32", use_last_error=True)
DialogProc = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)


def api(library, name, result, *parameters):
    function = getattr(library, name)
    function.restype, function.argtypes = result, parameters
    return function


dialog_box = api(user, "DialogBoxIndirectParamW", ctypes.c_ssize_t, wt.HINSTANCE, ctypes.c_void_p, wt.HWND, DialogProc, wt.LPARAM)
end_dialog = api(user, "EndDialog", wt.BOOL, wt.HWND, ctypes.c_ssize_t)
set_text = api(user, "SetDlgItemTextW", wt.BOOL, wt.HWND, ctypes.c_int, wt.LPCWSTR)
get_item = api(user, "GetDlgItem", wt.HWND, wt.HWND, ctypes.c_int)
text_length = api(user, "GetWindowTextLengthW", ctypes.c_int, wt.HWND)
get_text = api(user, "GetWindowTextW", ctypes.c_int, wt.HWND, wt.LPWSTR, ctypes.c_int)
post_message = api(user, "PostMessageW", wt.BOOL, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)
register_message = api(user, "RegisterWindowMessageW", wt.UINT, wt.LPCWSTR)
restore = api(user, "ShowWindow", wt.BOOL, wt.HWND, ctypes.c_int)
foreground = api(user, "SetForegroundWindow", wt.BOOL, wt.HWND)
error_box = api(user, "MessageBoxW", ctypes.c_int, wt.HWND, wt.LPCWSTR, wt.LPCWSTR, wt.UINT)
module_handle = api(kernel, "GetModuleHandleW", wt.HMODULE, wt.LPCWSTR)
create_mutex = api(kernel, "CreateMutexW", wt.HANDLE, ctypes.c_void_p, wt.BOOL, wt.LPCWSTR)
close_handle = api(kernel, "CloseHandle", wt.BOOL, wt.HANDLE)

WM_INITDIALOG, WM_COMMAND, WM_CLOSE = 0x110, 0x111, 0x10
SERVER_STOPPED = 0x8001
APP_WINDOW_FAILED = 0x8002
START, CLOSE, KEY, STANDALONE, STATUS, KEY_INPUT = 1, 2, 3, 4, 100, 101
BUTTON, EDIT, LABEL = 0x80, 0x81, 0x82
TABSTOP, BORDER, PASSWORD = 0x10000, 0x800000, 0x20


def dialog(title, size, controls, callback, parent=None, appearance=None):
    # Standard DLGTEMPLATE in dialog units. Windows supplies fonts, tab traversal,
    # accessible native control roles, password editing and keyboard shortcuts.
    def string(value):
        return (value + "\0").encode("utf-16-le")

    style = 0x80C808C0  # POPUP, CAPTION, SYSMENU, CENTER, MODALFRAME, SETFONT
    data = bytearray(struct.pack("<IIHhhhh", style, 0, len(controls), 0, 0, *size))
    data += b"\0\0\0\0" + string(title) + struct.pack("<H", 10) + string("Segoe UI")
    for number, control, flags, x, y, width, height, caption in controls:
        if appearance and not appearance.high_contrast and control == BUTTON:
            flags = (flags & ~0x0F) | 0x0B  # BS_OWNERDRAW with native control semantics
        data += bytes((-len(data)) % 4)
        data += struct.pack("<IIhhhhHHH", 0x50000000 | flags, 0, x, y, width, height, number, 0xFFFF, control)
        data += string(caption) + b"\0\0"
    buffer = ctypes.create_string_buffer(bytes(data))
    def dispatch(window, message, wparam, lparam):
        if appearance:
            if message == WM_INITDIALOG:
                appearance.initialize(window)
            painted = appearance.paint(message, wparam, lparam)
            if painted is not None:
                return painted
        return callback(window, message, wparam, lparam)

    result = dialog_box(module_handle(None), buffer, parent, DialogProc(dispatch), 0)
    if result == -1:
        raise ctypes.WinError(ctypes.get_last_error())
    return result


class DesktopHandler(server.Handler):
    def log_message(self, *args):
        # A GUI launched by pythonw has no terminal for the HTTP access log.
        pass


class Launcher:
    def __init__(self, port, open_browser=os.startfile, *, profile_root=None):
        self.port = port
        self.open_browser = open_browser
        self.appearance = None
        self.window = None
        self.key_window = None
        self.app = None
        self.worker = None
        self.key = ""
        self.done = Event()
        project = os.path.normcase(str(Path(__file__).resolve().parent))
        tag = hashlib.sha256(project.encode()).hexdigest()[:32] + "-" + str(port)
        self.standalone = AppWindow(tag, profile_root)
        self.instance_name = "Local\\Resellio-desktop-" + tag
        self.activate = register_message("Resellio.show." + tag)

    def status(self, message):
        set_text(self.window, STATUS, message)

    def enter_key(self):
        def handle(window, message, command, _):
            if message == WM_INITDIALOG:
                self.key_window = window
                return 1
            if message == WM_COMMAND and command & 0xFFFF == START:
                edit = get_item(window, KEY_INPUT)
                buffer = ctypes.create_unicode_buffer(text_length(edit) + 1)
                get_text(edit, buffer, len(buffer))
                value = buffer.value.strip()
                ctypes.memset(buffer, 0, ctypes.sizeof(buffer))
                if not value or not value.isascii() or not value.isprintable() or " " in value:
                    set_text(window, STATUS, "Enter a single key without spaces.")
                    return 1
                self.key = value
                if self.app:
                    self.app.session_api_key = value
                self.status("API key set for this session.")
            elif message != WM_CLOSE and not (message == WM_COMMAND and command & 0xFFFF == CLOSE):
                return 0
            set_text(window, KEY_INPUT, "")
            end_dialog(window, 0)
            return 1

        try:
            dialog("Enter API Key", (240, 100), [
                (65535, LABEL, 0, 12, 10, 216, 12, "Type or paste your OpenAI API key"),
                (KEY_INPUT, EDIT, TABSTOP | BORDER | PASSWORD | 0x80, 12, 25, 216, 16, ""),
                (STATUS, LABEL, 0, 12, 47, 216, 18, "Stored in memory until you close Resellio."),
                (START, BUTTON, TABSTOP | 1, 96, 73, 64, 18, "&Save key"),
                (CLOSE, BUTTON, TABSTOP, 165, 73, 63, 18, "Cancel"),
            ], handle, self.window, self.appearance)
        finally:
            self.key_window = None

    def start(self, standalone=False):
        if standalone and not self.standalone.browser:
            self.status("Install Microsoft Edge or Google Chrome to use an app window.")
            return
        if not self.app:
            try:
                app = server.LocalServer(("127.0.0.1", self.port), DesktopHandler)
            except OSError:
                self.status(f"Could not start on port {self.port}. Close its current server and try again.")
                return
            signal = windows_stop.stop_signal(app.server_port)
            try:
                external_stop = signal.__enter__()
            except OSError:
                app.server_close()
                self.status("The previous Resellio server is still closing. Try again.")
                return
            self.app = app
            app.session_api_key = self.key
            app.timeout = 0.20

            def serve():
                try:
                    while not self.done.is_set() and not external_stop():
                        app.handle_request()
                finally:
                    app.server_close()
                    app.session_api_key = ""
                    signal.__exit__(None, None, None)
                    if not self.done.is_set():
                        post_message(self.window, SERVER_STOPPED, 0, 0)

            self.worker = Thread(target=serve, name="Resellio HTTP server", daemon=True)
            self.worker.start()
        address = f"http://127.0.0.1:{self.app.server_port}/"
        try:
            if standalone:
                self.standalone.open(address, lambda: post_message(self.window, APP_WINDOW_FAILED, 0, 0))
                self.status("App window open. Close this launcher to stop the studio.")
            else:
                self.open_browser(address)
                self.status("Studio running in your browser. Close this launcher to stop it.")
        except OSError:
            self.status("The studio is running. Open " + address + " in your browser.")

    def handle(self, window, message, command, _):
        if message == WM_INITDIALOG:
            self.window = window
        elif message == APP_WINDOW_FAILED:
            self.status("The app window could not start. Choose Open in browser to continue.")
        elif message == self.activate:
            target = self.key_window or window
            restore(target, 9)
            foreground(target)
        elif message in (WM_CLOSE, SERVER_STOPPED) or (message == WM_COMMAND and command & 0xFFFF == CLOSE):
            self.done.set()
            if self.key_window:
                end_dialog(self.key_window, 0)
            end_dialog(window, 0)
        elif message == WM_COMMAND and command & 0xFFFF in (START, STANDALONE):
            self.start(standalone=command & 0xFFFF == STANDALONE)
        elif message == WM_COMMAND and command & 0xFFFF == KEY:
            self.enter_key()
        else:
            return 0
        return 1

    def run(self):
        ctypes.set_last_error(0)
        mutex = create_mutex(None, False, self.instance_name)
        if not mutex:
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            if ctypes.get_last_error() == 183:  # ERROR_ALREADY_EXISTS
                post_message(0xFFFF, self.activate, 0, 0)
                return
            self.appearance = Appearance()
            browser = self.standalone.browser
            app_hint = "Dedicated web app window." if browser else "Requires Microsoft Edge or Google Chrome."
            dialog("Resellio", (306, 175), [
                (TITLE, LABEL, 0, 16, 8, 272, 30, "Resellio"),
                (65535, LABEL, 0, 17, 42, 272, 14, "Choose where to open your listing studio."),
                (START, BUTTON, TABSTOP | 1, 16, 62, 133, 25, "Open in &browser"),
                (STANDALONE, BUTTON, TABSTOP | (0 if browser else 0x08000000), 156, 62, 133, 25, "Open as &app"),
                (65535, LABEL, 0, 17, 92, 131, 19, "Uses your default browser."),
                (65535, LABEL, 0, 157, 92, 131, 19, app_hint),
                (RULE, LABEL, 0x10, 16, 113, 273, 1, ""),
                (KEY, BUTTON, TABSTOP, 16, 122, 94, 19, "Enter API &Key"),
                (CLOSE, BUTTON, TABSTOP, 228, 122, 61, 19, "&Close"),
                (STATUS, LABEL, 0, 17, 148, 272, 23, "Ready. An API key is optional."),
            ], self.handle, appearance=self.appearance)
        finally:
            self.done.set()
            if self.worker:
                self.worker.join()
            self.key = ""
            try:
                self.standalone.close()
            finally:
                if self.appearance:
                    self.appearance.close()
                close_handle(mutex)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--detach", action="store_true", help="Open the launcher without keeping a terminal open")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("Choose a port from 1 to 65535.")
    try:
        if args.detach:
            # Use the Python interpreter selected by py/Unity/PATH directly.
            # The normal .cmd can exit, even on installations without pythonw.
            subprocess.Popen([sys.executable, "-B", str(Path(__file__).resolve()), "--port", str(args.port)],
                             creationflags=subprocess.CREATE_NO_WINDOW, stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
        else:
            Launcher(args.port).run()
    except OSError:
        error_box(None, "Resellio could not open its launcher.", "Resellio", 0x10)
