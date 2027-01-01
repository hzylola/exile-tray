import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("exileOverlay", {
  onUpdate: (callback: (payload: unknown) => void) => {
    ipcRenderer.on("overlay:update", (_event, payload) => callback(payload));
  },
  painted: (paintId: unknown) => {
    ipcRenderer.send("overlay:painted", paintId);
  },
  onFade: (callback: (payload: unknown) => void) => {
    ipcRenderer.on("overlay:fade", (_event, payload) => callback(payload));
  },
});
