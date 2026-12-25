// UserPromptSubmit hook of the gateway folder: corral copies it there, so it imports only node.
const TITLE_MESSAGE_CHARS = 40;

try {
  let raw = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) raw += chunk;
  const input = JSON.parse(raw);
  const message = typeof input.prompt === "string" ? input.prompt.replace(/\s+/g, " ").trim() : "";
  // session_title is present only once the conversation has a title, so a manual rename stays.
  if (!input.session_title && message !== "") {
    const start = Array.from(message).slice(0, TITLE_MESSAGE_CHARS).join("");
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: "UserPromptSubmit", sessionTitle: `${process.argv[2]} · ${start}` },
    }));
  }
} catch {
  // a failed title must never disturb the conversation
}
