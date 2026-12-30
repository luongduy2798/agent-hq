import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { AgentHQApi } from "../shared/types";

function listen<A extends unknown[]>(
  channel: string,
  handler: (...args: A) => void,
) {
  const wrapped = (_event: IpcRendererEvent, ...args: unknown[]) =>
    handler(...(args as A));
  ipcRenderer.on(channel, wrapped);
  return () => {
    ipcRenderer.off(channel, wrapped);
  };
}

const api: AgentHQApi = {
  getState: () => ipcRenderer.invoke("state:get"),
  finishSetup: () => ipcRenderer.invoke("setup:finish"),
  tools: () => ipcRenderer.invoke("setup:tools"),
  chooseBoard: (choice) => ipcRenderer.invoke("setup:board", choice),
  forgetBoard: (url) => ipcRenderer.invoke("setup:forget-board", url),
  repoInfo: (path) => ipcRenderer.invoke("projects:info", path),
  update: () => ipcRenderer.invoke("update:state"),
  installUpdate: () => ipcRenderer.invoke("update:install"),
  onUpdate: (handler) => listen("update:state", handler),
  saveConfig: (values) => ipcRenderer.invoke("config:save", values),
  saveProjects: (projects) => ipcRenderer.invoke("projects:save", projects),
  saveGroups: (groups) => ipcRenderer.invoke("groups:save", groups),
  prefixes: (extra) => ipcRenderer.invoke("prefixes:list", extra),
  setPrefix: (planner, prefix) => ipcRenderer.invoke("prefixes:save", planner, prefix),
  pickRepo: () => ipcRenderer.invoke("projects:pickRepo"),
  removeProject: (name, deleteTasks) => ipcRenderer.invoke("projects:remove", name, deleteTasks),
  status: () => ipcRenderer.invoke("system:status"),
  run: (action) => ipcRenderer.invoke("system:run", action),
  dispatcher: () => ipcRenderer.invoke("dispatcher:state"),
  openPlan: (planner) => ipcRenderer.invoke("plan:open", planner),
  workerLogs: () => ipcRenderer.invoke("workers:logs"),
  readLog: (key) => ipcRenderer.invoke("workers:read", key),
  boardSummary: () => ipcRenderer.invoke("board:summary"),
  epics: () => ipcRenderer.invoke("epics:list"),
  models: () => ipcRenderer.invoke("models:list"),
  epicDiff: (project, epic) => ipcRenderer.invoke("epics:diff", project, epic),
  epicAction: (project, epic, action) =>
    ipcRenderer.invoke("epics:action", project, epic, action),
  boardBounds: (bounds) => ipcRenderer.send("board:bounds", bounds),
  boardReload: () => ipcRenderer.send("board:reload"),
  boardOpenExternal: () => ipcRenderer.send("board:external"),
  ptyOpen: (target, cols, rows) =>
    ipcRenderer.invoke("pty:open", target, cols, rows),
  ptyWrite: (id, data) => ipcRenderer.send("pty:write", id, data),
  ptyResize: (id, cols, rows) => ipcRenderer.send("pty:resize", id, cols, rows),
  ptyKill: (id) => ipcRenderer.send("pty:kill", id),
  onPtyData: (handler) => listen("pty:data", handler),
  onPtyExit: (handler) => listen("pty:exit", handler),
  onSummary: (handler) => listen("board:summary", handler),
  onNavigate: (handler) => listen("navigate", handler),
  onBoardEmbedded: (handler) => listen("board:embedded", handler),
};

contextBridge.exposeInMainWorld("agentHQ", api);
