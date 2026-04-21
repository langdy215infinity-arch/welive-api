import { exec } from "child_process";
import {
  findChannelIdFromChannelName,
  resolveChannelIdFromUrl,
  getLiveVideosFromChannel,
} from "./youtube-api";

/** Run in background; does not block. Call at startup and on a timer to keep yt_dlp current. */
export function upgradeYtDlp(): void {
  exec("python3 -m pip install --upgrade yt_dlp yt-dlp-ejs", (err, stdout, stderr) => {
    if (err) {
      console.warn("yt_dlp upgrade failed:", stderr ?? err.message);
    } else {
      console.log("yt_dlp upgrade check completed");
    }
  });
}

const TWITCH_CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";
const TWITCH_GQL_QUERY = `
query PlaybackAccessToken_Template($channelName: String!, $playerType: String!) {
  streamPlaybackAccessToken(
    channelName: $channelName,
    params: {
      platform: "web",
      playerBackend: "mediaplayer",
      playerType: $playerType
    }
  ) {
    signature
    value
    __typename
  }
}
`;

/** Try Twitch GraphQL API first (no Python). Returns null on failure. */
async function fetchTwitchM3U8FromGraphQL(channel: string): Promise<string | null> {
  try {
    const channelLower = channel.toLowerCase().trim();
    const res = await fetch("https://gql.twitch.tv/gql", {
      method: "POST",
      headers: {
        "Client-ID": TWITCH_CLIENT_ID,
        "Content-Type": "application/json",
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      },
      body: JSON.stringify({
        operationName: "PlaybackAccessToken_Template",
        query: TWITCH_GQL_QUERY,
        variables: { channelName: channelLower, playerType: "site" },
      }),
    });

    if (res.status !== 200) return null;

    const data = (await res.json()) as {
      errors?: unknown[];
      data?: {
        streamPlaybackAccessToken?: {
          signature?: string;
          value?: string;
        };
      };
    };

    if (data.errors != null) return null;

    const tokenData = data.data?.streamPlaybackAccessToken;
    if (!tokenData?.signature || !tokenData?.value) return null;

    const url = new URL(
      `https://usher.ttvnw.net/api/channel/hls/${channelLower}.m3u8`
    );
    url.searchParams.set("sig", tokenData.signature);
    url.searchParams.set("token", tokenData.value);
    url.searchParams.set("allow_source", "true");
    url.searchParams.set("allow_audio_only", "true");
    url.searchParams.set("player_type", "site");

    return url.toString();
  } catch {
    return null;
  }
}

export async function getTwitchM3U8(channel: string): Promise<string> {
  const graphqlUrl = await fetchTwitchM3U8FromGraphQL(channel);
  if (graphqlUrl) {
    console.log("[getTwitchM3U8] source: graphql");
    return graphqlUrl;
  }

  console.log("[getTwitchM3U8] graphql failed, trying yt-dlp");
  return new Promise<string>((resolve, reject) => {
    exec(
      `python3 -m yt_dlp -g https://twitch.tv/${channel}`,
      (err, stdout, stderr) => {
        if (err) {
          console.error(stderr);
          return reject(err);
        }
        resolve(stdout.trim());
      },
    );
  });
}

function countKeywordMatches(title: string, keywordsList: string[]): number {
  const lowerTitle = title.toLowerCase();
  return keywordsList.filter((kw) =>
    lowerTitle.includes(kw.trim().toLowerCase()),
  ).length;
}

export { findChannelIdFromChannelName } from "./youtube-api";

export type VideoIdResult =
  | { videoId: string; reason: "single_live" | "keyword_match" }
  | { videoId: null; reason: "channel_not_found" | "no_live_streams" | "multiple_live_no_keywords" | "no_keyword_match" };

export async function getVideoIdFromUrlWithKeywords(
  url: string,
  keywords?: string,
): Promise<VideoIdResult> {
  const channelId = await resolveChannelIdFromUrl(url);
  if (!channelId) {
    console.log("[getVideoId] result: null (channel not found)");
    return { videoId: null, reason: "channel_not_found" };
  }

  const { videos: allLiveVideoIds, source } = await getLiveVideosFromChannel(channelId);
  console.log("[getVideoId] live list", { url, source, count: allLiveVideoIds.length, videos: allLiveVideoIds });

  if (allLiveVideoIds.length === 0) {
    console.log("[getVideoId] result: null (no live)", { source });
    return { videoId: null, reason: "no_live_streams" };
  }
  if (allLiveVideoIds.length === 1) {
    const videoId = allLiveVideoIds[0]?.videoId ?? null;
    console.log("[getVideoId] result: single live", { videoId, source });
    return videoId ? { videoId, reason: "single_live" } : { videoId: null, reason: "no_live_streams" };
  }
  const keywordsList: string[] = (keywords ?? "")
    .split(",")
    .map((k) => k.trim())
    .filter((k): k is string => k.length > 0);
  if (keywordsList.length === 0) {
    console.log("[getVideoId] result: null (multiple live, no keywords)", {
      source,
      count: allLiveVideoIds.length,
      titles: allLiveVideoIds.map((v) => v.title),
    });
    return { videoId: null, reason: "multiple_live_no_keywords" };
  }
  let best = allLiveVideoIds[0]!;
  let bestCount = countKeywordMatches(best.title ?? "", keywordsList);
  for (let i = 1; i < allLiveVideoIds.length; i++) {
    const video = allLiveVideoIds[i]!;
    const count = countKeywordMatches(video.title ?? "", keywordsList);
    if (count > bestCount) {
      best = video;
      bestCount = count;
    }
  }
  if (bestCount === 0) {
    console.log("[getVideoId] result: null (no keyword match)", {
      source,
      keywords: keywordsList,
      titles: allLiveVideoIds.map((v) => v.title),
    });
    return { videoId: null, reason: "no_keyword_match" };
  }
  console.log("[getVideoId] result: best match by keywords", { videoId: best.videoId, title: best.title, matchCount: bestCount, source });
  return { videoId: best.videoId, reason: "keyword_match" };
}

export async function getAllLiveVideoIdsFromUrls(
  url: string,
): Promise<{ videoId: string; title: string }[]> {
  const channelId = await resolveChannelIdFromUrl(url);
  if (!channelId) {
    console.log("[getAllLive] no channelId for url", { url });
    return [];
  }
  const { videos } = await getLiveVideosFromChannel(channelId);
  return videos;
}

function getYtDlpProxyArgs(): string {
  const proxy = process.env.YT_DLP_PROXY?.trim();
  return proxy ? `--proxy "${proxy}"` : "";
}

export async function getM3u8FromUrl(url: string): Promise<string> {
  const proxyArgs = getYtDlpProxyArgs();
  const cmd = `yt-dlp ${proxyArgs} -g "${url}"`.replace(/\s+/g, " ").trim();
  return new Promise<string>((resolve, reject) => {
    exec(cmd, (err, stdout, stderr) => {
      if (err) {
        console.error(stderr);
        return reject(err);
      }
      console.log("[getM3u8FromUrl] stdout", stdout);
      resolve(stdout.trim());
    });
  });
}