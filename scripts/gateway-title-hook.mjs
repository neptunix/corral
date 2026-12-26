// UserPromptSubmit hook of the gateway folder: corral copies it there, so it imports only node.
import { readFileSync } from "node:fs";

const TITLE_MESSAGE_CHARS = 40;

function namedIn(transcript) {
  try {
    return readFileSync(transcript, "utf8").includes('"type":"custom-title"');
  } catch {
    return false;
  }
}

try {
  let raw = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) raw += chunk;
  const input = JSON.parse(raw);
  const message = typeof input.prompt === "string" ? input.prompt.replace(/\s+/g, " ").trim() : "";
  // After a server restart session_title is absent, but the transcript still holds the name.
  if (!input.session_title && message !== "" && !namedIn(input.transcript_path)) {
    const start = Array.from(message).slice(0, TITLE_MESSAGE_CHARS).join("");
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: "UserPromptSubmit", sessionTitle: `${process.argv[2]} · ${start}` },
    }));
  }
} catch {
  // a failed title must never disturb the conversation
}
