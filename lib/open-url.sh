#!/bin/sh
# WSL: mở trang web bằng trình duyệt của Windows. App đặt BROWSER trỏ vào đây để gh và claude mở được trang đăng nhập.
exec /mnt/c/Windows/System32/rundll32.exe url.dll,FileProtocolHandler "$1"
