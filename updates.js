const catalogueFiles = ["stations", "podcasts", "feeds"];
const catalogueCache = "antenna-web-catalogue-v1";
const catalogueKey = "./data/catalogue-snapshot";

export async function readCatalogue(fresh = false, onDirectory) {
  const results = await Promise.allSettled(catalogueFiles.map(async (name) => {
    const response = await fetch(`./data/${name}.json${fresh ? "?refresh" : ""}`,
      {cache:fresh ? "no-store" : "default", signal:AbortSignal.timeout(12000)});
    if (!response.ok) throw new Error(`Couldn’t load ${name}`);
    const rows = await response.json();
    if (!Array.isArray(rows) || !rows.every((row) => row && typeof row === "object" && !Array.isArray(row))) {
      throw new Error(`Invalid ${name} directory`);
    }
    onDirectory?.(name, rows);
    return rows;
  }));
  return Object.fromEntries(results.map((result, index) => {
    if (fresh && result.status === "rejected") throw result.reason;
    if (result.status === "rejected") onDirectory?.(catalogueFiles[index], null);
    return [catalogueFiles[index], result.value || []];
  }));
}

export async function catalogueHash(snapshot) {
  const buffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(snapshot)));
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function storedCatalogue() {
  const response = await caches.match(catalogueKey, {cacheName:catalogueCache});
  if (!response) return null;
  return (await response.json()).snapshot;
}

export async function storeCatalogue(snapshot) {
  const cache = await caches.open(catalogueCache);
  await cache.put(catalogueKey, new Response(JSON.stringify({snapshot}), {
    headers:{"Content-Type":"application/json"},
  }));
}

function waitForActivation(worker) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error("App update timed out")), 25000);
    function finish(error) {
      clearTimeout(timeout);
      worker.removeEventListener("statechange", check);
      if (error) reject(error);
      else resolve();
    }
    function check() {
      if (worker.state === "activated") finish();
      if (worker.state === "redundant") finish(new Error("App update did not install"));
    }
    worker.addEventListener("statechange", check);
    check();
  });
}

export async function checkAppBuild(registration) {
  await registration.update();
  const worker = registration.installing || registration.waiting || registration.active;
  if (!worker) throw new Error("App update service unavailable");
  await waitForActivation(worker);
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timeout = setTimeout(() => {
      channel.port1.close();
      reject(new Error("App update service did not respond"));
    }, 3000);
    channel.port1.onmessage = ({data}) => {
      clearTimeout(timeout);
      channel.port1.close();
      if (typeof data === "string" && /^\d+$/.test(data)) resolve(data);
      else reject(new Error("App build unavailable"));
    };
    worker.postMessage("app-build", [channel.port2]);
  });
}
