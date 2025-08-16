import { WebClient } from "@slack/web-api";
import type winston from "winston";
import fs from "fs";
import os from "os";
import path from "path";
import { vetConversationWithLLM } from "../api/services";

export type CreateTicketFn = (
  summary: string,
  description: string
) => Promise<void>;

interface PollerOptions {
  intervalMinutes?: number;
  intervalSeconds?: number;
  keywords?: string[];
}

interface TrackedThread {
  channel: string;
  rootTs: string;
  filePath: string;
  expiresAtMs: number;
  messages: Array<{ user?: string; text?: string; ts?: string }>;
  highestTs?: string;
}

export function startSlackPoller(
  web: WebClient,
  channels: string[],
  logger: winston.Logger,
  createTicket: CreateTicketFn,
  options: PollerOptions = {}
): void {
  const keywords = (
    options.keywords ??
    (process.env.KEYWORDS ? process.env.KEYWORDS.split(",") : [])
  )
    .map((k) => k.toLowerCase().trim())
    .filter(Boolean);

  const envSeconds = Number(process.env.POLL_INTERVAL_SECONDS ?? NaN);
  const intervalSeconds =
    options.intervalSeconds ?? (envSeconds > 0 ? envSeconds : 5);
  const effectiveIntervalMs = intervalSeconds * 1000;

  const lastProcessedTsByChannel: Record<string, string> = {};
  const trackedThreads = new Map<string, TrackedThread>(); // key: `${channel}:${rootTs}`

  const includesKeyword = (text?: string): boolean => {
    if (!text) return false;
    const lower = text.toLowerCase();
    return keywords.some((k) => lower.includes(k));
  };

  const buildTimelineDescription = (
    items: Array<{ user?: string; text?: string; ts?: string }>
  ): string => {
    return items
      .filter((i) => typeof i?.text === "string")
      .map((i) => {
        const time = i.ts
          ? new Date(Number(i.ts.split(".")[0] ?? i.ts) * 1000).toISOString()
          : "";
        return `- [${time}] ${i.user ?? "unknown"}: ${i.text}`;
      })
      .join("\n");
  };

  const writeThreadToFile = (thread: TrackedThread): void => {
    const header = [
      `Channel: ${thread.channel}`,
      `Root TS: ${thread.rootTs}`,
      `Collected Until: ${new Date(thread.expiresAtMs).toISOString()}`,
      "",
      "Conversation:",
    ].join("\n");
    const body = buildTimelineDescription(thread.messages);
    const content = `${header}\n${body}\n`;
    try {
      fs.writeFileSync(thread.filePath, content, { encoding: "utf-8" });
    } catch (err) {
      logger.error(`Failed writing temp file ${thread.filePath}`, err as any);
    }
  };

  async function finalizeThread(
    key: string,
    thread: TrackedThread
  ): Promise<void> {
    writeThreadToFile(thread);
    logger.info(
      `Conversation window complete for ${key}. Vetting with LLM: ${thread.filePath}`
    );
    try {
      const result = await vetConversationWithLLM(thread.filePath);
      if (result.shouldCreateTicket) {
        await createTicket(result.summary, result.description);
        logger.info(`LLM approved ticket creation for ${key}`);
      } else {
        logger.info(
          `LLM declined ticket creation for ${key}. Rationale: ${result.rationale}`
        );
      }
    } catch (err) {
      logger.error(`LLM vetting failed for ${key}`, err as any);
    }
  }

  async function pollOnce(): Promise<void> {
    const now = Date.now();
    for (const [key, thread] of trackedThreads) {
      if (now >= thread.expiresAtMs) {
        await finalizeThread(key, thread);
        trackedThreads.delete(key);
      }
    }

    for (const channel of channels) {
      try {
        const oldest = lastProcessedTsByChannel[channel];
        const history = await web.conversations.history({
          channel,
          limit: 200,
          ...(oldest ? { oldest } : {}),
        } as any);

        const messages: any[] = (history as any).messages ?? [];
        messages.sort((a, b) => Number(a.ts) - Number(b.ts));

        for (const msg of messages) {
          if (!msg || typeof msg.text !== "string") continue;
          if (
            msg.ts &&
            (!lastProcessedTsByChannel[channel] ||
              Number(msg.ts) > Number(lastProcessedTsByChannel[channel]))
          ) {
            lastProcessedTsByChannel[channel] = msg.ts as string;
          }

          if (includesKeyword(msg.text)) {
            const rootTs = (msg.thread_ts as string) || (msg.ts as string);
            const trackKey = `${channel}:${rootTs}`;
            if (!trackedThreads.has(trackKey)) {
              const filePath = path.join(
                os.tmpdir(),
                `slack_context_${channel}_${rootTs.replace(".", "-")}.txt`
              );
              const expiresAtMs = Date.now() + 2 * 60 * 1000; // 2 minutes (TODO: make this configurable)
              const initial: TrackedThread = {
                channel,
                rootTs,
                filePath,
                expiresAtMs,
                messages: [],
                highestTs: undefined,
              };
              trackedThreads.set(trackKey, initial);
              logger.info(
                `Tracking conversation for ${trackKey} → ${filePath}`
              );
            }
          }
        }

        for (const [key, thread] of trackedThreads) {
          if (!key.startsWith(`${channel}:`)) continue;
          try {
            const repliesResp = await web.conversations.replies({
              channel,
              ts: thread.rootTs,
              limit: 200,
            } as any);
            const threadMessages: any[] = (repliesResp as any).messages ?? [];
            const existingByTs = new Map(
              thread.messages.map((m) => [m.ts ?? Math.random().toString(), m])
            );
            for (const t of threadMessages) {
              const ts = t.ts as string | undefined;
              if (!ts) continue;
              if (!existingByTs.has(ts)) {
                existingByTs.set(ts, { user: t.user, text: t.text, ts });
                if (
                  !thread.highestTs ||
                  Number(ts) > Number(thread.highestTs)
                ) {
                  thread.highestTs = ts;
                }
              }
            }
            thread.messages = Array.from(existingByTs.values()).sort(
              (a, b) => Number(a.ts) - Number(b.ts)
            );
            writeThreadToFile(thread);
          } catch (err) {
            logger.error(`Failed to refresh thread ${key}`, err as any);
          }
        }
      } catch (err) {
        logger.error(`Polling failed for channel ${channel}`, err as any);
      }
    }
  }

  pollOnce()
    .catch((err) => logger.error("Initial poll failed", err))
    .then(() => {
      setInterval(() => {
        pollOnce().catch((err) => logger.error("Scheduled poll failed", err));
      }, effectiveIntervalMs);
    });

  const pollingSeconds =
    effectiveIntervalMs < 60_000
      ? `${Math.round(effectiveIntervalMs / 1000)} second(s)`
      : `${Math.round(effectiveIntervalMs / 1000 / 60)} minute(s)`;
  logger.info(
    `Slack poller started. Interval: ${pollingSeconds}. Keywords: ${keywords.join(
      ", "
    )}`
  );
}
