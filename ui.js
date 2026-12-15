const paths = {
  radio: '<rect x="3" y="8" width="18" height="12" rx="2"/><path d="m5 8 13-5M7 12h5m-5 4h5"/><circle cx="17" cy="14" r="2"/>',
  star: '<path d="m12 3 2.7 5.5 6.1.9-4.4 4.3 1 6-5.4-2.9-5.4 2.9 1-6-4.4-4.3 6.1-.9z"/>',
  podcast: '<circle cx="12" cy="10" r="2"/><path d="M8 16a7 7 0 1 1 8 0m-8 4a11 11 0 1 1 8 0m-4-5v7"/>',
  gramophone: '<path d="M3 17h18v4H3zM5 14h7m1 3v-4a4 4 0 0 1 2-3m0-3c2 0 4-1 6-3v9c-2-2-4-3-6-3zm-9 12h2m9 0h1"/>',
  controller: '<path d="M8 7h8c2.5 0 4.3 2 5 6l.6 3.1c.4 2.1-1.6 3.4-3.1 2.2L15.5 16h-7l-3 2.3c-1.5 1.2-3.5-.1-3.1-2.2L3 13c.7-4 2.5-6 5-6Z"/><path d="M8 10v4m-2-2h4m6-1h.01m2 2h.01"/>',
  signals: '<path d="M4 20a16 16 0 0 0 16-16M4 13a9 9 0 0 0 9-9"/><circle cx="5" cy="5" r="1"/>',
  settings: '<path d="M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-6 2v4"/>',
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4 4"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  tiles: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>',
  picture: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8" cy="9" r="1.5"/><path d="m4 17 5-4 3 2 4-5 4 4"/>',
  history: '<path d="M3 11a9 9 0 1 1 2.3 7M3 5v6h6m3-4v5l3 2"/>',
  fullscreen: '<path d="M9 4H4v5m11-5h5v5m0 6v5h-5m-6 0H4v-5"/>',
  exitFullscreen: '<path d="M4 9h5V4m11 5h-5V4m0 16v-5h5m-11 5v-5H4"/>',
  chevronUp: '<path d="m6 15 6-6 6 6"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>',
  folder: '<path d="M3 7V5h6l2 2h10v12H3z"/>',
  refresh: '<path d="M20 7v5h-5m5 0a8 8 0 1 0-2.4 5.7"/>',
  play: '<path class="filled" d="m8 5 12 7-12 7z"/>',
  pause: '<path class="filled" d="M7 5h3v14H7zm7 0h3v14h-3z"/>',
  previous: '<path d="M5 5v14m14-14L8 12l11 7z"/>',
  next: '<path d="M19 5v14M5 5l11 7-11 7z"/>',
  volume: '<path d="M4 9v6h4l5 4V5L8 9zm12 0a4 4 0 0 1 0 6m2-9a8 8 0 0 1 0 12"/>',
  mute: '<path d="M4 9v6h4l5 4V5L8 9zm12 1 5 5m0-5-5 5"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  sparkles: '<path d="M12 2c0 6 3 9 9 9-6 0-9 3-9 9 0-6-3-9-9-9 6 0 9-3 9-9ZM5 16v6m-3-3h6M20 2v4m-2-2h4"/>',
  close: '<path d="m6 6 12 12m0-12L6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  back: '<path d="M20 12H5m6-6-6 6 6 6"/>',
  remove: '<path d="M4 7h16M9 7V4h6v3m-9 0 1 13h10l1-13m-8 4v5m4-5v5"/>',
  link: '<path d="M13 4h7v7m0-7-9 9m7 1v6H4V6h6"/>',
  bookmark: '<path d="M6 4h12v16l-6-4-6 4z"/>',
};

export function icon(name) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  node.setAttribute("viewBox", "0 0 24 24");
  node.setAttribute("fill", "none");
  node.setAttribute("stroke", "currentColor");
  node.setAttribute("stroke-width", "1.7");
  node.setAttribute("stroke-linecap", "round");
  node.setAttribute("stroke-linejoin", "round");
  node.setAttribute("aria-hidden", "true");
  if (name === "star") node.classList.add("star");
  if (name === "play" || name === "pause") node.classList.add("filled");
  node.innerHTML = paths[name] || "";
  return node;
}

export function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function button(label, run, {symbol, className = "button outlined", title, pressed} = {}) {
  const node = element("button", className);
  node.type = "button";
  if (symbol) node.append(icon(symbol));
  if (label) node.append(element("span", "", label));
  if (title) {
    node.title = title;
    node.setAttribute("aria-label", title);
  }
  if (pressed != null) node.setAttribute("aria-pressed", String(pressed));
  node.addEventListener("click", run);
  return node;
}

export function image(url, fallback, className = "") {
  const node = element("img", className);
  node.alt = "";
  node.decoding = "async";
  node.src = url || fallback;
  if (url && url !== fallback) {
    node.addEventListener("error", () => {
      node.classList.remove("external-art");
      node.src = fallback;
    }, {once: true});
  }
  return node;
}
