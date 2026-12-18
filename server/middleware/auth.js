const { createClient } = require("@supabase/supabase-js");

function createRequestClient(config, accessToken) {
  return createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    },
    global: {
      headers: { Authorization: `Bearer ${accessToken}` }
    }
  });
}

function createAgentAuth({ supabase, config, log }) {
  return async function requireSupportAgent(req, res, next) {
    const authorization = req.get("authorization") || "";
    const token = authorization.match(/^Bearer\s+(\S+)$/i)?.[1];

    if (!token) {
      return res.status(401).json({ error: "Sign in with a support-agent account to continue." });
    }

    try {
      const { data, error } = await supabase.auth.getUser(token);
      if (error || !data.user) {
        return res.status(401).json({ error: "Your session is invalid or has expired. Sign in again." });
      }

      if (data.user.app_metadata?.role !== "support_agent") {
        return res.status(403).json({ error: "This account is not authorized as a support agent." });
      }

      req.user = data.user;
      req.accessToken = token;
      req.userSupabase = createRequestClient(config, token);
      return next();
    } catch (error) {
      log("error", "auth.validation_failed", { errorName: error.name });
      return res.status(503).json({ error: "Authentication is temporarily unavailable. Try again shortly." });
    }
  };
}

module.exports = { createAgentAuth, createRequestClient };
