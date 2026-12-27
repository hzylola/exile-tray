import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("exileOverlay", {
  onUpdate: (callback: (payload: unknown) => void) => {
    ipcRenderer.on("overlay:update", (_event, payload) => callback(payload));
  },
});
