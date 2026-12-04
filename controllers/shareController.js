import { NotFoundError, toId } from "./errors.js";
import { sendDownload } from "./fileController.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The public side of a share link. No login. The random id in the address
// is the only key, and it stops working when the link expires.
export function makeShareController(prisma, storage, { now = () => new Date() } = {}) {
  async function findShare(req) {
    const id = String(req.params.shareId);
    // An unknown link, a revoked one and an expired one all look the same.
    const share = UUID.test(id)
      ? await prisma.shareLink.findFirst({ where: { id, expiresAt: { gt: now() } }, include: { folder: true } })
      : null;
    if (!share) throw new NotFoundError("That share link does not exist or has expired.");
    return share;
  }

  async function showShare(req, res) {
    const share = await findShare(req);
    const files = await prisma.file.findMany({ where: { folderId: share.folderId }, orderBy: { name: "asc" } });
    res.set("Referrer-Policy", "no-referrer"); // the address is the secret, do not pass it on
    res.render("share", { title: share.folder.name, share, files });
  }

  async function downloadSharedFile(req, res) {
    const share = await findShare(req);
    // The file must be in the shared folder. A link to one folder is not a
    // link to the owner's other files.
    const file = await prisma.file.findFirst({ where: { id: toId(req.params.fileId), folderId: share.folderId } });
    if (!file) throw new NotFoundError("That file does not exist.");
    await sendDownload(res, storage, file);
  }

  return { showShare, downloadSharedFile };
}
