"""Open and close a Chromium app window owned by the Resellio launcher."""

import ctypes
from ctypes import wintypes
import os
from pathlib import Path
import subprocess
from threading import Event, Thread
import time
import winreg


def find_browser():
    for name, executable in (("Chrome", "chrome.exe"), ("Edge", "msedge.exe")):
        # Windows' registered App Paths also cover installations in a custom directory.
        key_name = rf"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{executable}"
        paths = []
        for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
            for view in (winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY):
                try:
                    with winreg.OpenKey(hive, key_name, 0, winreg.KEY_READ | view) as key:
                        candidate, _ = winreg.QueryValueEx(key, None)
                        if isinstance(candidate, str):
                            paths.append(Path(os.path.expandvars(candidate.strip('"'))))
                except OSError:
                    pass
        vendor = "Microsoft" if name == "Edge" else "Google"
        for variable in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"):
            base = os.environ.get(variable)
            if base:
                paths.append(Path(base) / vendor / name / "Application" / executable)
        for path in paths:
            if path.is_absolute() and path.is_file() and path.name.lower() == executable:
                return name, path
    return None


user = ctypes.WinDLL("user32", use_last_error=True)
EnumCallback = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
user.EnumWindows.argtypes = [EnumCallback, wintypes.LPARAM]
user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
user.IsWindowVisible.argtypes = [wintypes.HWND]
user.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user.GetWindow.argtypes = [wintypes.HWND, wintypes.UINT]
user.GetWindow.restype = wintypes.HWND
user.IsIconic.argtypes = [wintypes.HWND]
user.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
user.SetForegroundWindow.argtypes = [wintypes.HWND]
user.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]


def owned_windows(process):
    if process is None or process.poll() is not None:
        return []
    windows = []

    @EnumCallback
    def visit(window, _):
        pid = wintypes.DWORD()
        user.GetWindowThreadProcessId(window, ctypes.byref(pid))
        if pid.value == process.pid and user.IsWindowVisible(window) and not user.GetWindow(window, 4):  # GW_OWNER
            # Chromium also creates transient menus, tooltips and invisible hosts.
            kind = ctypes.create_unicode_buffer(80)
            user.GetClassNameW(window, kind, len(kind))
            if kind.value == "Chrome_WidgetWin_1":
                windows.append(window)
        return True

    user.EnumWindows(visit, 0)
    return windows


class AppWindow:
    def __init__(self, project_id, profile_root=None):
        self.browser = find_browser()
        local = os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local")
        base = Path(profile_root) if profile_root is not None else Path(local) / "Resellio" / "Browser"
        self.profile_base = base / project_id
        self.profile = None
        self.process = None
        self.forwarder = None
        self.starting = Event()
        self.stop = Event()
        self.watcher = None

    def open(self, address, on_failure=None):
        if self.process and self.process.poll() is None:
            windows = owned_windows(self.process)
            for window in windows:
                if user.IsIconic(window):
                    user.ShowWindow(window, 9)  # SW_RESTORE
                user.SetForegroundWindow(window)
            if windows or self.starting.is_set():
                return
        if not self.browser:
            raise FileNotFoundError("Microsoft Edge or Google Chrome is required.")
        name, executable = self.browser
        # A dedicated profile retains the studio login across launches but keeps
        # this project, port and browser separate from personal browser windows.
        self.profile = self.profile_base / name
        self.profile.mkdir(parents=True, exist_ok=True)
        environment = {key: value for key, value in os.environ.items() if key.upper() != "OPENAI_API_KEY"}
        child = subprocess.Popen([
            str(executable), "--app=" + address, "--user-data-dir=" + str(self.profile),
            "--no-first-run", "--no-default-browser-check", "--disable-sync", "--disable-background-mode",
        ], env=environment, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if self.process is None or self.process.poll() is not None:
            self.process = child
        else:
            self.forwarder = child
        # A second launch forwards the request to our background browser if it
        # kept the private profile open after the last app window was closed.
        self.starting.set()

        def await_window():
            deadline = time.monotonic() + 5
            while not self.stop.wait(0.10) and time.monotonic() < deadline:
                # Chromium may finish shutting down just as a reopen arrives;
                # in that case the second process becomes the profile owner.
                if self.process.poll() is not None:
                    if child.poll() is None:
                        self.process = child
                    else:
                        if on_failure and child.returncode:
                            on_failure()
                        break
                if owned_windows(self.process):
                    break
            self.starting.clear()

        self.watcher = Thread(target=await_window, name="Resellio app window", daemon=True)
        self.watcher.start()

    def close(self):
        self.stop.set()
        if self.watcher:
            self.watcher.join()
        processes = [self.process]
        if self.forwarder is not self.process:
            processes.append(self.forwarder)
        for process in processes:
            if process is None or process.poll() is not None:
                continue
            for window in owned_windows(process):
                user.PostMessageW(window, 0x10, 0, 0)  # WM_CLOSE
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                # This is the process handle returned for the private profile.
                process.terminate()
                process.wait(timeout=3)
        self.process = None
        self.forwarder = None
