// Passport, set up for logging in with an email and a password.
import passportModule from "passport";
import { Strategy as LocalStrategy } from "passport-local";
import bcrypt from "bcryptjs";

// Compared against when the email is unknown, so a wrong email takes as
// long to refuse as a wrong password.
const DUMMY_HASH = bcrypt.hashSync("no such user", 10);

// What the rest of the app may know about a user. No password hash.
const SAFE = { id: true, email: true, name: true };

export function makePassport(prisma) {
  const passport = new passportModule.Passport();

  passport.use(
    new LocalStrategy({ usernameField: "email" }, async (email, password, done) => {
      try {
        const user = await prisma.user.findUnique({ where: { email: String(email).trim().toLowerCase() } });
        const match = await bcrypt.compare(password, user ? user.passwordHash : DUMMY_HASH);
        if (!user || !match) return done(null, false, { message: "That email and password do not match an account." });
        return done(null, { id: user.id, email: user.email, name: user.name });
      } catch (error) {
        return done(error);
      }
    }),
  );

  passport.serializeUser((user, done) => done(null, user.id));
  passport.deserializeUser(async (id, done) => {
    try {
      done(null, (await prisma.user.findUnique({ where: { id }, select: SAFE })) ?? false);
    } catch (error) {
      done(error);
    }
  });

  return passport;
}
