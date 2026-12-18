function required(name, env) {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function validUrl(name, value) {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) throw new Error();
    return url;
  } catch {
    throw new Error(`${name} must be a valid HTTP(S) URL.`);
  }
}

function loadConfig(env = process.env) {
  const supabaseUrl = validUrl("SUPABASE_URL", required("SUPABASE_URL", env));
  const hindsightUrl = validUrl(
    "HINDSIGHT_BASE_URL",
    required("HINDSIGHT_BASE_URL", env)
  );
  const appOrigin = validUrl("APP_ORIGIN", required("APP_ORIGIN", env));

  if (appOrigin.origin !== env.APP_ORIGIN.trim()) {
    throw new Error("APP_ORIGIN must be an origin without a trailing path or slash.");
  }

  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }

  return {
    port,
    appOrigin: appOrigin.origin,
    supabaseUrl: supabaseUrl.origin,
    supabaseAnonKey: required("SUPABASE_ANON_KEY", env),
    hindsightBaseUrl: hindsightUrl.href.replace(/\/+$/, ""),
    hindsightApiKey: required("HINDSIGHT_API_KEY", env),
    groqApiKey: required("GROQ_API_KEY", env)
  };
}

module.exports = { loadConfig };
