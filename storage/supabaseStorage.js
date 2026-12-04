// Keeps uploaded files in a Supabase Storage bucket, through its HTTP API.
//
// NOT YET RUN AGAINST A REAL SUPABASE PROJECT. It is tested only against a
// stand-in for fetch. It needs an account, a private bucket and a service
// role key, set as SUPABASE_URL, SUPABASE_BUCKET and SUPABASE_SERVICE_KEY.
//
// The bucket is private and the app fetches a file on the user's behalf, so
// the app's own permission checks still decide who can download what.
import { Readable } from "node:stream";

export function createSupabaseStorage({ url, bucket, serviceKey, fetch: doFetch = fetch }) {
  if (!url || !bucket || !serviceKey) throw new Error("Supabase storage needs SUPABASE_URL, SUPABASE_BUCKET and SUPABASE_SERVICE_KEY.");
  const base = `${url.replace(/\/$/, "")}/storage/v1/object/${encodeURIComponent(bucket)}`;
  const address = (key) => `${base}/${key.split("/").map(encodeURIComponent).join("/")}`;
  const headers = { Authorization: `Bearer ${serviceKey}` };

  async function check(response, doing) {
    if (!response.ok) throw new Error(`Supabase storage could not ${doing}: ${response.status}`);
    return response;
  }

  return {
    name: "supabase",
    async save(key, buffer, mimeType) {
      await check(
        await doFetch(address(key), { method: "POST", headers: { ...headers, "Content-Type": mimeType, "x-upsert": "false" }, body: buffer }),
        "save the file",
      );
      return { url: address(key) };
    },
    async read(key) {
      const response = await check(await doFetch(address(key), { headers }), "read the file");
      return Readable.fromWeb(response.body);
    },
    async remove(key) {
      const response = await doFetch(address(key), { method: "DELETE", headers });
      if (!response.ok && response.status !== 404) throw new Error(`Supabase storage could not delete the file: ${response.status}`);
    },
  };
}
