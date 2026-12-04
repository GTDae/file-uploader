import { body, validationResult, matchedData } from "express-validator";
import { NotFoundError, toId } from "./errors.js";

const validateFolder = [
  body("name").trim()
    .notEmpty().withMessage("Give the folder a name.")
    .isLength({ max: 80 }).withMessage("A folder name can be up to 80 characters."),
];

export const SHARE_DURATIONS = { "1d": 1, "3d": 3, "7d": 7, "10d": 10, "30d": 30 };
const DAY = 24 * 60 * 60 * 1000;

export function makeFolderController(prisma, storage, { now = () => new Date() } = {}) {
  // Every lookup includes ownerId. Someone else's folder is simply not found.
  async function findFolder(req) {
    const folder = await prisma.folder.findFirst({ where: { id: toId(req.params.id), ownerId: req.user.id } });
    if (!folder) throw new NotFoundError("That folder does not exist.");
    return folder;
  }

  async function homeData(userId) {
    const [folders, looseFiles] = await Promise.all([
      prisma.folder.findMany({ where: { ownerId: userId }, orderBy: { name: "asc" }, include: { _count: { select: { files: true } } } }),
      prisma.file.findMany({ where: { ownerId: userId, folderId: null }, orderBy: { uploadedAt: "desc" } }),
    ]);
    return { folders, looseFiles };
  }

  async function listFolders(req, res) {
    res.render("folders", { title: "My files", ...(await homeData(req.user.id)), errors: [], values: {} });
  }

  const createFolder = [
    validateFolder,
    async (req, res) => {
      const refuse = async (errors) =>
        res.status(400).render("folders", { title: "My files", ...(await homeData(req.user.id)), errors, values: req.body });
      const errors = validationResult(req).array();
      if (errors.length > 0) return refuse(errors);
      try {
        const folder = await prisma.folder.create({ data: { name: matchedData(req).name, ownerId: req.user.id } });
        res.redirect(`/folders/${folder.id}`);
      } catch (error) {
        if (error.code === "P2002") return refuse([{ msg: "You already have a folder with that name." }]);
        throw error;
      }
    },
  ];

  async function folderPage(req, res, { status = 200, errors = [] } = {}) {
    const folder = await findFolder(req);
    const [files, shares] = await Promise.all([
      prisma.file.findMany({ where: { folderId: folder.id }, orderBy: { uploadedAt: "desc" } }),
      // Only links that still work.
      prisma.shareLink.findMany({ where: { folderId: folder.id, expiresAt: { gt: now() } }, orderBy: { expiresAt: "asc" } }),
    ]);
    const origin = `${req.protocol}://${req.get("host")}`;
    res.status(status).render("folder", { title: folder.name, folder, files, shares, origin, durations: Object.keys(SHARE_DURATIONS), errors });
  }

  const showFolder = (req, res) => folderPage(req, res);

  async function editFolderForm(req, res) {
    const folder = await findFolder(req);
    res.render("folder-edit", { title: `Rename ${folder.name}`, folder, name: folder.name, errors: [] });
  }

  const updateFolder = [
    validateFolder,
    async (req, res) => {
      const folder = await findFolder(req);
      const refuse = (errors) =>
        res.status(400).render("folder-edit", { title: `Rename ${folder.name}`, folder, name: req.body?.name ?? "", errors });
      const errors = validationResult(req).array();
      if (errors.length > 0) return refuse(errors);
      try {
        await prisma.folder.update({ where: { id: folder.id }, data: { name: matchedData(req).name } });
        res.redirect(`/folders/${folder.id}`);
      } catch (error) {
        if (error.code === "P2002") return refuse([{ msg: "You already have a folder with that name." }]);
        throw error;
      }
    },
  ];

  async function deleteFolderForm(req, res) {
    const folder = await findFolder(req);
    const fileCount = await prisma.file.count({ where: { folderId: folder.id } });
    res.render("folder-delete", { title: `Delete ${folder.name}`, folder, fileCount });
  }

  // Deleting a folder deletes the files in it. The confirm page says so.
  async function deleteFolder(req, res) {
    const folder = await findFolder(req);
    const files = await prisma.file.findMany({ where: { folderId: folder.id }, select: { storageKey: true } });
    // The rows first. onDelete: Cascade removes the files' rows and the
    // share links with the folder. Then the bytes. If removing bytes fails,
    // the worst case is an orphan in storage, never a row pointing nowhere.
    await prisma.folder.delete({ where: { id: folder.id } });
    await Promise.allSettled(files.map((file) => storage.remove(file.storageKey)));
    res.redirect("/folders");
  }

  // ----- extra credit: share links -----

  async function createShare(req, res) {
    const folder = await findFolder(req);
    const days = SHARE_DURATIONS[req.body?.duration];
    if (!days) return folderPage(req, res, { status: 400, errors: [{ msg: "Choose how long the link should work." }] });
    await prisma.shareLink.create({ data: { folderId: folder.id, expiresAt: new Date(now().getTime() + days * DAY) } });
    res.redirect(`/folders/${folder.id}`);
  }

  async function revokeShare(req, res) {
    const folder = await findFolder(req);
    // deleteMany with both conditions: the link must belong to this folder.
    await prisma.shareLink.deleteMany({ where: { id: String(req.params.shareId), folderId: folder.id } });
    res.redirect(`/folders/${folder.id}`);
  }

  return { listFolders, createFolder, showFolder, editFolderForm, updateFolder, deleteFolderForm, deleteFolder, createShare, revokeShare };
}
