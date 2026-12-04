// These tests need the local PostgreSQL server. They make a database of
// their own, apply the migrations to it, and drop it afterwards. Uploaded
// files go to a temporary folder that is removed at the end.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import "dotenv/config";
import { createApp } from "../app.js";
import { createPrisma } from "../lib/prisma.js";
import { createLocalStorage } from "../storage/localStorage.js";
import { createSupabaseStorage } from "../storage/supabaseStorage.js";
import { cleanFileName, isAllowedFile, formatBytes, attachmentHeader, MAX_FILE_BYTES } from "../lib/files.js";

const NAME = "file_uploader_test";
const real = new URL(process.env.DATABASE_URL);
const adminUrl = Object.assign(new URL(real), { pathname: "/postgres" }).href;
const testUrl = Object.assign(new URL(real), { pathname: `/${NAME}` }).href;
const DAY = 24 * 60 * 60 * 1000;

async function admin(sql) {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

let prisma;
let server;
let base;
let uploadDir;
let clock; // the app's idea of "now", so a test can move time forward
const serverErrors = [];

before(async () => {
  await admin(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
  await admin(`CREATE DATABASE ${NAME}`);
  execFileSync("npx", ["prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: testUrl }, stdio: "pipe" });
  prisma = createPrisma(testUrl);
  uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "file-uploader-test-"));
  const app = createApp({
    prisma,
    storage: createLocalStorage(uploadDir),
    sessionSecret: "test-only-secret",
    production: false,
    saltRounds: 4,
    sessionCheckPeriod: 0, // no timer left running after the tests
    // Tests empty the Session table between runs, and the store grumbles
    // when a session it wanted to refresh has gone.
    sessionLogger: false,
    now: () => new Date(clock),
    log: (error) => serverErrors.push(error),
  });
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  server.closeAllConnections();
  await prisma.$disconnect();
  await admin(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
  fs.rmSync(uploadDir, { recursive: true, force: true });
});

beforeEach(async () => {
  serverErrors.length = 0;
  clock = Date.now();
  await prisma.$executeRaw`TRUNCATE "User", "Session", "Folder", "File", "ShareLink" RESTART IDENTITY CASCADE`;
  fs.rmSync(uploadDir, { recursive: true, force: true });
  fs.mkdirSync(uploadDir);
});

// A tiny browser: keeps cookies between requests.
function browser() {
  let cookie = "";
  const request = async (url, options = {}) => {
    const response = await fetch(base + url, { redirect: "manual", ...options, headers: { ...options.headers, cookie } });
    const set = response.headers.getSetCookie();
    if (set.length > 0) cookie = set.map((line) => line.split(";")[0]).join("; ");
    return response;
  };
  const tab = {
    get: (url) => request(url),
    page: async (url) => (await request(url)).text(),
    post: (url, fields = {}) =>
      request(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields) }),
    // A real multipart upload, as a browser's file input would send it.
    upload: (name, contents, { folderId, type = "text/plain" } = {}) => {
      const form = new FormData();
      if (folderId) form.set("folderId", String(folderId));
      form.set("file", new Blob([contents], { type }), name);
      return request("/files", { method: "POST", body: form });
    },
  };
  return tab;
}

const naledi = { name: "Naledi", email: "naledi@example.com", password: "correct horse battery" };
const thabo = { name: "Thabo", email: "thabo@example.com", password: "another long password" };

async function someone(person = naledi) {
  const tab = browser();
  const response = await tab.post("/sign-up", { ...person, confirmPassword: person.password });
  assert.equal(response.status, 302);
  return tab;
}
const storedFiles = () => fs.readdirSync(uploadDir, { recursive: true }).filter((entry) => fs.statSync(path.join(uploadDir, entry)).isFile());
const idFrom = (response) => Number(response.headers.get("location").split("/").pop());

// ---------- accounts and sessions ----------

test("signing up stores a hash, logs you in, and the session is a row written through Prisma", async () => {
  const tab = await someone();
  const user = await prisma.user.findUnique({ where: { email: naledi.email } });
  assert.notEqual(user.passwordHash, naledi.password);
  assert.match(user.passwordHash, /^\$2/);
  assert.equal(await prisma.session.count(), 1);
  assert.ok((await tab.page("/folders")).includes("Naledi"));
});

test("log in, log out, and a wrong password", async () => {
  await someone();
  const tab = browser();
  assert.equal((await tab.post("/log-in", { email: naledi.email, password: "wrong password" })).status, 401);
  assert.equal((await tab.post("/log-in", { email: "NALEDI@example.com", password: naledi.password })).status, 302);
  assert.equal((await tab.get("/folders")).status, 200);
  assert.equal((await tab.post("/log-out")).status, 302);
  assert.equal((await tab.get("/folders")).headers.get("location"), "/log-in");
});

test("sign up refuses mismatched passwords and a taken email", async () => {
  const mismatch = await browser().post("/sign-up", { ...naledi, confirmPassword: "something different" });
  assert.equal(mismatch.status, 400);
  assert.ok((await mismatch.text()).includes("The two passwords do not match."));
  await someone();
  const taken = await browser().post("/sign-up", { ...thabo, email: naledi.email, confirmPassword: thabo.password });
  assert.equal(taken.status, 400);
  assert.ok((await taken.text()).includes("There is already an account with that email."));
});

test("every page about files needs a login, and a stranger's upload is not stored", async () => {
  const visitor = browser();
  for (const url of ["/folders", "/folders/1", "/files/1", "/files/1/download"]) {
    const response = await visitor.get(url);
    assert.equal(response.status, 302, url);
    assert.equal(response.headers.get("location"), "/log-in");
  }
  assert.equal((await visitor.upload("notes.txt", "hello")).status, 302);
  assert.equal(await prisma.file.count(), 0);
  assert.deepEqual(storedFiles(), []);
});

// ---------- folders: create, read, update, delete ----------

test("a folder can be created, listed, renamed and deleted", async () => {
  const tab = await someone();
  const created = await tab.post("/folders", { name: "  Recipes  " });
  assert.equal(created.status, 302);
  const id = idFrom(created);
  assert.ok((await tab.page("/folders")).includes(">Recipes</a>"));
  assert.ok((await tab.page(`/folders/${id}`)).includes("This folder is empty."));

  assert.ok((await tab.page(`/folders/${id}/edit`)).includes('value="Recipes"'));
  assert.equal((await tab.post(`/folders/${id}/edit`, { name: "Braai recipes" })).status, 302);
  assert.equal((await prisma.folder.findUnique({ where: { id } })).name, "Braai recipes");

  assert.ok((await tab.page(`/folders/${id}/delete`)).includes("Delete the folder <strong>Braai recipes</strong>?"));
  assert.equal((await tab.post(`/folders/${id}/delete`)).status, 302);
  assert.equal(await prisma.folder.count(), 0);
});

test("a folder needs a name, and one user cannot have two with the same name", async () => {
  const tab = await someone();
  assert.equal((await tab.post("/folders", { name: "   " })).status, 400);
  await tab.post("/folders", { name: "Recipes" });
  const again = await tab.post("/folders", { name: "Recipes" });
  assert.equal(again.status, 400);
  assert.ok((await again.text()).includes("You already have a folder with that name."));

  // Somebody else can use the same name.
  assert.equal((await (await someone(thabo)).post("/folders", { name: "Recipes" })).status, 302);
});

// ---------- uploading ----------

test("an uploaded file is saved to storage, recorded in the database and shown with its details", async () => {
  const tab = await someone();
  const response = await tab.upload("shopping list.txt", "wors\nrolls\nchutney\n");
  assert.equal(response.status, 302);
  const id = idFrom(response);

  const file = await prisma.file.findUnique({ where: { id } });
  assert.equal(file.name, "shopping list.txt");
  assert.equal(file.size, 19);
  assert.equal(file.folderId, null);
  assert.equal(file.url, null); // local storage has no public address
  assert.deepEqual(storedFiles(), [file.storageKey]);
  assert.equal(fs.readFileSync(path.join(uploadDir, file.storageKey), "utf8"), "wors\nrolls\nchutney\n");

  const html = await tab.page(`/files/${id}`);
  for (const text of ["shopping list.txt", "19 B", "<time datetime=", "Download"]) assert.ok(html.includes(text), text);
});

test("a file can be uploaded into a folder and appears there", async () => {
  const tab = await someone();
  const folderId = idFrom(await tab.post("/folders", { name: "Recipes" }));
  const fileId = idFrom(await tab.upload("potjie.md", "# Potjie", { folderId }));
  assert.equal((await prisma.file.findUnique({ where: { id: fileId } })).folderId, folderId);
  assert.ok((await tab.page(`/folders/${folderId}`)).includes("potjie.md"));
  assert.ok((await tab.page("/folders")).includes("1 file"));
});

test("downloading gives back the exact bytes, as an attachment the browser will not run", async () => {
  const tab = await someone();
  const bytes = new Uint8Array(3000).map((_, index) => index % 256);
  const id = idFrom(await tab.upload("photo.png", bytes, { type: "image/png" }));
  const response = await tab.get(`/files/${id}/download`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/octet-stream");
  assert.match(response.headers.get("content-disposition"), /^attachment; filename="photo\.png"/);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
});

test("the storage key is made by the app, so a hostile file name cannot choose a path", async () => {
  const tab = await someone();
  const id = idFrom(await tab.upload("../../../etc/evil.txt", "x"));
  const file = await prisma.file.findUnique({ where: { id } });
  assert.equal(file.name, "evil.txt");
  assert.match(file.storageKey, /^1\/[0-9a-f-]{36}$/);
  assert.deepEqual(storedFiles(), [file.storageKey]);
});

// ---------- validating uploads ----------

test("files that are too big, of a type not allowed, empty or missing are refused and nothing is stored", async () => {
  const tab = await someone();
  const cases = [
    [() => tab.upload("big.zip", new Uint8Array(MAX_FILE_BYTES + 1)), "too big"],
    [() => tab.upload("page.html", "<script>alert(1)</script>", { type: "text/html" }), "not allowed"],
    [() => tab.upload("picture.svg", "<svg onload=alert(1)>"), "not allowed"],
    [() => tab.upload("program.exe", "MZ"), "not allowed"],
    [() => tab.upload("no-extension", "x"), "not allowed"],
    [() => tab.upload("empty.txt", ""), "empty"],
    [() => tab.post("/files"), "Choose a file"],
  ];
  for (const [send, expected] of cases) {
    const response = await send();
    assert.equal(response.status, 400, expected);
    assert.ok((await response.text()).includes(expected), expected);
  }
  assert.equal(await prisma.file.count(), 0);
  assert.deepEqual(storedFiles(), []);
  assert.equal(serverErrors.length, 0);
});

test("a file exactly at the limit is accepted", async () => {
  const tab = await someone();
  assert.equal((await tab.upload("exact.zip", new Uint8Array(MAX_FILE_BYTES))).status, 302);
});

test("the file name rules", () => {
  assert.equal(cleanFileName("C:\\Users\\someone\\notes.txt"), "notes.txt");
  assert.equal(cleanFileName("a/b/../c.pdf"), "c.pdf");
  assert.equal(cleanFileName(".."), "");
  assert.equal(cleanFileName("bad\u0000name\n.txt"), "badname.txt");
  assert.equal(cleanFileName(Buffer.from("café.txt", "utf8").toString("latin1")), "café.txt");
  const long = cleanFileName("x".repeat(300) + ".pdf");
  assert.equal(long.length, 200);
  assert.ok(long.endsWith(".pdf"));
  assert.equal(isAllowedFile("PHOTO.JPG"), true);
  assert.equal(isAllowedFile("photo.jpg.exe"), false);
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(5 * 1024 * 1024), "5.0 MB");
  assert.equal(attachmentHeader('my "file" é.txt'), "attachment; filename=\"my _file_ _.txt\"; filename*=UTF-8''my%20%22file%22%20%C3%A9.txt");
});

// ---------- deleting ----------

test("deleting a file removes its row and its bytes", async () => {
  const tab = await someone();
  const id = idFrom(await tab.upload("notes.txt", "hello"));
  assert.equal((await tab.post(`/files/${id}/delete`)).status, 302);
  assert.equal(await prisma.file.count(), 0);
  assert.deepEqual(storedFiles(), []);
});

test("deleting a folder deletes the files in it, their bytes and its share links, and says so first", async () => {
  const tab = await someone();
  const folderId = idFrom(await tab.post("/folders", { name: "Recipes" }));
  await tab.upload("one.txt", "1", { folderId });
  await tab.upload("two.txt", "2", { folderId });
  const loose = idFrom(await tab.upload("keep.txt", "keep"));
  await tab.post(`/folders/${folderId}/share`, { duration: "1d" });

  assert.ok((await tab.page(`/folders/${folderId}/delete`)).includes("<strong>2 files</strong>"));
  await tab.post(`/folders/${folderId}/delete`);
  assert.deepEqual((await prisma.file.findMany()).map((file) => file.id), [loose]);
  assert.equal(storedFiles().length, 1);
  assert.equal(await prisma.shareLink.count(), 0);
});

// ---------- one user cannot touch another's things ----------

test("another user's folders and files are simply not found", async () => {
  const owner = await someone();
  const folderId = idFrom(await owner.post("/folders", { name: "Private" }));
  const fileId = idFrom(await owner.upload("secret.txt", "the secret", { folderId }));

  const other = await someone(thabo);
  for (const url of [`/folders/${folderId}`, `/folders/${folderId}/edit`, `/folders/${folderId}/delete`, `/files/${fileId}`, `/files/${fileId}/download`]) {
    assert.equal((await other.get(url)).status, 404, url);
  }
  assert.equal((await other.post(`/folders/${folderId}/edit`, { name: "Mine now" })).status, 404);
  assert.equal((await other.post(`/folders/${folderId}/delete`)).status, 404);
  assert.equal((await other.post(`/files/${fileId}/delete`)).status, 404);
  assert.equal((await other.post(`/folders/${folderId}/share`, { duration: "1d" })).status, 404);
  assert.equal((await other.upload("mine.txt", "x", { folderId })).status, 404);

  assert.equal((await prisma.folder.findUnique({ where: { id: folderId } })).name, "Private");
  assert.equal(await prisma.file.count(), 1);
  assert.equal(await prisma.shareLink.count(), 0);
  assert.ok(!(await other.page("/folders")).includes("Private"));
});

test("ids that are not ids are 404s, not server errors", async () => {
  const tab = await someone();
  for (const url of ["/folders/abc", "/folders/1.5", "/folders/99999999999", "/files/0", "/files/-1/download", "/share/not-a-uuid", "/nope"]) {
    assert.equal((await tab.get(url)).status, 404, url);
  }
  assert.equal(serverErrors.length, 0);
});

// ---------- extra credit: share links ----------

test("a share link lets anyone, logged out, see and download the folder's files", async () => {
  const owner = await someone();
  const folderId = idFrom(await owner.post("/folders", { name: "Holiday photos" }));
  await owner.upload("beach.png", "sand", { folderId, type: "image/png" });
  assert.equal((await owner.post(`/folders/${folderId}/share`, { duration: "10d" })).status, 302);

  const share = await prisma.shareLink.findFirst();
  assert.match(share.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(share.expiresAt.getTime(), clock + 10 * DAY);
  assert.ok((await owner.page(`/folders/${folderId}`)).includes(`${base}/share/${share.id}`));

  const visitor = browser();
  const response = await visitor.get(`/share/${share.id}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  const html = await response.text();
  assert.ok(html.includes("Holiday photos"));
  assert.ok(html.includes("beach.png"));
  const fileId = (await prisma.file.findFirst()).id;
  const download = await visitor.get(`/share/${share.id}/files/${fileId}/download`);
  assert.equal(download.status, 200);
  assert.equal(await download.text(), "sand");
});

test("a share link stops working when it expires", async () => {
  const owner = await someone();
  const folderId = idFrom(await owner.post("/folders", { name: "Photos" }));
  const fileId = idFrom(await owner.upload("a.txt", "a", { folderId }));
  await owner.post(`/folders/${folderId}/share`, { duration: "1d" });
  const { id } = await prisma.shareLink.findFirst();

  clock += DAY - 1000;
  assert.equal((await browser().get(`/share/${id}`)).status, 200);
  clock += 2000;
  assert.equal((await browser().get(`/share/${id}`)).status, 404);
  assert.equal((await browser().get(`/share/${id}/files/${fileId}/download`)).status, 404);
  assert.ok(!(await owner.page(`/folders/${folderId}`)).includes(id));
});

test("a share link opens one folder only, and the owner can stop it", async () => {
  const owner = await someone();
  const shared = idFrom(await owner.post("/folders", { name: "Shared" }));
  const privateFolder = idFrom(await owner.post("/folders", { name: "Private" }));
  await owner.upload("open.txt", "open", { folderId: shared });
  const secret = idFrom(await owner.upload("secret.txt", "secret", { folderId: privateFolder }));
  const loose = idFrom(await owner.upload("loose.txt", "loose"));
  await owner.post(`/folders/${shared}/share`, { duration: "3d" });
  const { id } = await prisma.shareLink.findFirst();

  const visitor = browser();
  assert.equal((await visitor.get(`/share/${id}/files/${secret}/download`)).status, 404);
  assert.equal((await visitor.get(`/share/${id}/files/${loose}/download`)).status, 404);
  assert.ok(!(await visitor.page(`/share/${id}`)).includes("secret.txt"));

  // Revoking through the wrong folder does nothing.
  await owner.post(`/folders/${privateFolder}/share/${id}/delete`);
  assert.equal((await visitor.get(`/share/${id}`)).status, 200);
  await owner.post(`/folders/${shared}/share/${id}/delete`);
  assert.equal((await visitor.get(`/share/${id}`)).status, 404);
});

test("only the listed durations are accepted for a share link", async () => {
  const owner = await someone();
  const folderId = idFrom(await owner.post("/folders", { name: "Photos" }));
  for (const duration of ["", "999d", "forever", "1"]) {
    assert.equal((await owner.post(`/folders/${folderId}/share`, { duration })).status, 400, duration);
  }
  assert.equal(await prisma.shareLink.count(), 0);
});

// ---------- safety ----------

test("names that look like HTML are shown as text", async () => {
  const tab = await someone({ ...naledi, name: "<b>Naledi</b>" });
  const folderId = idFrom(await tab.post("/folders", { name: "<script>alert(1)</script>" }));
  await tab.upload("<img src=x onerror=alert(1)>.txt", "x", { folderId });
  const html = (await tab.page("/folders")) + (await tab.page(`/folders/${folderId}`));
  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.ok(!html.includes("<img src=x"));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
});

test("local storage refuses a key that climbs out of its folder", async () => {
  const storage = createLocalStorage(uploadDir);
  await assert.rejects(storage.save("../outside.txt", Buffer.from("x")), /leaves the uploads folder/);
  await assert.rejects(storage.read("../../etc/passwd"), /leaves the uploads folder/);
});

// ---------- the cloud store, against a stand-in for fetch ----------

test("the Supabase store sends the right requests (not run against a real Supabase project)", async () => {
  const calls = [];
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url, method: options.method ?? "GET", headers: options.headers });
    return new Response(options.method ? "{}" : "the bytes", { status: 200 });
  };
  const storage = createSupabaseStorage({ url: "https://example.supabase.co/", bucket: "files", serviceKey: "test-key", fetch: fakeFetch });

  const saved = await storage.save("1/abc def", Buffer.from("x"), "text/plain");
  assert.equal(saved.url, "https://example.supabase.co/storage/v1/object/files/1/abc%20def");
  let text = "";
  for await (const chunk of await storage.read("1/abc def")) text += chunk;
  assert.equal(text, "the bytes");
  await storage.remove("1/abc def");

  assert.deepEqual(calls.map((call) => call.method), ["POST", "GET", "DELETE"]);
  assert.ok(calls.every((call) => call.url === saved.url && call.headers.Authorization === "Bearer test-key"));
  assert.throws(() => createSupabaseStorage({ url: "", bucket: "", serviceKey: "" }), /needs SUPABASE_URL/);
});
