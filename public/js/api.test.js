const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");

test("suggestReply reads metadata and incremental server-sent events", async () => {
  const source = await readFile(path.join(__dirname, "api.js"), "utf8");
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
  const { suggestReply } = await import(moduleUrl);
  const originalFetch = global.fetch;
  const chunks = [];
  let requestOptions;

  global.fetch = async (_url, options) => {
    requestOptions = options;
    return new Response([
      "event: meta\ndata: {\"category\":\"Shipping\",\"memories\":[\"Email preferred\"]}\n\n",
      "event: chunk\ndata: {\"text\":\"I can \"}\n\n",
      "event: chunk\ndata: {\"text\":\"help.\"}\n\n",
      "event: done\ndata: {\"reply\":\"I can help.\"}\n\n"
    ].join(""), {
      status: 200,
      headers: { "Content-Type": "text/event-stream; charset=utf-8" }
    });
  };

  try {
    const result = await suggestReply({
      auth: {
        async getSession() {
          return { data: { session: { access_token: "test-access-token" } }, error: null };
        }
      }
    }, "conversation-1", "friendly", {
      onChunk: text => chunks.push(text)
    });

    assert.equal(result.reply, "I can help.");
    assert.equal(result.category, "Shipping");
    assert.deepEqual(result.memories, ["Email preferred"]);
    assert.deepEqual(chunks, ["I can ", "help."]);
    assert.equal(requestOptions.headers.Authorization, "Bearer test-access-token");
  } finally {
    global.fetch = originalFetch;
  }
});
