const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const { createApp } = require("../app");

const config = {
  appOrigin: "http://localhost:3000",
  supabaseUrl: "https://example.supabase.co",
  supabaseAnonKey: "test-key"
};
const conversationId = "d95d4da3-3dc9-4c28-9c05-c440fbf83342";
const interactionId = "dfb98006-612d-4c84-861a-5e3db5cb0cb2";

let server;
let baseUrl;
let retainedInteraction;

const services = {
  async loadConversation() {
    return {
      customerId: "customer-record-from-database",
      customerName: "Jordan Example",
      category: null,
      sentiment: null,
      urgency: null,
      history: [
        { id: "customer-message", role: "user", content: "Where is my order?" },
        { id: interactionId, role: "assistant", content: "I can check the order status." }
      ],
      messages: [
        { id: "customer-message", role: "user", content: "Where is my order?" },
        { id: interactionId, role: "assistant", content: "I can check the order status." }
      ]
    };
  },
  async classifyConversation() {
    return { category: "Shipping", sentiment: "Neutral", urgency: "Normal" };
  },
  async generateReply() {
    return { reply: "I can help check that.", memories: ["Customer prefers email."] };
  },
  async retainInteraction(interaction) {
    retainedInteraction = interaction;
  }
};

function supportAgentAuth(req, _res, next) {
  req.user = { id: "agent-id" };
  req.userSupabase = {
    from() {
      return {
        update() {
          return {
            async eq() {
              return { error: null };
            }
          };
        }
      };
    }
  };
  next();
}

before(async () => {
  const app = createApp({ config, services, supabase: {}, authenticate: supportAgentAuth });
  server = app.listen(0);
  await new Promise(resolve => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
});

test("health check is public and returns service status", async () => {
  const response = await fetch(`${baseUrl}/api/health`);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "ok");
});

test("suggest rejects missing input without calling AI services", async () => {
  const response = await fetch(`${baseUrl}/api/suggest`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}"
  });
  assert.equal(response.status, 400);
});

test("suggest rejects caller-selected customer IDs", async () => {
  const response = await fetch(`${baseUrl}/api/suggest`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      conversationId,
      customerId: "another-customer",
      tone: "friendly"
    })
  });
  assert.equal(response.status, 400);
});

test("suggest resolves customer scope from the saved conversation", async () => {
  const response = await fetch(`${baseUrl}/api/suggest`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ conversationId, tone: "friendly" })
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.category, "Shipping");
  assert.equal(body.sentiment, "Neutral");
  assert.equal(body.reply, "I can help check that.");
  assert.deepEqual(body.memories, ["Customer prefers email."]);
});

test("suggestions stream draft chunks and customer context", async () => {
  const streamingServices = {
    ...services,
    async generateReply() {
      async function* chunks() {
        yield { choices: [{ delta: { content: "I can " } }] };
        yield { choices: [{ delta: { content: "help with that." } }] };
      }
      return { stream: chunks(), memories: ["Customer prefers email."] };
    }
  };
  const app = createApp({
    config,
    services: streamingServices,
    supabase: {},
    authenticate: supportAgentAuth
  });
  const streamingServer = app.listen(0);
  await new Promise(resolve => streamingServer.once("listening", resolve));

  try {
    const response = await fetch(`http://127.0.0.1:${streamingServer.address().port}/api/suggest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversationId, tone: "short" })
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/event-stream/);
    const body = await response.text();
    assert.match(body, /event: meta/);
    assert.match(body, /event: chunk/);
    assert.match(body, /I can help with that\./);
    assert.match(body, /event: done/);
  } finally {
    await new Promise((resolve, reject) => {
      streamingServer.close(error => error ? reject(error) : resolve());
    });
  }
});

test("remember safely rejects an empty request body", async () => {
  const response = await fetch(`${baseUrl}/api/remember`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: ""
  });
  assert.equal(response.status, 400);
});

test("remember only accepts the matching saved agent reply", async () => {
  const response = await fetch(`${baseUrl}/api/remember`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      conversationId,
      interactionId,
      agentReply: "A reply the agent did not send."
    })
  });
  assert.equal(response.status, 409);
});

test("remember retains only the server-loaded customer and saved message", async () => {
  retainedInteraction = undefined;
  const response = await fetch(`${baseUrl}/api/remember`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      conversationId,
      interactionId,
      agentReply: "I can check the order status."
    })
  });
  assert.equal(response.status, 200);
  assert.deepEqual(retainedInteraction, {
    customerId: "customer-record-from-database",
    interactionId,
    customerMessage: "Where is my order?",
    agentReply: "I can check the order status."
  });
});

test("protected API endpoints reject requests without a bearer token", async () => {
  const app = createApp({
    config,
    services,
    supabase: {
      auth: {
        async getUser() {
          return { data: { user: null }, error: new Error("invalid token") };
        }
      }
    }
  });

  test("authenticated non-agent accounts are forbidden", async () => {
    const app = createApp({
      config,
      services,
      supabase: {
        auth: {
          async getUser() {
            return {
              data: { user: { id: "customer-id", app_metadata: { role: "customer" } } },
              error: null
            };
          }
        }
      }
    });
    const protectedServer = app.listen(0);
    await new Promise(resolve => protectedServer.once("listening", resolve));

    try {
      const response = await fetch(`http://127.0.0.1:${protectedServer.address().port}/api/suggest`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer valid-but-not-an-agent"
        },
        body: JSON.stringify({ conversationId, tone: "friendly" })
      });
      assert.equal(response.status, 403);
    } finally {
      await new Promise((resolve, reject) => {
        protectedServer.close(error => error ? reject(error) : resolve());
      });
    }
  });

  test("cross-origin requests are rejected", async () => {
    const response = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: "https://untrusted.example" }
    });
    assert.equal(response.status, 403);
  });
  const protectedServer = app.listen(0);
  await new Promise(resolve => protectedServer.once("listening", resolve));

  try {
    const response = await fetch(`http://127.0.0.1:${protectedServer.address().port}/api/suggest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversationId, tone: "friendly" })
    });
    assert.equal(response.status, 401);
  } finally {
    await new Promise((resolve, reject) => {
      protectedServer.close(error => error ? reject(error) : resolve());
    });
  }
});
