import crypto from "node:crypto";
import { pipeline } from "node:stream/promises";
import multer from "multer";
import { NotFoundError, toId } from "./errors.js";
import { MAX_FILE_BYTES, cleanFileName, isAllowedFile, attachmentHeader } from "../lib/files.js";

// Sends a stored file as a download. Used for the owner and for share links.
// The headers make the browser save the file and never show or run it,
// whatever it claims to be.
export async function sendDownload(res, storage, file) {
  let stream;
  try {
    stream = await storage.read(file.storageKey);
  } catch {
    throw new NotFoundError("That file's contents are missing from storage.");
  }
  res.set({
    "Content-Type": "application/octet-stream",
    "Content-Disposition": attachmentHeader(file.name),
    "Content-Length": String(file.size),
    "X-Content-Type-Options": "nosniff",
  });
  await pipeline(stream, res);
}

export function makeFileController(prisma, storage) {
  // multer reads a multipart form. memoryStorage hands over the bytes as a
  // buffer, so the app decides where they go. The size limit stops the
  // upload part way, before a huge file is read into memory.
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 5 } }).single("file");

  async function findFile(req) {
    const file = await prisma.file.findFirst({ where: { id: toId(req.params.id), ownerId: req.user.id }, include: { folder: true } });
    if (!file) throw new NotFoundError("That file does not exist.");
    return file;
  }

  const back = (folderId) => (folderId ? `/folders/${folderId}` : "/folders");

  function refuse(res, status, message, folderId) {
    res.status(status).render("upload-error", { title: "File not uploaded", message, back: back(folderId) });
  }

  // Runs multer by hand so its errors become a page, not a crash.
  function receiveUpload(req, res, next) {
    upload(req, res, (error) => {
      if (!error) return next();
      if (error instanceof multer.MulterError) {
        const message = error.code === "LIMIT_FILE_SIZE" ? "That file is too big. The limit is 5 MB." : "That upload was not understood. Send one file.";
        return refuse(res, 400, message);
      }
      next(error);
    });
  }

  async function uploadFile(req, res) {
    // Which folder, if any. It must be the user's own.
    let folderId = null;
    if (req.body?.folderId) {
      const folder = await prisma.folder.findFirst({ where: { id: toId(req.body.folderId), ownerId: req.user.id } });
      if (!folder) throw new NotFoundError("That folder does not exist.");
      folderId = folder.id;
    }

    if (!req.file) return refuse(res, 400, "Choose a file to upload.", folderId);
    const name = cleanFileName(req.file.originalname);
    if (!name) return refuse(res, 400, "That file has no usable name.", folderId);
    if (!isAllowedFile(name)) return refuse(res, 400, "That type of file is not allowed. Images, PDFs, text, spreadsheets, documents and zip files are.", folderId);
    if (req.file.size === 0) return refuse(res, 400, "That file is empty.", folderId);

    // The key is made here. Nothing the user typed is part of it.
    const storageKey = `${req.user.id}/${crypto.randomUUID()}`;
    const mimeType = String(req.file.mimetype || "application/octet-stream").slice(0, 120);
    const { url } = await storage.save(storageKey, req.file.buffer, mimeType);
    let file;
    try {
      file = await prisma.file.create({ data: { name, storageKey, url, size: req.file.size, mimeType, ownerId: req.user.id, folderId } });
    } catch (error) {
      await storage.remove(storageKey).catch(() => {}); // do not leave bytes with no row
      throw error;
    }
    res.redirect(`/files/${file.id}`);
  }

  async function showFile(req, res) {
    const file = await findFile(req);
    res.render("file", { title: file.name, file });
  }

  async function downloadFile(req, res) {
    await sendDownload(res, storage, await findFile(req));
  }

  async function deleteFile(req, res) {
    const file = await findFile(req);
    await prisma.file.delete({ where: { id: file.id } });
    await storage.remove(file.storageKey).catch(() => {});
    res.redirect(back(file.folderId));
  }

  return { receiveUpload, uploadFile, showFile, downloadFile, deleteFile };
}
