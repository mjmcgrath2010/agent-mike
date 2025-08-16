import fs from "fs";
import OpenAI from "openai";

export interface VetResult {
  shouldCreateTicket: boolean;
  summary: string;
  description: string;
  rationale: string;
}

const systemPrompt = `You are an assistant that reviews Slack conversation transcripts and decides whether a Jira ticket should be created. 
Return a JSON with keys: shouldCreateTicket (boolean), summary (<=120 chars), description (markdown), rationale (short).`;

export async function vetConversationWithLLM(
  filePath: string
): Promise<VetResult> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY not set");
  }
  const client = new OpenAI({ apiKey });

  const transcript = fs.readFileSync(filePath, "utf-8");
  const userPrompt = `Transcript:\n\n${transcript}\n\nRespond ONLY as a JSON object.`;

  const completion = await client.chat.completions.create({
    model: process.env.OPENAI_MODEL || "gpt-4o-mini",
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    temperature: 0.2,
  });

  const content = completion.choices?.[0]?.message?.content ?? "{}";
  try {
    const parsed = JSON.parse(content);
    return {
      shouldCreateTicket: Boolean(parsed.shouldCreateTicket),
      summary: String(parsed.summary || "Slack issue detected").slice(0, 120),
      description: String(parsed.description || transcript).slice(0, 8000),
      rationale: String(parsed.rationale || ""),
    };
  } catch {
    // Fallback: no ticket by default
    return {
      shouldCreateTicket: false,
      summary: "",
      description: "",
      rationale: "Invalid JSON returned from model",
    };
  }
}
