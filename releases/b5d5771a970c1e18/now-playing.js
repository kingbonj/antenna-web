const node = (id) => document.getElementById(id);
const controls = [
  ["player-art", "cover-art"], ["station-website", "cover-link"], ["player-transport", "cover-controls"],
  ["player-favorite", "cover-actions"], ["player-tools", "cover-actions"], ["toast", "now-playing-cover"],
];

export function nowPlayingCover(player, displayDate) {
  const panel = node("now-playing-cover");
  const trigger = node("expand-player");
  const source = node("cover-source");
  const title = node("cover-title");
  const detail = node("cover-detail");
  const notice = node("cover-notice");
  const artwork = node("player-art");
  const artFrame = node("cover-art");
  const fitArtwork = () => {
    const shortEdge = Math.min(artwork.naturalWidth, artwork.naturalHeight);
    artFrame.classList.toggle("cover-art-compact", shortEdge > 0 && shortEdge < 240);
  };
  artwork.addEventListener("load", fitArtwork);
  const mounts = controls.map(([id, destination]) => {
    const control = node(id);
    return {control, destination:node(destination), parent:control.parentNode, next:control.nextSibling};
  });

  function update() {
    if (!panel.open) return;
    const {track, currentSong, pendingChip, playing} = player;
    const kind = track?.otr ? "otr" : track?.kind || (pendingChip ? "chip" : "");
    panel.dataset.source = kind;
    source.textContent = {radio:"Live radio", otr:"Old Time Radio", episode:"Podcast", chip:"Chipplayer"}[kind] || "";
    source.hidden = !source.textContent;
    const playingTitle = currentSong?.title || track?.title || pendingChip?.track.title || "Nothing playing";
    if (title.textContent !== playingTitle) title.textContent = playingTitle;
    detail.textContent = track ? [
      ...(currentSong ? [currentSong.artist, track.title] : [track.detail]),
      track.episodeNumber > 0 && `Episode ${track.episodeNumber}`, displayDate(track.aired || track.date),
    ].filter(Boolean).join(" · ") : pendingChip?.track.detail || "Pick a station or episode";
    detail.hidden = !detail.textContent;

    const footerStatus = node("track-detail").textContent;
    const songLine = currentSong && [currentSong.artist, currentSong.title].filter(Boolean).join(" · ");
    const live = kind === "radio" && playing && ["Antenna", songLine, track?.detail].includes(footerStatus);
    const changing = footerStatus !== track?.detail && footerStatus !== songLine && footerStatus !== "Antenna";
    const status = pendingChip ? (track ? `Loading ${pendingChip.track.title}…` : "Loading track…") :
      track ? (changing ? footerStatus : live ? "On air" : !playing ? "Paused" : "") : "";
    if (notice.textContent !== status) notice.textContent = status;
    notice.dataset.live = String(live && !pendingChip);
    notice.hidden = !notice.textContent;
  }

  function finishClose() {
    if (!panel.open) return;
    panel.close();
    delete panel.dataset.closing;
    for (const {control, parent, next} of mounts.toReversed()) parent.insertBefore(control, next);
    trigger.setAttribute("aria-expanded", "false");
    trigger.focus({preventScroll:true});
  }

  function collapse(animate = true) {
    if (!panel.open) return;
    if (!animate) return finishClose();
    if (Object.hasOwn(panel.dataset, "closing")) return;
    panel.dataset.closing = "";
    const animation = panel.getAnimations()[0];
    const close = () => { if (panel.hasAttribute("data-closing")) finishClose(); };
    if (animation) void animation.finished.then(close, close);
    else finishClose();
  }

  function expand() {
    if (panel.open) return;
    for (const {control, destination} of mounts) destination.append(control);
    trigger.focus({preventScroll:true});
    panel.showModal();
    trigger.setAttribute("aria-expanded", "true");
    node("cover-scroll").scrollTop = 0;
    fitArtwork();
    update();
  }

  node("player").addEventListener("click", (event) => {
    const control = event.composedPath().find((target) => target instanceof Element && target.matches("button, a, input"));
    if (control && control !== trigger) return;
    expand();
  });
  node("collapse-player").addEventListener("click", () => collapse());
  panel.addEventListener("cancel", (event) => {
    event.preventDefault();
    collapse();
  });
  return {get open() { return panel.open; }, collapse, update};
}
