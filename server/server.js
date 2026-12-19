const path = require("node:path");
const dotenv = require("dotenv");
const { createClient } = require("@supabase/supabase-js");
const { loadConfig } = require("./config");
const { createApp, log } = require("./app");
const support = require("./services/support");

dotenv.config({ path: path.join(__dirname, "..", ".env") });
dotenv.config({ path: path.join(__dirname, ".env") });

async function initializeServices(config) {
  const { HindsightClient } = await import("@vectorize-io/hindsight-client");
  const Groq = (await import("groq-sdk")).default;
  const hindsight = new HindsightClient({
    baseUrl: config.hindsightBaseUrl,
    apiKey: config.hindsightApiKey
  });
  const groq = new Groq({
    apiKey: config.groqApiKey,
    timeout: 15000,
    maxRetries: 1
  });
  const supabase = createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  const services = {
    async loadConversation(userSupabase, conversationId) {
      const { data: conversation, error: conversationError } = await userSupabase
        .from("conversations")
        .select("id,customer_id,category,sentiment,urgency")
        .eq("id", conversationId)
        .maybeSingle();
      if (conversationError) throw conversationError;
      if (!conversation) return null;

      const [
        { data: customer, error: customerError },
        { data: messages, error: messagesError }
      ] = await Promise.all([
        userSupabase
          .from("customers")
          .select("id,name")
          .eq("id", conversation.customer_id)
          .maybeSingle(),
        userSupabase
          .from("messages")
          .select("id,sender,content,created_at")
          .eq("conversation_id", conversationId)
          .order("created_at", { ascending: false })
          .limit(20)
      ]);
      if (customerError) throw customerError;
      if (messagesError) throw messagesError;

      const records = (messages || []).reverse().map(message => ({
        id: String(message.id),
        role: message.sender === "agent" ? "assistant" : "user",
        content: String(message.content || ""),
        createdAt: message.created_at
      }));

      return {
        customerId: conversation.customer_id,
        customerName: customer?.name || "Customer",
        category: conversation.category,
        sentiment: conversation.sentiment,
        urgency: conversation.urgency,
        messages: records,
        history: records
      };
    },
    classifyConversation: (history, signal) =>
      support.classifyConversation(groq, history, signal),
    generateReply: options => support.generateReply({
      ...options,
      groq,
      hindsight
    }),
    retainInteraction: options => support.retainInteraction({
      ...options,
      hindsight
    })
  };

  return { supabase, services };
}

async function start() {
  const config = loadConfig();
  const { supabase, services } = await initializeServices(config);
  const app = createApp({ config, supabase, services });
  const server = app.listen(config.port, "0.0.0.0", () => {
    log("info", "server.started", {
      port: config.port,
      environment: process.env.NODE_ENV || "development"
    });
  });

  let shuttingDown = false;
  const shutdown = signal => {
    if (shuttingDown) return;
    shuttingDown = true;
    log("info", "server.shutdown_started", { signal });
    server.close(error => {
      if (error) {
        log("error", "server.shutdown_failed", { errorName: error.name });
        process.exitCode = 1;
      } else {
        log("info", "server.stopped");
      }
    });
    setTimeout(() => {
      log("error", "server.shutdown_timeout");
      process.exit(1);
    }, 10000).unref();
  };

  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
  return server;
}

if (require.main === module) {
  start().catch(error => {
    log("error", "server.start_failed", {
      errorName: error.name,
      message: error.message
    });
    process.exitCode = 1;
  });
}

module.exports = { initializeServices, start };
