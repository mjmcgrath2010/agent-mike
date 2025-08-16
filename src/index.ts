import "./api/index";

import { WebClient } from "@slack/web-api";
import dotenv from "dotenv";
import JiraClient, { IssueObject } from "jira-client";
import winston from "winston";
import morgan from "morgan";
import { startSlackPoller } from "./jobs/slackPoller";

dotenv.config();

// Channels to monitor (configured via environment variables)
const channels = process.env.CHANNELS_TO_MONITOR?.split(",") || [];

// Configure Winston logger
const logger = winston.createLogger({
  level: "info",
  format: winston.format.json(),
  transports: [
    new winston.transports.Console({
      format: winston.format.simple(),
    }),
  ],
});

// Use Morgan for HTTP request logging
const morganMiddleware = morgan("combined", {
  stream: {
    write: (message: string) => logger.info(message.trim()),
  },
});

// Slack token from your app's OAuth & Permissions
const token: string | undefined = process.env.SLACK_TOKEN;

if (!token) {
  logger.error("SLACK_TOKEN is not defined in the environment variables.");
  throw new Error("SLACK_TOKEN is not defined in the environment variables.");
}

// Initialize Slack WebClient
const web = new WebClient(token);

// Initialize JIRA client
const jira = new JiraClient({
  protocol: "https",
  host: process.env.JIRA_HOST as string,
  username: process.env.JIRA_EMAIL as string,
  password: process.env.JIRA_API_TOKEN as string,
  apiVersion: "2",
  strictSSL: true,
});

// Function to create a JIRA ticket
async function createJiraTicket(
  summary: string,
  description: string
): Promise<void> {
  const issue: IssueObject = await jira.addNewIssue({
    fields: {
      project: {
        key: process.env.JIRA_PROJECT_KEY as string,
      },
      summary: summary,
      description: description,
      issuetype: {
        name: "Task",
      },
    },
  });
  logger.info(`JIRA ticket created: ${issue.key}`);
}

// Function to gather context from messages
function gatherContext(messages: any[]): string[] {
  const keywords = (process.env.KEYWORDS ?? "").split(",");
  const contextMessages: string[] = [];

  messages.forEach((message) => {
    const text = message.text.toLowerCase();
    if (keywords.some((keyword) => text.includes(keyword))) {
      contextMessages.push(message.text);
    }
  });

  return contextMessages;
}

// Example usage (one-off fetch for boot visibility)
async function readMessages(channelId: string): Promise<void> {
  const result = await web.conversations.history({ channel: channelId } as any);
  logger.info(result);
  if (result.messages) {
    const context = gatherContext(result.messages as any[]);
    logger.info(context);
  } else {
    logger.warn("No messages found.");
  }
}

channels.forEach(async (channel: string) => {
  await readMessages(channel);
});

// Start background poller
startSlackPoller(web, channels, logger, createJiraTicket, {
  intervalSeconds: 3,
});
