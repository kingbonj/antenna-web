const features = [
  ["ambient-waves", "Ambient", "tape loops seaside soundscape"],
  ["delta-blues", "Blues", "slide resonator guitar"],
  ["bossa-nova", "Bossa Nova", "jazz Brazilian nylon guitar"],
  ["dub-studio", "Dub Reggae", "Jamaican tape echo mixing"],
  ["folk-session", "Folk", "fiddle acoustic farmhouse"],
  ["gospel-keys", "Gospel", "church organ soul"],
  ["metal-rehearsal", "Metal", "rock amplifier distortion"],
  ["city-pop", "City Pop", "Japanese 1980s cassette city lights"],
  ["techno-drum-machine", "Techno", "electronic drum machine club"],
  ["chamber-music", "Chamber Music", "classical cello strings"],
  ["film-scoring", "Film Scores", "soundtracks cinema film reel"],
  ["record-crates", "Hip-Hop", "hip hop records turntables vinyl DJ"],
  ["tracker-terminal", "Tracker Music", "chiptune computer floppy disk"],
  ["modular-synthesis", "Modular Synthesis", "electronic synth patch cables"],
  ["shortwave-dial", "Shortwave", "radio DX dial receiver"],
  ["field-recording", "Field Recording", "nature audio handheld microphone"],
  ["foley-table", "Radio Foley", "old time radio theatre sound effects"],
  ["cassette-zine", "Cassette Culture", "DIY punk tape zines"],
  ["community-radio", "Community Radio", "broadcast desk studio microphone"],
  ["midnight-aerial", "Midnight Radio", "broadcast aerial tower landscape"],
].map(([id, title, tags]) => ({id, title, tags, src:`./assets/featured/${id}.webp`, preview:`./assets/featured/${id}-preview.webp`}));

const original = [
  ["jazz", "Jazz"], ["ambient", "Ambient Studies"], ["classical", "Classical"],
  ["country", "Country"], ["electronic", "Electronic"], ["hiphop", "Hip-Hop Studio"],
  ["pop", "Pop"], ["rock", "Rock"], ["soul", "Soul"], ["talk", "Talk Radio"],
  ["radio", "Radio Dial"], ["general_vinyl", "Vinyl"], ["general_headphones", "Headphones"],
  ["general_signal", "Signals"], ["general_tower", "Radio Tower"],
  ["chip-featured", "Retro Computer"], ["otr-featured", "Valve Radio"],
  ["podcast-featured", "Podcast Studio"], ["signals-featured", "News Desk"],
].map(([id, title]) => ({id, title, tags:"original", src:`./assets/${id}.webp`, preview:`./assets/${id}.webp`}));

export const bannerArtwork = [...features, ...original];

export function cacheUncontrolledArtwork(picture) {
  if (!window.caches || navigator.serviceWorker?.controller) return;
  const directory = new URL("./assets/featured/", location.href).href;
  picture.addEventListener("load", async () => {
    const url = picture.currentSrc;
    if (!url.startsWith(directory)) return;
    try {
      const cache = await caches.open("antenna-web-featured-artwork-v1");
      if (await cache.match(url)) return;
      const response = await fetch(url, {cache:"force-cache"});
      if (response.ok) await cache.put(url, response);
    } catch {}
  });
}
