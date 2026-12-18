const SUPABASE_URL = "https://mgezgvjanpkofxyyenix.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_ihKwcFREkNsMshEvJRawQQ_VpvT9aU4";

let client;

export function getSupabaseClient() {
  if (client) return client;

  if (!window.supabase?.createClient) {
    throw new Error("The Supabase client could not be loaded.");
  }

  client = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true
    }
  });

  return client;
}

export function isSupportAgent(user) {
  return user?.app_metadata?.role === "support_agent";
}
