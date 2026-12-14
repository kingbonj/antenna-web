const {app, BrowserWindow, dialog, ipcMain, Menu, Notification, shell, Tray} = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const {createDownloadStore} = require("./downloads.cjs");

const address = new URL(process.env.ANTENNA_DESKTOP_URL || "http://localhost:8000/");
if (address.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(address.hostname) || address.username || address.password) {
  throw new Error("The desktop app requires a local Antenna server");
}
const icon = path.resolve(__dirname, "../assets/icon-192.png");
const catalogueCache = "antenna-web-catalogue-v1";
const dataPath = process.env.ANTENNA_DESKTOP_PROFILE || path.join(app.getPath("appData"), "Antenna Desktop");
fs.mkdirSync(dataPath, {recursive:true, mode:0o700});
app.setPath("userData", dataPath);
app.setName("Antenna");
app.setDesktopName("antenna-desktop.desktop");

let window;
let tray;
let quitting = false;
const notifications = new Map();
const downloads = createDownloadStore(path.join(app.getPath("downloads"), "Antenna"));

function showWindow() {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function openExternal(value) {
  const url = new URL(value);
  if (url.protocol === "https:" || url.protocol === "http:") shell.openExternal(url.href).catch(console.error);
}

function createTray() {
  try {
    const iconTray = new Tray(icon);
    iconTray.setToolTip("Antenna");
    iconTray.setContextMenu(Menu.buildFromTemplate([
      {label:"Show Antenna", click:showWindow},
      {label:"Hide to tray", click:() => window?.hide()},
      {type:"separator"},
      {label:"Quit Antenna", click:() => app.quit()},
    ]));
    iconTray.on("click", showWindow);
    return iconTray;
  } catch (error) {
    console.error("Antenna could not create a tray icon:", error.message);
    return null;
  }
}

async function importLibrary() {
  const argument = process.argv.find((arg) => arg.startsWith("--import-library="));
  if (!argument) return;
  const filename = argument.slice("--import-library=".length);
  if (fs.statSync(filename).size > 5000000) throw new Error("Library backup is too large");
  const backup = JSON.parse(fs.readFileSync(filename, "utf8"));
  const {library, catalogue} = backup;
  if (!library || typeof library !== "object" || !Array.isArray(library.favorites) || !Array.isArray(library.follows) || !library.settings) {
    throw new Error("Invalid Antenna library backup");
  }
  const existing = await window.webContents.executeJavaScript(`import('./library.js?v=1').then(({readLibrary}) => readLibrary())`);
  const {officialRainwaveStream} = await import("../radio-metadata.js");
  const officialStream = (item) => item.kind === "radio" && officialRainwaveStream(item.url, item.alternateUrl, item.site);
  const combined = {...library, ...existing};
  for (const name of ["favorites", "recent", "follows", "saved"]) {
    const unique = new Map();
    for (const item of [...(existing[name] || []), ...(library[name] || [])]) {
      const official = name === "favorites" && officialStream(item);
      const id = name === "favorites" ? official || item.url || item.id : name === "follows" ? `${item.kind}:${item.url}` : item.id || item.url;
      if (id && !unique.has(id)) unique.set(id, official ? {...item, url:official, alternateUrl:undefined} : item);
    }
    combined[name] = [...unique.values()];
  }
  if (Array.isArray(library.history) || Array.isArray(existing.history)) {
    const {mergePlaybackHistory} = await import("../history.mjs");
    combined.history = mergePlaybackHistory(existing, library);
    delete combined.recent;
  }
  // Browser downloads remain in Chrome. Desktop downloads already present are retained.
  combined.downloads = existing.downloads || [];
  const defaults = {theme:"dark", accent:"amber", volume:0.8, relay:false};
  const desktopSettings = existing.settings || {};
  combined.settings = {...library.settings};
  for (const [name, value] of Object.entries(desktopSettings)) {
    if (value !== defaults[name]) combined.settings[name] = value;
  }
  combined.settings.views = {...library.settings.views, ...desktopSettings.views};
  combined.settings.artwork = {...library.settings.artwork, ...desktopSettings.artwork};
  combined.settings.navigation = {...library.settings.navigation, ...desktopSettings.navigation};
  const data = JSON.stringify(combined);
  const snapshot = JSON.stringify(JSON.stringify({snapshot:catalogue}));
  const verified = await window.webContents.executeJavaScript(`(async () => {
    if (${Boolean(catalogue)}) {
      const cache = await caches.open(${JSON.stringify(catalogueCache)});
      const path = './data/catalogue-snapshot';
      if (!await cache.match(path)) await cache.put(path, new Response(${snapshot}, {headers:{'Content-Type':'application/json'}}));
    }
    const {readLibrary, updateLibrary} = await import('./library.js?v=1');
    await updateLibrary(() => (${data}));
    const saved = new Set((await readLibrary()).favorites.map(item => item.url || item.id));
    return ${JSON.stringify(library.favorites.map((item) => officialStream(item) || item.url || item.id).filter(Boolean))}.filter(id => saved.has(id)).length;
  })()`);
  await window.loadURL(address.href);
  console.info(`Antenna library imported. Verified ${verified} supplied favourites.`);
}

function appPage(value) {
  const url = URL.parse(value);
  return url?.origin === address.origin && [address.pathname, `${address.pathname}index.html`].includes(url.pathname);
}

function trustedFrame(event) {
  return window && !window.isDestroyed() && event.senderFrame &&
    event.senderFrame === window.webContents.mainFrame && appPage(event.senderFrame.url);
}

function allowedPermission(permission, origin) {
  return (permission === "fullscreen" && origin === address.origin) ||
    (permission === "clipboard-sanitized-write" && [address.origin, "https://chiptune.app"].includes(origin));
}

async function createWindow() {
  window = new BrowserWindow({
    width:1150, height:820, minWidth:320, minHeight:420, show:false, title:"Antenna", icon,
    webPreferences:{preload:path.join(__dirname, "preload.cjs"), sandbox:true, contextIsolation:true, nodeIntegration:false},
  });
  window.on("minimize", () => { if (tray && !quitting) window.hide(); });
  window.on("close", (event) => {
    if (!tray || quitting) return;
    event.preventDefault();
    window.hide();
  });
  const sendNavigationKey = (command) => {
    if (appPage(window.webContents.getURL())) window.webContents.send("antenna:navigation-key", command);
  };
  window.on("app-command", (event, command) => {
    const action = {"browser-backward":"back", "browser-refresh":"refresh"}[command];
    if (!action) return;
    event.preventDefault();
    sendNavigationKey(action);
  });
  window.webContents.on("before-input-event", (event, input) => {
    if (input.alt || input.control || input.meta || input.shift || input.isComposing) return;
    const keys = [input.key, input.code];
    const command = keys.includes("BrowserBack") ? "back" : keys.includes("BrowserRefresh") ? "refresh" : "";
    if (!command) return;
    event.preventDefault();
    if (input.type === "keyDown" && !input.isAutoRepeat) sendNavigationKey(command);
  });
  window.webContents.on("will-navigate", (event, value) => {
    if (appPage(value)) return;
    event.preventDefault();
    openExternal(value);
  });
  window.webContents.on("will-redirect", (event, value, _inPlace, mainFrame) => {
    if (mainFrame && !appPage(value)) event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(({url}) => {
    openExternal(url);
    return {action:"deny"};
  });
  const session = window.webContents.session;
  session.setPermissionCheckHandler((_contents, permission, origin) => allowedPermission(permission, origin));
  session.setPermissionRequestHandler((_contents, permission, callback, details) => {
    callback(allowedPermission(permission, URL.parse(details.requestingUrl)?.origin));
  });
  await window.loadURL(address.href);
  if (!appPage(window.webContents.getURL())) throw new Error("The local server redirected Antenna to an unexpected address.");
  await importLibrary();
  showWindow();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", showWindow);
  app.on("activate", showWindow);
  app.on("before-quit", () => { quitting = true; });
  app.on("will-quit", () => { tray?.destroy(); });
  app.on("window-all-closed", () => app.quit());
  ipcMain.handle("antenna:notify", (event, data) => {
    if (!trustedFrame(event) ||
        !Notification.isSupported() || typeof data?.title !== "string" || typeof data.body !== "string") return false;
    const tag = String(data.tag || "antenna").slice(0, 60);
    notifications.get(tag)?.close();
    const notification = new Notification({title:data.title.slice(0, 100), body:data.body.slice(0, 240), icon});
    notification.on("click", showWindow);
    notification.on("close", () => { if (notifications.get(tag) === notification) notifications.delete(tag); });
    notifications.set(tag, notification);
    notification.show();
    return true;
  });
  for (const [name, run] of Object.entries({
    save:downloads.save,
    read:downloads.read,
    has:downloads.has,
    remove:downloads.remove,
    async open() {
      const error = await shell.openPath(await downloads.openFolder());
      if (error) throw new Error(error);
    },
  })) {
    ipcMain.handle(`antenna:downloads:${name}`, (event, input) => {
      if (!trustedFrame(event)) throw new Error("Download access unavailable");
      return run(input);
    });
  }
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    tray = createTray();
    await createWindow();
  }).catch((error) => {
    console.error(error.message);
    dialog.showErrorBox("Antenna Desktop couldn’t start", `${error.message}\n\nAntenna needs its local web server at ${address.origin}.`);
    app.exit(1);
  });
}
