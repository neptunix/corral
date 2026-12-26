// UserPromptSubmit hook of the gateway folder: corral copies it there, so it imports only node.
import { appendFileSync, readFileSync } from "node:fs";

const TITLE_MESSAGE_CHARS = 40;
// After a server restart session_title is absent, so the hook keeps its own list, one session id per line.
const TITLED = new URL("titled", import.meta.url);

function titledIds() {
  try {
    return readFileSync(TITLED, "utf8").split("\n");
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}

try {
  let raw = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) raw += chunk;
  const { session_id: id, session_title: title, prompt } = JSON.parse(raw);
  const message = typeof prompt === "string" ? prompt.replace(/\s+/g, " ").trim() : "";
  if (id && message !== "" && !titledIds().includes(id)) {
    appendFileSync(TITLED, `${id}\n`);
    if (!title) {
      const start = Array.from(message).slice(0, TITLE_MESSAGE_CHARS).join("");
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: { hookEventName: "UserPromptSubmit", sessionTitle: `${process.argv[2]} · ${start}` },
      }));
    }
  }
} catch {
  // a failed title must never disturb the conversation
}
