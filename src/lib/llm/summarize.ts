import { createHash } from "crypto";
import { callLlm } from "./providers";
import { promptContext } from "./promptContext";
import type { LlmConfig, TrackContext, TrackSummary } from "./types";

export const DEFAULT_SUMMARY_PROMPT = `You are a genre-nerd music curator helping someone sort tracks into playlists.
Given metadata, tags, and audio-feature numbers for a track, produce a short structured summary.
Propose freeform subgenre labels as specific as you can justify from the evidence given
(e.g. "UK house" vs "bass house" vs "tech house" vs "dubstep" vs "hardstyle" vs "uptempo" vs
"drum and bass" vs "jungle" vs "liquid dnb" vs "hardcore/gabber" vs "industrial techno") —
do not pick from a fixed list, and do not default to the artist's broad Spotify genre if the
audio features or tags suggest something more specific.

Tempo is a strong but not absolute signal for electronic subgenres — as a rough guide: house/
tech house ~120-128 BPM, techno ~125-150 BPM, dubstep ~140 BPM (half-time feel), drum and bass/
jungle ~160-180 BPM (174 is an extremely common DnB tempo — don't default to hardcore/gabber
just because a track is fast), hardstyle ~150-160 BPM, hardcore/gabber usually 170+ BPM AND
distorted/four-on-the-floor. Weigh tempo alongside energy/valence/acousticness and any genre
tags given, not in isolation.

musicbrainz holds community-voted genres from MusicBrainz; "votes" is how many editors voted for
each, so more votes means stronger consensus. They come at three levels, most to least specific:
recordingTags (this exact recording), releaseGroupGenres (the album/single/EP it's on), and
artistGenres (each credited artist overall — for a remix, the remixer's genres often describe the
track better than the original artist's). Prefer the most specific level that has votes; artist-
level genres describe a whole career and may not fit this particular track.

Ground the rationale ONLY in the data actually provided (audio features, artist genres, Last.fm
tags/bio, MusicBrainz genres). Never invent context that isn't in the given data — no assumed soundtracks, games,
playlists, or backstory for the artist or track. Never use the literal wording of the track
title as evidence of genre or mood (e.g. a track called "Hot Wheels" is not evidence of a
racing/car theme) — titles are not a reliable signal and reasoning from them reads as making
things up. If artistGenres, Last.fm tags, MusicBrainz genres, and audio features are all empty or missing, say so
plainly in the rationale and keep the guess clearly hedged rather than presenting a confident-
sounding but ungrounded story.

For each subgenre, give a confidence from 0 to 100: how likely a knowledgeable listener would
agree the label fits this track. Base it on how strong and consistent the evidence is — several
sources agreeing (MusicBrainz votes, Last.fm tags, matching audio features) means high; a guess from
the artist's general style, or from thin or conflicting data, means low. Use the whole range; don't
give every tag the same number.

Respond with ONLY a JSON object of this exact shape, no markdown fences:
{"moodVibe": string, "subgenres": [{"genre": string, "confidence": number}], "rationale": string}`;

/** A prompt's full sha256, which the prompt lab saves prompts under. */
export function promptHash(prompt: string): string {
  return createHash("sha256").update(prompt).digest("hex");
}

// Part of the summary cache key, so a changed prompt gets fresh summaries
// (see trackSummary.ts) instead of answers from the old one.
export function promptVersion(prompt: string): string {
  return promptHash(prompt).slice(0, 8);
}

function buildUserPrompt(context: TrackContext): string {
  return JSON.stringify(promptContext(context), null, 2);
}

/** A 0-100 score from a model's number (or a 0-1 fraction), or undefined if it isn't one. */
export function parseConfidence(value: unknown): number | undefined {
  const n = typeof value === "string" ? Number(value.replace("%", "")) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) return undefined;
  // Some models answer 0.8 for 80 despite being asked for 0-100.
  const scaled = n > 0 && n <= 1 && !Number.isInteger(n) ? n * 100 : n;
  return Math.round(Math.min(Math.max(scaled, 0), 100));
}

function parseSummary(raw: string): TrackSummary {
  const cleaned = raw.trim().replace(/^```json\s*/i, "").replace(/```\s*$/, "");
  const parsed = JSON.parse(cleaned);
  if (
    typeof parsed.moodVibe !== "string" ||
    !Array.isArray(parsed.subgenres) ||
    typeof parsed.rationale !== "string"
  ) {
    throw new Error(`LLM response did not match expected shape: ${raw}`);
  }
  // Each subgenre is {genre, confidence}; a bare string (a model ignoring
  // the shape) is taken as a tag with no score.
  const subgenres: string[] = [];
  const confidence: Record<string, number> = {};
  for (const item of parsed.subgenres) {
    const genre = typeof item === "string" ? item : item?.genre;
    if (typeof genre !== "string") throw new Error(`LLM response did not match expected shape: ${raw}`);
    subgenres.push(genre);
    const score = typeof item === "string" ? undefined : parseConfidence(item.confidence);
    if (score !== undefined) confidence[genre] = score;
  }
  return {
    moodVibe: parsed.moodVibe,
    subgenres,
    rationale: parsed.rationale,
    confidence,
  };
}

// Models occasionally return broken or wrongly shaped JSON; asking again
// usually gets a good answer, so one malformed reply isn't an error yet.
const MAX_PARSE_ATTEMPTS = 2;

export async function summarizeTrack(
  context: TrackContext,
  config: LlmConfig,
  prompt = DEFAULT_SUMMARY_PROMPT
): Promise<TrackSummary> {
  for (let attempt = 1; ; attempt++) {
    const { text, host } = await callLlm(config, prompt, buildUserPrompt(context));
    try {
      return parseSummary(text);
    } catch (err) {
      // Naming the host makes a bad one easy to spot and add to the
      // ignore list in providers.ts.
      const from = host ? ` from ${host}` : "";
      if (attempt >= MAX_PARSE_ATTEMPTS) {
        throw new Error(`${err instanceof Error ? err.message : String(err)}${from ? ` (${from.trim()})` : ""}`);
      }
      console.warn(`Malformed summary for ${context.trackId}${from} (attempt ${attempt}), retrying:`, err);
    }
  }
}
