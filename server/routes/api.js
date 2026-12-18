const express = require("express");
const { z } = require("zod");
const { createAgentAuth } = require("../middleware/auth");
const { CATEGORY_VALUES } = require("../services/support");

const suggestSchema = z.object({
  conversationId: z.string().trim().min(1).max(128),
  tone: z.enum(["formal", "friendly", "short"]).default("friendly")
}).strict();

const rememberSchema = z.object({
  conversationId: z.string().trim().min(1).max(128),
  interactionId: z.string().trim().min(1).max(128),
  agentReply: z.string().trim().min(1).max(6000)
}).strict();

function createApiRouter({ config, supabase, services, log, authenticate }) {
  const router = express.Router();
  const requireAgent = authenticate || createAgentAuth({ supabase, config, log });

  router.use(requireAgent);

  router.post("/suggest", async (req, res) => {
    const parsed = suggestSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({
        error: "Provide a valid conversationId and tone (formal, friendly, or short)."
      });
    }

    try {
      const abortController = new AbortController();
      res.on("close", () => {
        if (!res.writableEnded) abortController.abort();
      });
      const { conversationId, tone } = parsed.data;
      const context = await services.loadConversation(req.userSupabase, conversationId);
      if (!context) return res.status(404).json({ error: "Conversation not found." });

      const recentCustomerHistory = context.history.slice(-20);
      let historyEnd = recentCustomerHistory.length - 1;
      while (historyEnd >= 0 && recentCustomerHistory[historyEnd].role !== "user") {
        historyEnd--;
      }
      if (historyEnd < 0) {
        return res.status(400).json({ error: "This conversation has no customer message to answer." });
      }
      if (recentCustomerHistory[historyEnd].content.length > 10000) {
        return res.status(413).json({ error: "The latest customer message is too long to process." });
      }
      const history = recentCustomerHistory.slice(0, historyEnd + 1).map(message => ({
        ...message,
        content: message.content.slice(-6000)
      }));
      let category = context.category;
      let sentiment = context.sentiment;
      let urgency = context.urgency;

      if (!CATEGORY_VALUES.includes(category) || !sentiment || !urgency) {
        const classification = await services.classifyConversation(history, abortController.signal);
        category = CATEGORY_VALUES.includes(category) ? category : classification.category;
        sentiment = sentiment || classification.sentiment;
        urgency = urgency || classification.urgency;
        const { error } = await req.userSupabase
          .from("conversations")
          .update({ category, sentiment, urgency })
          .eq("id", conversationId);
        if (error) throw error;
      }

      const result = await services.generateReply({
        customerId: context.customerId,
        customerName: context.customerName,
        history,
        tone,
        signal: abortController.signal
      });

      if (res.destroyed) return;
      if (result.stream && typeof result.stream[Symbol.asyncIterator] === "function") {
        res.status(200).set({
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no"
        });
        res.flushHeaders();
        writeEvent(res, "meta", {
          memories: result.memories,
          category,
          sentiment,
          urgency
        });

        let reply = "";
        try {
          for await (const chunk of result.stream) {
            const text = chunk.choices?.[0]?.delta?.content;
            if (typeof text !== "string" || !text) continue;
            reply += text;
            writeEvent(res, "chunk", { text });
          }
          writeEvent(res, "done", { reply });
          return res.end();
        } catch (error) {
          log("error", "api.suggestion_stream_failed", {
            requestId: req.requestId,
            status: error.status || error.response?.status,
            errorName: error.name
          });
          if (!res.destroyed) {
            writeEvent(res, "error", { error: streamErrorMessage(error) });
            return res.end();
          }
          return;
        }
      }

      return res.json({
        reply: result.reply,
        memories: result.memories,
        category,
        sentiment,
        urgency
      });
    } catch (error) {
      if (res.destroyed) return;
      log("error", "api.suggest_failed", {
        requestId: req.requestId,
        status: error.status || error.response?.status,
        errorName: error.name
      });
      return sendServiceError(res, error, "Could not generate an AI suggestion. Please try again.");
    }
  });

  router.post("/remember", async (req, res) => {
    const parsed = rememberSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({
        error: "Provide a valid conversationId, interactionId, and agentReply (up to 6000 characters)."
      });
    }

    try {
      const { conversationId, interactionId, agentReply } = parsed.data;
      const context = await services.loadConversation(req.userSupabase, conversationId);
      if (!context) return res.status(404).json({ error: "Conversation not found." });

      const interactionIndex = context.messages.findIndex(
        message => message.id === interactionId && message.role === "assistant"
      );
      if (
        interactionIndex < 1 ||
        context.messages[interactionIndex].content !== agentReply
      ) {
        return res.status(409).json({
          error: "Only a saved, approved agent reply can be remembered."
        });
      }

      const customerMessage = [...context.messages.slice(0, interactionIndex)]
        .reverse()
        .find(message => message.role === "user");
      if (!customerMessage) {
        return res.status(409).json({ error: "No customer message is associated with this reply." });
      }
      if (customerMessage.content.length > 10000) {
        return res.status(413).json({ error: "The customer message is too long to retain." });
      }

      await services.retainInteraction({
        customerId: context.customerId,
        interactionId,
        customerMessage: customerMessage.content,
        agentReply
      });

      log("info", "memory.interaction_retained", {
        requestId: req.requestId,
        interactionId
      });
      return res.json({ success: true, message: "Approved interaction saved." });
    } catch (error) {
      log("error", "api.remember_failed", {
        requestId: req.requestId,
        status: error.status || error.response?.status,
        errorName: error.name
      });
      return sendServiceError(res, error, "Could not save this interaction to customer memory. Please try again.");
    }
  });

  return router;
}

function writeEvent(res, event, data) {
  if (!res.writableEnded && !res.destroyed) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
}

function streamErrorMessage(error) {
  const status = error.status || error.response?.status;
  if (status === 429) return "The AI service is busy. Please wait a moment and retry.";
  if (error.name === "TimeoutError" || error.name === "AbortError") {
    return "The AI service took too long to respond. Please retry.";
  }
  return "The AI response was interrupted. Please regenerate the draft.";
}

function sendServiceError(res, error, fallbackMessage) {
  const status = error.status || error.response?.status;
  if (status === 429) {
    return res.status(429).json({ error: "The AI service is busy. Please wait a moment and retry." });
  }
  if (status === 401 || status === 403) {
    return res.status(502).json({ error: "The AI service could not authorize this request. Contact your administrator." });
  }
  if (error.name === "TimeoutError" || error.name === "AbortError") {
    return res.status(504).json({ error: "The AI service took too long to respond. Please retry." });
  }
  return res.status(502).json({ error: fallbackMessage });
}

module.exports = { createApiRouter };
