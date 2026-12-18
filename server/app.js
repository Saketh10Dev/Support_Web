const crypto = require("node:crypto");
const path = require("node:path");
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const { createApiRouter } = require("./routes/api");

function log(level, event, details = {}) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    event,
    ...details
  };
  const output = JSON.stringify(entry);
  if (level === "error") console.error(output);
  else console.log(output);
}

function createApp({ config, supabase, services, authenticate }) {
  const app = express();
  const supabaseOrigin = new URL(config.supabaseUrl).origin;

  app.disable("x-powered-by");
  if (process.env.NODE_ENV === "production") app.set("trust proxy", 1);
  app.use((req, res, next) => {
    req.requestId = crypto.randomUUID();
    res.setHeader("X-Request-Id", req.requestId);
    next();
  });
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        fontSrc: ["'self'", "https://fonts.gstatic.com"],
        formAction: ["'self'"],
        frameAncestors: ["'self'"],
        imgSrc: ["'self'", "data:"],
        scriptSrc: ["'self'", "https://cdn.jsdelivr.net"],
        styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        connectSrc: ["'self'", supabaseOrigin, "wss://*.supabase.co"],
        objectSrc: ["'none'"],
        upgradeInsecureRequests: []
      }
    }
  }));
  app.use(cors({
    origin(origin, callback) {
      if (!origin || origin === config.appOrigin) return callback(null, true);
      return callback(new Error("Origin is not allowed."));
    },
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    maxAge: 600
  }));
  app.use(express.json({ limit: "16kb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok", service: "orbitdesk-api", timestamp: new Date().toISOString() });
  });

  const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many AI requests. Please wait before trying again." }
  });
  app.use("/api", apiLimiter, createApiRouter({
    config,
    supabase,
    services,
    log,
    authenticate
  }));

  app.use(express.static(path.join(__dirname, "..", "public"), {
    index: "index.html",
    fallthrough: true,
    maxAge: process.env.NODE_ENV === "production" ? "1h" : 0
  }));

  app.use((req, res) => {
    if (req.path.startsWith("/api/")) {
      return res.status(404).json({ error: "API route not found." });
    }
    return res.status(404).send("Not found");
  });

  app.use((error, req, res, _next) => {
    if (error instanceof SyntaxError && error.status === 400 && "body" in error) {
      return res.status(400).json({ error: "Request body must contain valid JSON." });
    }
    if (error.message === "Origin is not allowed.") {
      return res.status(403).json({ error: "This origin is not allowed." });
    }

    log("error", "http.request_failed", {
      requestId: req.requestId,
      method: req.method,
      path: req.path,
      errorName: error.name
    });
    return res.status(error.status || 500).json({ error: "An unexpected server error occurred." });
  });

  return app;
}

module.exports = { createApp, log };
