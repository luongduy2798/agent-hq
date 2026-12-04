// Preload cho view board nhúng trong app: cho trang board gọi vài việc của app trên Mac.
// Main chỉ nhận các lời gọi này khi trang đang ở đúng origin của board (xem board.ts).
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("agentHQApp", {
  embedded: true,
  ready: () => ipcRenderer.send("boardview:ready"),
  dispatch: () => ipcRenderer.invoke("boardview:dispatch"),
  openExternal: () => ipcRenderer.send("boardview:external"),
});
