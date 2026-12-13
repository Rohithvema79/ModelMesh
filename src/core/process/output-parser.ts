import { z } from 'zod';

export const JsonObject = z.record(z.string(), z.unknown());

export function parseJsonObject(line: string): Record<string, unknown> | undefined {
  try {
    const parsed = JsonObject.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function parseJsonl(text: string): { events: Record<string, unknown>[]; malformed: number } {
  const events = [];
  let malformed = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const value = parseJsonObject(line);
    if (value) events.push(value);
    else malformed++;
  }
  return { events, malformed };
}
