export function mustBeLoggedIn(req, res, next) {
  if (req.isAuthenticated()) return next();
  res.redirect("/log-in");
}

export function mustBeLoggedOut(req, res, next) {
  if (!req.isAuthenticated()) return next();
  res.redirect("/folders");
}
