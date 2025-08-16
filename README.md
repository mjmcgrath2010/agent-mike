# Agent Mike

A Node.js/TypeScript agent that:

- Reads Slack messages, gathers context where you're mentioned, and
- Files tickets in Jira automatically.

## Prerequisites

- Node (managed via Volta in this repo)
- Yarn 4

## Install

```bash
yarn install
```

## Environment

Create a `.env` file:

```bash
SLACK_TOKEN= xoxb-...
SLACK_CHANNELS= C0123456789,C0987654321

JIRA_HOST= your-domain.atlassian.net
JIRA_EMAIL= you@example.com
JIRA_API_TOKEN= <jira-api-token>
JIRA_PROJECT_KEY= ABC

PORT= 3000
```

Slack scopes needed to read history:

- channels:history
- groups:history
- mpim:history
- im:history

## Run

- Agent + API server:

```bash
yarn ts-node src/index.ts
```

- API server only:

```bash
yarn ts-node src/api/index.ts
```

## Project Structure

```
src/
  index.ts                # Agent entry
  api/
    index.ts              # Express server
    routes/
      index.ts            # Route registry and sample routes
    middleware/
      index.ts            # (place custom middleware here)
    services/
      index.ts            # (place service helpers here)

types/
  jira-client/
    index.d.ts            # Ambient types for jira-client
```
