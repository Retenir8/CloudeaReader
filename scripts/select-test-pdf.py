"""Drive a native PDF dialog owned by the dedicated desktop test process."""
import ctypes
import sys
import time
from ctypes import wintypes as wt

user = ctypes.WinDLL("user32", use_last_error=True)
callback_type = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
user.SendMessageW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]
user.PostMessageW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]
pid, filename = int(sys.argv[1]), sys.argv[2]
title = sys.argv[3] if len(sys.argv) > 3 else "选择要导入的 PDF"
def name(hwnd, reader):
    text = ctypes.create_unicode_buffer(256)
    reader(hwnd, text, len(text))
    return text.value

for _ in range(100):
    dialogs = []
    @callback_type
    def find(hwnd, unused):
        owner = wt.DWORD()
        user.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value == pid and name(hwnd, user.GetClassNameW) == "#32770" and name(hwnd, user.GetWindowTextW) == title:
            dialogs.append(hwnd)
        return True
    user.EnumWindows(find, 0)
    if dialogs:
        if filename == "--cancel":
            user.PostMessageW(dialogs[0], 0x0111, 2, 0)
            sys.exit(0)
        fields = []
        @callback_type
        def edit(hwnd, unused):
            if name(hwnd, user.GetClassNameW) == "Edit" and user.IsWindowVisible(hwnd):
                fields.append(hwnd)
            return True
        user.EnumChildWindows(dialogs[0], edit, 0)
        if fields:
            value = ctypes.create_unicode_buffer(filename)
            user.SendMessageW(fields[0], 0x000C, 0, ctypes.addressof(value))
            user.PostMessageW(dialogs[0], 0x0111, 1, 0)
            sys.exit(0)
    time.sleep(0.1)
sys.exit("Native PDF file picker timed out")
