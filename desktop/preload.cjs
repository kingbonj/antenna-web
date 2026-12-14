const {contextBridge, ipcRenderer} = require("electron");

contextBridge.exposeInMainWorld("antennaDesktop", {
  notify:(data) => ipcRenderer.invoke("antenna:notify", data),
  onNavigationKey:(handle) => {
    ipcRenderer.on("antenna:navigation-key", (_event, command) => handle(command));
  },
  downloads:{
    save:(data) => ipcRenderer.invoke("antenna:downloads:save", data),
    read:(id) => ipcRenderer.invoke("antenna:downloads:read", id),
    has:(id) => ipcRenderer.invoke("antenna:downloads:has", id),
    remove:(id) => ipcRenderer.invoke("antenna:downloads:remove", id),
    open:() => ipcRenderer.invoke("antenna:downloads:open"),
  },
});
