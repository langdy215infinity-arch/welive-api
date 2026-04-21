import cors from "cors";
import dotenv from "dotenv";
import express, { Request, Response } from "express";
import {
  getTwitchM3U8,
  getVideoIdFromUrlWithKeywords,
  findChannelIdFromChannelName,
  upgradeYtDlp,
  getM3u8FromUrl,
} from "./lib/util";
import { getVideoLiveBroadcastStatus } from "./lib/youtube-api";

dotenv.config();

const YT_DLP_UPGRADE_INTERVAL_MS = 12 * 60 * 60 * 1000;

const app = express();
const PORT = process.env.PORT ? parseInt(process.env.PORT) : 3001;

//allow origin list from .env
const allowedOrigins = process.env.ALLOWED_ORIGINS?.split(",");
app.use(
  cors({
    origin: allowedOrigins,
  }),
);
app.use(express.json());
app.get("/api/twitch/:channel", async (req: Request, res: Response) => {
  const channel = req.params.channel as string;
  if (!channel) {
    return res.status(400).json({ error: "Channel parameter is required" });
  }

  try {
    const m3u8Url = await getTwitchM3U8(channel);
    res.json({ m3u8: m3u8Url });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch Twitch stream" });
  }
});

app.get("/api/youtube/channel-id", async (req: Request, res: Response) => {
  const { channelName } = req.query;
  if (!channelName || typeof channelName !== "string") {
    return res.status(400).json({ error: "Channel name parameter is required" });
  }
  try {
    const channelId = await findChannelIdFromChannelName(channelName as string);
    if (channelId === null) {
      return res.status(404).json({ error: "Channel not found" });
    }
    res.json({ channelId });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch YouTube channel ID" });
  }
});

const YOUTUBE_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

app.get("/api/youtube/live-status", async (req: Request, res: Response) => {
  const { videoId } = req.query;
  if (!videoId || typeof videoId !== "string") {
    return res.status(400).json({ error: "videoId query parameter is required" });
  }
  const trimmed = videoId.trim();
  if (!YOUTUBE_VIDEO_ID_RE.test(trimmed)) {
    return res.status(400).json({ error: "Invalid videoId format" });
  }
  try {
    const status = await getVideoLiveBroadcastStatus(trimmed);
    if (status === null) {
      return res.status(404).json({ error: "Video not found" });
    }
    res.json({
      videoId: trimmed,
      liveBroadcastContent: status.liveBroadcastContent,
      isLive: status.liveBroadcastContent === "live",
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to check live status" });
  }
});

app.get("/api/youtube/video-id", async (req: Request, res: Response) => {
  const { url, keywords } = req.query;
  if (!url || typeof url !== "string") {
    return res.status(400).json({ error: "URL parameter is required" });
  }
  try {
    const result = await getVideoIdFromUrlWithKeywords(url, keywords as string);
    if (result.videoId) {
      res.json({ videoId: result.videoId });
    } else {
      res.json({ videoId: null, reason: result.reason });
    }
  } catch (err: unknown) {
    res.status(404).json({ error: (err as Error).message });
  }
});
app.get("/api/youtube/m3u8", async (req: Request, res: Response) => {
  const { url, keywords } = req.query;
  if (!url || typeof url !== "string") {
    return res.status(400).json({ error: "URL parameter is required" });
  }
  try {
    const result = await getVideoIdFromUrlWithKeywords(url, keywords as string);
    if (result.videoId) {
      const m3u8Url = await getM3u8FromUrl(`https://www.youtube.com/watch?v=${result.videoId}`);
      res.json({ m3u8: m3u8Url });
    } else {
      res.json({ videoId: null, reason: result.reason });
    }
  } catch (err: unknown) {
    res.status(404).json({ error: (err as Error).message });
  }
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  upgradeYtDlp();
  setInterval(upgradeYtDlp, YT_DLP_UPGRADE_INTERVAL_MS);
});
