const REQUEST_TIMEOUT_MS = 25000;

async function requestJson(path, options = {}) {
  const controller = new AbortController();
  const { signal: callerSignal, timeoutMs = REQUEST_TIMEOUT_MS, ...fetchOptions } = options;
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const abortFromCaller = () => controller.abort(callerSignal.reason);

  if (callerSignal) {
    if (callerSignal.aborted) abortFromCaller();
    else callerSignal.addEventListener("abort", abortFromCaller, { once: true });
  }

  try {
    const response = await fetch(path, {
      ...fetchOptions,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(fetchOptions.body ? { "Content-Type": "application/json" } : {}),
        ...(fetchOptions.headers || {})
      }
    });

    let data;
    try {
      data = await response.json();
    } catch {
      throw new Error("The server returned an invalid response.");
    }

    if (!response.ok) {
      throw new Error(data.error || `Request failed (${response.status}).`);
    }

    return data;
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error("The request timed out. Please try again.");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    callerSignal?.removeEventListener("abort", abortFromCaller);
  }
}

async function authorizationHeaders(client) {
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  if (!data.session?.access_token) {
    throw new Error("Your session expired. Sign in again to continue.");
  }

  return { Authorization: `Bearer ${data.session.access_token}` };
}

async function requestSuggestion(path, options) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs);
  const abortFromCaller = () => controller.abort(options.signal.reason);
  if (options.signal) {
    if (options.signal.aborted) abortFromCaller();
    else options.signal.addEventListener("abort", abortFromCaller, { once: true });
  }

  try {
    const response = await fetch(path, {
      method: "POST",
      headers: {
        Accept: "text/event-stream, application/json",
        "Content-Type": "application/json",
        Authorization: options.authorization
      },
      body: options.body,
      signal: controller.signal
    });

    if (!response.ok) {
      let data;
      try {
        data = await response.json();
      } catch {
        throw new Error("The AI server returned an invalid response.");
      }
      throw new Error(data.error || `AI server error (${response.status}).`);
    }

    if (response.headers.get("content-type")?.includes("application/json")) {
      return response.json();
    }

    if (!response.body) throw new Error("The AI server did not start a response stream.");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let reply = "";
    let metadata = {};
    let completed = false;

    const dispatchFrame = frame => {
      let event = "message";
      const data = [];
      frame.split(/\r?\n/).forEach(line => {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        if (line.startsWith("data:")) data.push(line.slice(5).trim());
      });
      if (!data.length) return;
      const payload = JSON.parse(data.join("\n"));

      if (event === "meta") {
        metadata = payload;
        options.onMeta?.(payload);
      } else if (event === "chunk") {
        reply += payload.text || "";
        options.onChunk?.(payload.text || "");
      } else if (event === "done") {
        reply = payload.reply || reply;
        completed = true;
      } else if (event === "error") {
        throw new Error(payload.error || "The AI response was interrupted.");
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        dispatchFrame(buffer.slice(0, boundary));
        buffer = buffer.slice(boundary + 2);
        boundary = buffer.indexOf("\n\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) dispatchFrame(buffer);
    if (!completed) throw new Error("The AI response ended before the draft was complete.");
    return { ...metadata, reply };
  } catch (error) {
    if (error.name === "AbortError" && !options.signal?.aborted) {
      throw new Error("The AI request timed out. Please try again.");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abortFromCaller);
  }
}

export async function fetchHealth() {
  return requestJson("/api/health");
}

export async function suggestReply(client, conversationId, tone, options = {}) {
  const headers = await authorizationHeaders(client);
  return requestSuggestion("/api/suggest", {
    signal: options.signal,
    timeoutMs: 50000,
    authorization: headers.Authorization,
    body: JSON.stringify({ conversationId: String(conversationId), tone }),
    onChunk: options.onChunk,
    onMeta: options.onMeta
  });
}

export async function rememberInteraction(client, conversationId, interactionId, agentReply) {
  const headers = await authorizationHeaders(client);
  return requestJson("/api/remember", {
    method: "POST",
    headers,
    body: JSON.stringify({
      conversationId: String(conversationId),
      interactionId: String(interactionId),
      agentReply
    })
  });
}
