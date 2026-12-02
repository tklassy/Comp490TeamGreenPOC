"""Small native drawing helpers for the launcher. High contrast uses Windows colors."""

import ctypes
from ctypes import wintypes as w
from pathlib import Path


user = ctypes.WinDLL("user32")
gdi = ctypes.WinDLL("gdi32")
dwm = ctypes.WinDLL("dwmapi")


def bind(dll, name, result, *args):
    fn = getattr(dll, name)
    fn.restype, fn.argtypes = result, args
    return fn


class HighContrast(ctypes.Structure):
    _fields_ = [("size", w.UINT), ("flags", w.DWORD), ("scheme", w.LPWSTR)]


class DrawItem(ctypes.Structure):
    _fields_ = [("controlType", w.UINT), ("controlId", w.UINT), ("itemId", w.UINT),
                ("action", w.UINT), ("state", w.UINT), ("window", w.HWND), ("dc", w.HDC),
                ("rect", w.RECT), ("data", w.WPARAM)]


system_parameters = bind(user, "SystemParametersInfoW", w.BOOL, w.UINT, w.UINT, ctypes.c_void_p, w.UINT)
create_brush = bind(gdi, "CreateSolidBrush", w.HBRUSH, w.COLORREF)
delete = bind(gdi, "DeleteObject", w.BOOL, w.HGDIOBJ)
text_color = bind(gdi, "SetTextColor", w.COLORREF, w.HDC, w.COLORREF)
background_mode = bind(gdi, "SetBkMode", ctypes.c_int, w.HDC, ctypes.c_int)
fill = bind(user, "FillRect", ctypes.c_int, w.HDC, ctypes.POINTER(w.RECT), w.HBRUSH)
frame = bind(user, "FrameRect", ctypes.c_int, w.HDC, ctypes.POINTER(w.RECT), w.HBRUSH)
focus_rect = bind(user, "DrawFocusRect", w.BOOL, w.HDC, ctypes.POINTER(w.RECT))
draw_text = bind(user, "DrawTextW", ctypes.c_int, w.HDC, w.LPCWSTR, ctypes.c_int, ctypes.POINTER(w.RECT), w.UINT)
read_text = bind(user, "GetWindowTextW", ctypes.c_int, w.HWND, w.LPWSTR, ctypes.c_int)
get_id = bind(user, "GetDlgCtrlID", ctypes.c_int, w.HWND)
get_item = bind(user, "GetDlgItem", w.HWND, w.HWND, ctypes.c_int)
send = bind(user, "SendMessageW", w.LPARAM, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
get_dpi = bind(user, "GetDpiForWindow", w.UINT, w.HWND) if hasattr(user, "GetDpiForWindow") else None
create_font = bind(gdi, "CreateFontW", w.HFONT, *([ctypes.c_int] * 5), *([w.DWORD] * 8), w.LPCWSTR)
load_icon = bind(user, "LoadImageW", w.HICON, w.HINSTANCE, w.LPCWSTR, w.UINT, ctypes.c_int, ctypes.c_int, w.UINT)
destroy_icon = bind(user, "DestroyIcon", w.BOOL, w.HICON)
set_window_attribute = bind(dwm, "DwmSetWindowAttribute", ctypes.c_long, w.HWND, w.DWORD, ctypes.c_void_p, w.DWORD)


# COLORREF integers are in Windows BGR order.
PAPER, SURFACE, INK = 0xEFF7F8, 0xF9FEFF, 0x2D3620
GREEN, GREEN_PRESSED, MUTED, LINE, SAGE = 0x3B4C24, 0x293719, 0x5D6657, 0xC6D5CF, 0xDFEFE8
TITLE, RULE = 110, 111
DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR = 20, 35, 36


class Appearance:
    def __init__(self):
        contrast = HighContrast()
        contrast.size = ctypes.sizeof(contrast)
        system_parameters(0x42, contrast.size, ctypes.byref(contrast), 0)  # SPI_GETHIGHCONTRAST
        self.high_contrast = bool(contrast.flags & 1)
        self.brushes = {} if self.high_contrast else {
            color: create_brush(color) for color in (PAPER, SURFACE, GREEN, GREEN_PRESSED, LINE, SAGE)}
        self.title_font = None
        self.icons = {}

    def initialize(self, window):
        if not self.high_contrast:
            # Keep the system caption buttons and their native hover/focus states.
            # Earlier Windows versions ignore attributes they do not implement.
            for attribute, value in ((DWMWA_USE_IMMERSIVE_DARK_MODE, 1),
                                     (DWMWA_CAPTION_COLOR, INK), (DWMWA_TEXT_COLOR, PAPER)):
                color_or_flag = w.DWORD(value)
                set_window_attribute(window, attribute, ctypes.byref(color_or_flag), ctypes.sizeof(color_or_flag))
        dpi = (get_dpi(window) if get_dpi else None) or 96
        if not self.icons:
            path = str(Path(__file__).resolve().parent / "web" / "assets" / "resellio.ico")
            for kind, pixels in ((0, 16), (1, 32)):
                size = round(pixels * dpi / 96)
                self.icons[kind] = load_icon(None, path, 1, size, size, 0x10)  # IMAGE_ICON, LR_LOADFROMFILE
        for kind, icon in self.icons.items():
            if icon:
                send(window, 0x80, kind, icon)  # WM_SETICON
        title = get_item(window, TITLE)
        if title:
            self.title_font = create_font(-round(22 * dpi / 72), 0, 0, 0, 500, 0, 0, 0, 1, 0, 0, 5, 0, "Georgia")
            if self.title_font:
                send(title, 0x30, self.title_font, 1)  # WM_SETFONT

    def paint(self, message, dc, argument):
        if self.high_contrast:
            return None
        if message == 0x136:  # WM_CTLCOLORDLG
            return self.brushes[PAPER]
        if message == 0x138:  # WM_CTLCOLORSTATIC
            control = get_id(argument)
            if control == RULE:
                return self.brushes[LINE]
            background_mode(dc, 1)
            text_color(dc, INK if control == TITLE else MUTED)
            return self.brushes[PAPER]
        if message != 0x2B:  # WM_DRAWITEM
            return None
        item = ctypes.cast(argument, ctypes.POINTER(DrawItem)).contents
        if item.controlType != 4:  # ODT_BUTTON
            return None
        primary, pressed, disabled = item.controlId == 1, bool(item.state & 1), bool(item.state & 4)
        color = GREEN_PRESSED if primary and pressed else GREEN if primary else SAGE if pressed else SURFACE
        fill(item.dc, ctypes.byref(item.rect), self.brushes[color])
        frame(item.dc, ctypes.byref(item.rect), self.brushes[GREEN if primary else LINE])
        text_color(item.dc, SURFACE if primary else MUTED if disabled else INK)
        background_mode(item.dc, 1)
        caption = ctypes.create_unicode_buffer(96)
        read_text(item.window, caption, len(caption))
        flags = 0x25 | (0x100000 if item.state & 0x100 else 0)  # centered, single line; respect cue visibility
        draw_text(item.dc, caption.value, -1, ctypes.byref(item.rect), flags)
        if item.state & 0x10 and not item.state & 0x200:
            r = item.rect
            inset = w.RECT(r.left + 3, r.top + 3, r.right - 3, r.bottom - 3)
            focus_rect(item.dc, ctypes.byref(inset))
        return 1

    def close(self):
        for brush in self.brushes.values():
            delete(brush)
        if self.title_font:
            delete(self.title_font)
        for icon in self.icons.values():
            if icon:
                destroy_icon(icon)
