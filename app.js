// File Uploader: a small personal file store with folders and share links.
// Run with: npm run dev   (see the README for the environment variables)
import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import { PrismaSessionStore } from "@quixo3/prisma-session-store";
import { makePassport } from "./auth/passport.js";
import { makeAuthController } from "./controllers/authController.js";
import { makeFolderController } from "./controllers/folderController.js";
import { makeFileController } from "./controllers/fileController.js";
import { makeShareController } from "./controllers/shareController.js";
import { makeRouter } from "./routes/router.js";
import { formatBytes } from "./lib/files.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ONE_WEEK = 7 * 24 * 60 * 60 * 1000;
const dateFormat = new Intl.DateTimeFormat("en-ZA", { dateStyle: "medium", timeStyle: "short" });

export function createApp({
  prisma,
  storage,
  sessionSecret = process.env.SESSION_SECRET,
  production = process.env.NODE_ENV === "production",
  saltRounds,
  sessionCheckPeriod = 2 * 60 * 1000,
  sessionLogger,
  now,
  log = console.error,
}) {
  if (!sessionSecret) throw new Error("SESSION_SECRET is not set. Copy .env.sample to .env and fill it in.");

  const app = express();
  const passport = makePassport(prisma);

  app.set("views", path.join(here, "views"));
  app.set("view engine", "ejs");
  if (production) app.set("trust proxy", 1);

  app.locals.formatBytes = formatBytes;
  app.locals.formatDate = (date) => dateFormat.format(date);

  app.use(express.static(path.join(here, "public")));
  app.use(
    session({
      // Sessions are rows in the Session table, written through Prisma.
      store: new PrismaSessionStore(prisma, { checkPeriod: sessionCheckPeriod, dbRecordIdIsSessionId: true, logger: sessionLogger }),
      secret: sessionSecret,
      resave: false,
      saveUninitialized: false,
      cookie: { maxAge: ONE_WEEK, httpOnly: true, sameSite: "lax", secure: production },
    }),
  );
  app.use(passport.session());
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => {
    res.locals.currentUser = req.user;
    next();
  });

  app.use(
    "/",
    makeRouter({
      auth: makeAuthController(prisma, passport, { saltRounds }),
      folders: makeFolderController(prisma, storage, { now }),
      files: makeFileController(prisma, storage),
      shares: makeShareController(prisma, storage, { now }),
    }),
  );

  app.use((req, res) => {
    res.status(404).render("error", { title: "Page not found", message: "There is no page at that address." });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (!err.statusCode) log(err);
    if (res.headersSent) return res.destroy(); // a download failed part way
    const status = err.statusCode ?? 500;
    res.status(status).render("error", {
      title: status === 404 ? "Not found" : "Something went wrong",
      message: err.statusCode ? err.message : "The server hit a problem. Please try again.",
    });
  });

  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { createPrisma } = await import("./lib/prisma.js");
  const { createStorage } = await import("./storage/index.js");
  const storage = createStorage();
  const PORT = process.env.PORT || 3000;
  createApp({ prisma: createPrisma(), storage }).listen(PORT, (error) => {
    if (error) throw error;
    console.log(`File Uploader listening on port ${PORT}, keeping files in ${storage.name} storage`);
  });
}
