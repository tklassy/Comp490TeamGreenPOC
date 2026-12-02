"""Signal one Resellio server in the current Windows logon session."""

import ctypes
import hashlib
import os
import socket
import time
from contextlib import ExitStack, contextmanager
from ctypes import wintypes
from pathlib import Path


_kernel = ctypes.WinDLL("kernel32", use_last_error=True)
_kernel.CreateEventW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.BOOL, wintypes.LPCWSTR]
_kernel.CreateEventW.restype = wintypes.HANDLE
_kernel.OpenEventW.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.LPCWSTR]
_kernel.OpenEventW.restype = wintypes.HANDLE
_kernel.SetEvent.argtypes = [wintypes.HANDLE]
_kernel.SetEvent.restype = wintypes.BOOL
_kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
_kernel.WaitForSingleObject.restype = wintypes.DWORD
_kernel.CloseHandle.argtypes = [wintypes.HANDLE]
_kernel.CloseHandle.restype = wintypes.BOOL

_EVENT_MODIFY_STATE = 0x0002
_SYNCHRONIZE = 0x00100000
_ERROR_FILE_NOT_FOUND = 2
_ERROR_ALREADY_EXISTS = 183
_WAIT_TIMEOUT = 258


def _prefix(port):
    root = os.path.normcase(str(Path(__file__).resolve().parent))
    digest = hashlib.sha256(root.encode("utf-8")).hexdigest()[:32]
    return f"Local\\Resellio-{digest}-{port}-"


def _create_event(stack, name):
    handle = _kernel.CreateEventW(None, True, False, name)
    error = ctypes.get_last_error()
    if not handle:
        raise ctypes.WinError(error)
    stack.callback(_kernel.CloseHandle, handle)
    if error == _ERROR_ALREADY_EXISTS:
        raise OSError("The previous Resellio instance is still stopping. Try again shortly.")
    return handle


def _open_event(stack, name, access):
    handle = _kernel.OpenEventW(access, False, name)
    if handle:
        stack.callback(_kernel.CloseHandle, handle)
    elif ctypes.get_last_error() != _ERROR_FILE_NOT_FOUND:
        raise ctypes.WinError(ctypes.get_last_error())
    return handle


def _signal(handle):
    if not _kernel.SetEvent(handle):
        raise ctypes.WinError(ctypes.get_last_error())


def _signaled(handle, wait_ms):
    result = _kernel.WaitForSingleObject(handle, wait_ms)
    if result == 0:
        return True
    if result == _WAIT_TIMEOUT:
        return False
    raise ctypes.WinError(ctypes.get_last_error())


@contextmanager
def stop_signal(port):
    """The caller must close its listening socket before leaving this context."""
    name = _prefix(port)
    with ExitStack() as stack:
        stopped = _create_event(stack, name + "stopped")
        request = _create_event(stack, name + "request")
        try:
            yield lambda: _signaled(request, 0)
        finally:
            _signal(stopped)


def _port_is_free(port):
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            probe.bind(("127.0.0.1", port))
            return True
        except OSError as exc:
            # Windows can report address-in-use or access-denied for an exclusive bind.
            if exc.winerror in (10048, 10013):
                return False
            raise


def stop_instance(port):
    """Return 0 when stopped, 2 for an occupied port without this project's event."""
    name = _prefix(port)
    for attempt in range(3):
        with ExitStack() as stack:
            request = _open_event(stack, name + "request", _EVENT_MODIFY_STATE)
            if request:
                stopped = _open_event(stack, name + "stopped", _SYNCHRONIZE)
                if stopped:
                    _signal(request)
                    if _signaled(stopped, 10000):
                        print(f"Resellio stopped on port {port}.")
                        return 0
                    print(f"Resellio received a stop request on port {port}, but shutdown was not confirmed.")
                    return 1
        if _port_is_free(port):
            print(f"Resellio is already stopped on port {port}.")
            return 0
        if attempt < 2:
            time.sleep(0.15)  # The server binds before it registers its stop signal.
    print(f"Port {port} is unavailable and has no stop signal for this copy of Resellio.")
    return 2
