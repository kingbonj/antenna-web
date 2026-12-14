import {safeUrl} from "./sources.js?v=11";

export const chatGptHome = "https://chatgpt.com/";

export function chatConversationUrl(value) {
  const address = safeUrl(value);
  if (!address) return "";
  const url = new URL(address);
  if (url.origin !== "https://chatgpt.com" || !/^\/(?:g\/[\w-]+\/)?(?:c|uc)\/[\w-]{1,128}\/?$/.test(url.pathname)) return "";
  return url.origin + url.pathname;
}

function shortText(value, limit = 240) {
  const text = String(value ?? "").trim().replace(/\s+/g, " ");
  let count = 0;
  let end = 0;
  for (const character of text) {
    if (count++ === limit) break;
    end += character.length;
  }
  const excerpt = text.slice(0, end);
  return excerpt.length < text.length ? `${excerpt.trimEnd()}…` : excerpt;
}

const verifiedReading = "Include direct links to reliable sources where possible. Say what you couldn’t verify and avoid guessing.";
const musicRecommendations = "Recommend three similar tracks, each with a short reason and a listening link where possible.";
const credentialParameter = /^(?:_?token|access[-_]?token|auth(?:[-_]?token)?|api[-_]?key|password|credential|signature|sig|x-amz-.+|x-goog-.+)$/i;

function publisherLink(value) {
  const address = safeUrl(value);
  if (!address) return "";
  const url = new URL(address);
  return [...url.searchParams.keys()].some((key) => credentialParameter.test(key)) ? "" : address;
}

export function chatExcerpt(text) {
  return shortText(text, 320);
}

export function chatPrompt(item, {song, game, duration} = {}) {
  const title = shortText(item?.title);
  if (!title) return "";
  const excerpt = chatExcerpt(item.text || item.chatExcerpt);
  const date = shortText(item.aired || item.date, 90);
  const seconds = Number.isFinite(duration) && duration > 0 ? duration : item.seconds;
  const minutes = Number.isFinite(seconds) && seconds > 0 ? `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s` : "";
  const link = publisherLink(item.link);
  const feedHost = item.url && safeUrl(item.url) ? new URL(item.url).hostname : "";
  let request;
  let facts;

  switch (item.kind) {
    case "article":
      request = [
        `${link ? "Read the linked article" : "Use the supplied RSS context"} and briefly summarise its main points. Explain why they matter and flag any gaps in the evidence. Give a short, reasoned opinion clearly labelled as your assessment.`,
        "Suggest two or three credible sources for further reading on the topic, with direct links and a short note on each. If you can’t access the article, say so and base your summary on the RSS excerpt when available. Flag what the excerpt leaves unclear and avoid guessing what the full article says.",
      ];
      facts = {"Article title":title, "Publisher":shortText(item.publisher), "Article URL":link, "RSS excerpt":excerpt};
      break;
    case "feed":
      request = ["Briefly describe this RSS feed or publisher, its usual topics and audience. Recommend three similar feeds or publications and explain why.", verifiedReading];
      facts = {"Feed":title, "Topic":shortText(item.topic || item.detail), "Publisher URL":publisherLink(item.site), "Feed host":feedHost};
      break;
    case "podcast":
      request = ["Give a brief overview of this podcast, its hosts, themes and format. Suggest a good episode to start with and recommend three similar podcasts.", verifiedReading];
      facts = {"Podcast":title, "Creator":shortText(item.detail), "Publisher URL":publisherLink(item.site), "Feed host":feedHost};
      break;
    case "episode":
      request = item.otr ? [
        "Briefly summarise the Old Time Radio programme, then give a short synopsis of this specific episode. Give its broadcast date and cast if you can verify them. Recommend two related episodes or programmes.",
        "Use reliable episode guides or the archive listing. If the specific episode can’t be verified, give the programme context and say which episode details are unknown.", verifiedReading,
      ] : [
        "Give a brief overview of this podcast episode and its main topics. Identify guests if you can verify them, then suggest two related episodes.",
        "Use the episode page, transcript or show notes where available. If only the supplied excerpt is available, say so and use it as your basis.", verifiedReading,
      ];
      facts = item.otr ? {"Programme":shortText(item.detail), "Episode":title, "Episode number":item.episodeNumber,
        "Air date from catalogue":date, "Recording title":shortText(item.tags), "Duration":minutes,
        "Archive listing":safeUrl(item.programmeLink) || link, "Archive recording":safeUrl(item.url)} :
        {"Podcast":shortText(item.publisher || item.detail), "Episode":title, "Published":date, "Duration":minutes,
          "Episode URL":link, "Show notes excerpt":excerpt};
      break;
    case "otr":
      request = ["Summarise this Old Time Radio programme or archival collection. Describe its era, format, premise and key cast where known. Suggest a representative episode and two related programmes.", verifiedReading];
      facts = {"Programme":title, "Catalogue details":shortText(item.detail), "Archive listing":safeUrl(item.url)};
      break;
    case "chip":
      request = ["Give a brief overview of this chiptune. Identify its composer or arranger, game or release, platform, format and musical style when verifiable. Distinguish an original soundtrack track from a cover or arrangement when possible.", musicRecommendations, verifiedReading];
      facts = {"Chiptune":title, "Game":shortText(game), "Catalogue details":shortText(item.detail),
        "Catalogue file path":shortText(item.cataloguePath, 420), "Duration":minutes, "Source URL":link};
      break;
    case "chip-game":
      request = ["Give a brief overview of this game soundtrack, including its composers, style and notable tracks where verifiable. Recommend three similar game soundtracks with listening links.", verifiedReading];
      facts = {"Game soundtrack":title, "Platform or edition":shortText(item.detail), "Catalogue folder":shortText(item.cataloguePath, 420), "Source URL":link};
      break;
    case "radio":
      request = song?.title ? [
        "Identify this song from the live radio metadata. Give a brief overview of the song and artist, including the release, year and style where verifiable.", musicRecommendations, verifiedReading,
      ] : ["Briefly describe this radio station, including its format, music or programming and where it broadcasts from. Recommend three stations with similar programming and link to their websites.", verifiedReading];
      facts = {"Song":shortText(song?.title), "Artist":shortText(song?.artist), "Station":title, "Country":shortText(item.country),
        "Language":shortText(item.language), "Genres":shortText(item.tags, 320), "Station details":shortText(item.detail), "Station website":publisherLink(item.site)};
      break;
    default: return "";
  }

  const context = Object.entries(facts).filter(([, value]) => value != null && value !== "")
    .map(([label, value]) => `${label}: ${typeof value === "string" && !/^https?:\/\//.test(value) ? JSON.stringify(value) : value}`);
  return [...request, context.join("\n\n")].join("\n\n");
}
