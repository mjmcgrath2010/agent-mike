import { WebClient } from "@slack/web-api";
import type winston from "winston";

export type CreateTicketFn = (
  summary: string,
  description: string
) => Promise<void>;

interface PollerOptions {
  intervalMinutes?: number;
  intervalSeconds?: number;
  keywords?: string[];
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

  // Resolve interval preference: seconds first, then minutes, with env fallbacks
  const envSeconds = Number(process.env.POLL_INTERVAL_SECONDS ?? NaN);
  const intervalSeconds =
    options.intervalSeconds ?? (envSeconds > 0 ? envSeconds : 5);
  const effectiveIntervalMs = intervalSeconds * 1000;

  const lastProcessedTsByChannel: Record<string, string> = {};
  const processedThreads = new Set<string>(); // key: `${channel}:${rootTs}`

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

  async function pollOnce(): Promise<void> {
    logger.info(`Polling Slack for ${channels.length} channels`);
    for (const channel of channels) {
      logger.info(`Polling Slack for ${channel}`);

      try {
        const oldest = lastProcessedTsByChannel[channel];
        const history = await web.conversations.history({
          channel,
          limit: 200,
          ...(oldest ? { oldest } : {}),
        } as any);

        const messages: any[] = (history as any).messages ?? [];
        // Sort ascending by timestamp to advance watermark correctly
        messages.sort((a, b) => Number(a.ts) - Number(b.ts));

        logger.info(messages);

        for (const msg of messages) {
          if (!msg || typeof msg.text !== "string") continue;
          // Advance channel watermark
          if (
            msg.ts &&
            (!lastProcessedTsByChannel[channel] ||
              Number(msg.ts) > Number(lastProcessedTsByChannel[channel]))
          ) {
            lastProcessedTsByChannel[channel] = msg.ts as string;
          }

          if (!includesKeyword(msg.text)) continue;

          const rootTs = (msg.thread_ts as string) || (msg.ts as string);
          const dedupeKey = `${channel}:${rootTs}`;
          if (processedThreads.has(dedupeKey)) continue;

          // Gather thread context
          const repliesResp = await web.conversations.replies({
            channel,
            ts: rootTs,
            limit: 100,
          } as any);
          const threadMessages: any[] = (repliesResp as any).messages ?? [msg];

          const permalinkResp = await web.chat.getPermalink({
            channel,
            message_ts: rootTs,
          });
          const permalink = (permalinkResp as any)?.permalink ?? "";

          const timeline = buildTimelineDescription(threadMessages);

          const rootText = (threadMessages[0]?.text as string) || msg.text;
          const summary = (rootText || "Slack issue detected").slice(0, 120);
          const description = [
            `Channel: ${channel}`,
            permalink ? `Permalink: ${permalink}` : undefined,
            "",
            "Conversation:",
            timeline,
          ]
            .filter(Boolean)
            .join("\n");

          try {
            await createTicket(summary, description);
            processedThreads.add(dedupeKey);
            logger.info(`Created Jira ticket for ${dedupeKey}`);
          } catch (err) {
            logger.error(`Failed to create Jira ticket for ${dedupeKey}`, err);
          }
        }
      } catch (err) {
        logger.error(`Polling failed for channel ${channel}`, err);
      }
    }
  }

  // Kick off immediately, then on interval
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
