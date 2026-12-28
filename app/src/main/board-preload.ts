// Preload cho view board nhúng trong app: cho trang board gọi vài việc của app trên Mac.
// Main chỉ nhận các lời gọi này khi trang đang ở đúng origin của board (xem board.ts).
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("agentHQApp", {
  embedded: true,
  ready: () => ipcRenderer.send("boardview:ready"),
  dispatch: () => ipcRenderer.invoke("boardview:dispatch"),
  openExternal: () => ipcRenderer.send("boardview:external"),
});

// Báo cho main biết con trỏ đang ở ô mật khẩu hay không (xem phần Secure Input trong board.ts).
// Đăng nhập xong React gỡ luôn ô đang có con trỏ, có thể không có focusout, nên theo dõi cả thay đổi DOM.
let inPassword = false;
const checkPassword = () => {
  const el = document.activeElement;
  const now = el instanceof HTMLInputElement && el.type === "password";
  if (now === inPassword) return;
  inPassword = now;
  ipcRenderer.send("boardview:password", now);
};
document.addEventListener("focusin", checkPassword, true);
document.addEventListener("focusout", () => setTimeout(checkPassword), true);
new MutationObserver(checkPassword).observe(document, { childList: true, subtree: true });
