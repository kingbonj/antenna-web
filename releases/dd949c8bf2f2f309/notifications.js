export function notificationPermission() {
  if (window.antennaDesktop) return "granted";
  if (!("Notification" in window) || !("serviceWorker" in navigator)) return "unsupported";
  return Notification.permission;
}

export async function requestNotifications() {
  const permission = notificationPermission();
  return permission === "default" ? (await Notification.requestPermission()) === "granted" : permission === "granted";
}

export async function sendNotification(registration, {title, body, tag}) {
  if (notificationPermission() !== "granted") return false;
  if (window.antennaDesktop) return window.antennaDesktop.notify({title, body, tag});
  const worker = await registration;
  if (!worker) return false;
  await worker.showNotification(title, {body, tag, renotify:tag === "now-playing", icon:new URL("./assets/icon-192.png?v=2", location.href).href});
  return true;
}
