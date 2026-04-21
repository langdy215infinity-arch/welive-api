import { exec } from "child_process";
import fs from "fs";
import path from "path";

const BASE = "https://www.googleapis.com/youtube/v3";

function execYtDlp(cmd: string): Promise<{ stdout: string; success: boolean }> {
  return new Promise((resolve) => {
    exec(cmd, { maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        if (stderr) console.warn("yt-dlp stderr:", stderr.slice(0, 200));
        resolve({ stdout: stdout ?? "", success: false });
      } else {
        resolve({ stdout: stdout ?? "", success: true });
      }
    });
  });
}

const CACHE_PATH = path.join(process.cwd(), "data", "channel-id-cache.json");
const channelIdCache = new Map<string, string>();

function loadChannelIdCache(): void {
  try {
    const raw = fs.readFileSync(CACHE_PATH, "utf8");
    const data = JSON.parse(raw) as Record<string, string>;
    if (data && typeof data === "object") {
      for (const [k, v] of Object.entries(data)) {
        if (typeof k === "string" && typeof v === "string") {
          channelIdCache.set(k, v);
        }
      }
    }
  } catch {
    /* file missing or invalid - start with empty cache */
  }
}

function saveChannelIdCache(): void {
  try {
    const dir = path.dirname(CACHE_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const data = Object.fromEntries(channelIdCache);
    fs.writeFileSync(CACHE_PATH, JSON.stringify(data, null, 2), "utf8");
  } catch (err) {
    console.warn("Failed to save channel ID cache:", (err as Error).message);
  }
}

loadChannelIdCache();

function getApiKey(): string {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) throw new Error("YOUTUBE_API_KEY is required");
  return key;
}

async function apiGet(path: string, params: Record<string, string>): Promise<unknown> {
  const key = getApiKey();
  const url = new URL(BASE + path);
  url.searchParams.set("key", key);
  for (const [k, v] of Object.entries(params)) {
    if (v) url.searchParams.set(k, v);
  }
  const res = await fetch(url.toString());
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`YouTube API ${res.status}: ${body}`);
  }
  return res.json() as Promise<unknown>;
}

async function tryGetChannelIdViaYtDlp(url: string): Promise<string | null> {
  const escaped = url.replace(/"/g, '\\"');
  const { stdout, success } = await execYtDlp(
    `python3 -m yt_dlp -j --flat-playlist --playlist-end 1 "${escaped}"`
  );
  if (!success || !stdout.trim()) {
    console.log("[yt-dlp] channel-id: failed", { url });
    return null;
  }
  try {
    const first = stdout.trim().split("\n")[0];
    if (!first) return null;
    const obj = JSON.parse(first) as { playlist_channel_id?: string };
    const id = obj?.playlist_channel_id;
    const result = typeof id === "string" ? id : null;
    console.log("[yt-dlp] channel-id:", { url, result });
    return result;
  } catch {
    console.log("[yt-dlp] channel-id: parse error", { url });
    return null;
  }
}

async function tryGetLiveVideosViaYtDlp(channelId: string): Promise<{ videoId: string; title: string }[] | null> {
  const url = `https://www.youtube.com/channel/${channelId}/streams`;
  const { stdout, success } = await execYtDlp(
    `python3 -m yt_dlp -j --flat-playlist --playlist-end 25 "${url}"`
  );
  if (!success || !stdout.trim()) {
    console.log("[yt-dlp] live-list: failed", { channelId });
    return null;
  }
  const out: { videoId: string; title: string }[] = [];
  for (const line of stdout.trim().split("\n")) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line) as {
        id?: string;
        title?: string;
        is_live?: boolean;
        live_status?: string;
      };
      const id = obj?.id;
      const isLive = obj?.is_live === true || obj?.live_status === "is_live";
      if (id && isLive && typeof obj?.title === "string") {
        out.push({ videoId: id, title: obj.title });
      }
    } catch {
      /* skip invalid line */
    }
  }
  console.log("[yt-dlp] live-list:", { channelId, count: out.length, videos: out });
  return out;
}

export async function findChannelIdFromChannelName(channelName: string): Promise<string | null> {
  const normalized = channelName.trim().toLowerCase();
  const cached = channelIdCache.get(normalized);
  if (cached) {
    console.log("[findChannelId] source: cache hit", { channelName, channelId: cached });
    return cached;
  }

  const handle = normalized.startsWith("@") ? normalized.slice(1) : normalized;

  console.log("[findChannelId] trying yt-dlp", { channelName });
  let ytDlpId = await tryGetChannelIdViaYtDlp(`https://www.youtube.com/@${handle}/videos`);
  if (!ytDlpId) {
    ytDlpId = await tryGetChannelIdViaYtDlp(`https://www.youtube.com/c/${handle}/videos`);
  }
  if (ytDlpId) {
    channelIdCache.set(normalized, ytDlpId);
    channelIdCache.set("@" + handle, ytDlpId);
    saveChannelIdCache();
    console.log("[findChannelId] source: yt-dlp ok, cached", { channelName, channelId: ytDlpId });
    return ytDlpId;
  }

  console.log("[findChannelId] trying youtube-api forHandle", { channelName });
  const channelsList = (path: string, params: Record<string, string>) =>
    apiGet(path, { part: "id", ...params }) as Promise<{ items?: { id: string }[] }>;

  const channelsForHandle = await channelsList("/channels", { forHandle: handle });
  const handleItem = channelsForHandle.items?.[0];
  if (handleItem?.id) {
    const id = handleItem.id;
    channelIdCache.set(normalized, id);
    channelIdCache.set("@" + handle, id);
    saveChannelIdCache();
    console.log("[findChannelId] source: youtube-api (forHandle) ok, cached", { channelName, channelId: id });
    return id;
  }

  console.log("[findChannelId] trying youtube-api forUsername", { channelName });
  const channelsForUsername = await channelsList("/channels", { forUsername: handle });
  const usernameItem = channelsForUsername.items?.[0];
  if (usernameItem?.id) {
    const id = usernameItem.id;
    channelIdCache.set(normalized, id);
    saveChannelIdCache();
    console.log("[findChannelId] source: youtube-api (forUsername) ok, cached", { channelName, channelId: id });
    return id;
  }

  // console.log("[findChannelId] trying youtube-api search (exact match)", { channelName });
  // const searchRes = (await apiGet("/search", {
  //   part: "snippet",
  //   q: channelName,
  //   type: "channel",
  //   maxResults: "5",
  // })) as { items?: { id?: { channelId?: string }; snippet?: { title?: string } }[] };

  // if (searchRes.items?.length) {
  //   const channelNameTrimmed = channelName.trim().toLowerCase();
  //   for (const item of searchRes.items) {
  //     const id = item.id?.channelId;
  //     const title = (item.snippet?.title ?? "").trim().toLowerCase();
  //     if (id && title === channelNameTrimmed) {
  //       channelIdCache.set(normalized, id);
  //       saveChannelIdCache();
  //       console.log("[findChannelId] source: youtube-api (search) ok, cached", { channelName, channelId: id });
  //       return id;
  //     }
  //   }
  // }

  console.log("[findChannelId] not found", { channelName });
  return null;
}

export function extractChannelIdFromUrl(
  url: string
): { channelId?: string; handle?: string; customName?: string } {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "");
    if (!host.includes("youtube.com")) return {};
    const m = u.pathname.match(/^\/channel\/([a-zA-Z0-9_-]+)/);
    if (m?.[1]) return { channelId: m[1] };
    const h = u.pathname.match(/^\/@([^/]+)/);
    if (h?.[1]) return { handle: h[1] };
    const c = u.pathname.match(/^\/c\/([^/]+)/);
    if (c?.[1]) return { customName: c[1] };
  } catch {
    /* invalid url */
  }
  return {};
}

export async function resolveChannelIdFromUrl(url: string): Promise<string | null> {
  const parsed = extractChannelIdFromUrl(url);
  const { channelId, handle, customName } = parsed;
  console.log("[resolveChannelId] parsed", { url, ...parsed });
  if (channelId) {
    console.log("[resolveChannelId] from URL", { channelId });
    return channelId;
  }
  if (handle) return findChannelIdFromChannelName("@" + handle);
  if (customName) return findChannelIdFromChannelName(customName);
  console.log("[resolveChannelId] no handle/customName", { url });
  return null;
}

const LIVE_VIDEO_CACHE_TTL_API_MS =
  (parseInt(process.env.LIVE_VIDEO_CACHE_TTL_API_SEC ?? "180", 10) || 180) * 1000;
const liveVideoListCache = new Map<
  string,
  { videos: LiveVideo[]; fetchedAt: number }
>();

export interface LiveVideo {
  videoId: string;
  title: string;
}

export type LiveVideoSource = "yt-dlp" | "youtube-api";

export async function getLiveVideosFromChannel(
  channelId: string
): Promise<{ videos: LiveVideo[]; source: LiveVideoSource }> {
  console.log("[getLiveVideos] trying yt-dlp", { channelId });
  const ytDlpVideos = await tryGetLiveVideosViaYtDlp(channelId);
  if (ytDlpVideos !== null) {
    console.log("[getLiveVideos] source: yt-dlp ok (no cache)", { channelId, count: ytDlpVideos.length });
    return { videos: ytDlpVideos, source: "yt-dlp" };
  }

  const cached = liveVideoListCache.get(channelId);
  if (cached && Date.now() - cached.fetchedAt < LIVE_VIDEO_CACHE_TTL_API_MS) {
    console.log("[getLiveVideos] source: youtube-api (cache hit)", { channelId, count: cached.videos.length });
    return { videos: cached.videos, source: "youtube-api" };
  }

  console.log("[getLiveVideos] yt-dlp failed, trying youtube-api", { channelId });
  const res = (await apiGet("/search", {
    part: "snippet",
    channelId,
    type: "video",
    eventType: "live",
    maxResults: "50",
  })) as {
    items?: {
      id?: { videoId?: string };
      snippet?: { title?: string; liveBroadcastContent?: string };
    }[];
  };

  if (!res.items) return { videos: [], source: "youtube-api" as const };

  const out: LiveVideo[] = [];
  for (const item of res.items) {
    const videoId = item.id?.videoId;
    const title = item.snippet?.title ?? "";
    const live = item.snippet?.liveBroadcastContent;
    if (videoId && live === "live") {
      out.push({ videoId, title });
    }
  }
  liveVideoListCache.set(channelId, { videos: out, fetchedAt: Date.now() });
  console.log("[getLiveVideos] source: youtube-api ok, cached 3min", { channelId, count: out.length, videos: out });
  return { videos: out, source: "youtube-api" };
}

export type LiveBroadcastContent = "live" | "upcoming" | "none";

/** Uses Data API `videos.list`; returns null if the id is unknown or has no snippet. */
export async function getVideoLiveBroadcastStatus(
  videoId: string
): Promise<{ liveBroadcastContent: LiveBroadcastContent } | null> {
  const res = (await apiGet("/videos", {
    part: "snippet",
    id: videoId,
  })) as {
    items?: { snippet?: { liveBroadcastContent?: string } }[];
  };
  const item = res.items?.[0];
  if (!item?.snippet) return null;
  const raw = item.snippet.liveBroadcastContent;
  const liveBroadcastContent: LiveBroadcastContent =
    raw === "live" || raw === "upcoming" || raw === "none" ? raw : "none";
  return { liveBroadcastContent };
}
