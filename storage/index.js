// Chooses where files are kept. The rest of the app only knows the three
// functions save, read and remove, so the store can be swapped by changing
// the environment and nothing else.
import { createLocalStorage } from "./localStorage.js";
import { createSupabaseStorage } from "./supabaseStorage.js";

export function createStorage(env = process.env) {
  if (env.STORAGE === "supabase") {
    return createSupabaseStorage({ url: env.SUPABASE_URL, bucket: env.SUPABASE_BUCKET, serviceKey: env.SUPABASE_SERVICE_KEY });
  }
  return createLocalStorage(env.UPLOAD_DIR || "uploads");
}
