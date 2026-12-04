import { Router } from "express";
import { mustBeLoggedIn, mustBeLoggedOut } from "../auth/guards.js";

export function makeRouter({ auth, folders, files, shares }) {
  const router = Router();

  // Anyone
  router.get("/", (req, res) => (req.isAuthenticated() ? res.redirect("/folders") : res.render("index", { title: "Welcome" })));
  router.get("/share/:shareId", shares.showShare);
  router.get("/share/:shareId/files/:fileId/download", shares.downloadSharedFile);

  // Only when logged out
  router.get("/sign-up", mustBeLoggedOut, auth.signUpForm);
  router.post("/sign-up", mustBeLoggedOut, auth.signUp);
  router.get("/log-in", mustBeLoggedOut, auth.logInForm);
  router.post("/log-in", mustBeLoggedOut, auth.logIn);

  // Everything below needs a login.
  router.use(mustBeLoggedIn);
  router.post("/log-out", auth.logOut);

  router.get("/folders", folders.listFolders);
  router.post("/folders", folders.createFolder);
  router.get("/folders/:id", folders.showFolder);
  router.get("/folders/:id/edit", folders.editFolderForm);
  router.post("/folders/:id/edit", folders.updateFolder);
  router.get("/folders/:id/delete", folders.deleteFolderForm);
  router.post("/folders/:id/delete", folders.deleteFolder);
  router.post("/folders/:id/share", folders.createShare);
  router.post("/folders/:id/share/:shareId/delete", folders.revokeShare);

  // The guard runs before multer, so a stranger's upload is never read.
  router.post("/files", files.receiveUpload, files.uploadFile);
  router.get("/files/:id", files.showFile);
  router.get("/files/:id/download", files.downloadFile);
  router.post("/files/:id/delete", files.deleteFile);

  return router;
}
