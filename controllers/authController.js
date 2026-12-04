import { body, validationResult, matchedData } from "express-validator";
import bcrypt from "bcryptjs";

const validateSignUp = [
  body("name").trim()
    .notEmpty().withMessage("Give your name.")
    .isLength({ max: 80 }).withMessage("A name can be up to 80 characters."),
  body("email").trim()
    .isEmail().withMessage("Give a real email address, like name@example.com.")
    .isLength({ max: 255 }).withMessage("An email can be up to 255 characters.")
    .toLowerCase(),
  body("password")
    .isLength({ min: 8 }).withMessage("Choose a password of at least 8 characters.")
    .custom((value) => Buffer.byteLength(String(value)) <= 72).withMessage("A password can be up to 72 characters."),
  body("confirmPassword")
    .custom((value, { req }) => value === req.body.password).withMessage("The two passwords do not match."),
];

export function makeAuthController(prisma, passport, { saltRounds = 10 } = {}) {
  const signUpForm = (req, res) => res.render("sign-up", { title: "Sign up", values: {}, errors: [] });

  const signUp = [
    validateSignUp,
    async (req, res, next) => {
      const { name, email } = req.body ?? {};
      const refuse = (errors) => res.status(400).render("sign-up", { title: "Sign up", values: { name, email }, errors });
      const errors = validationResult(req).array();
      if (errors.length > 0) return refuse(errors);

      const data = matchedData(req);
      let user;
      try {
        user = await prisma.user.create({
          data: { name: data.name, email: data.email, passwordHash: await bcrypt.hash(data.password, saltRounds) },
          select: { id: true, email: true, name: true },
        });
      } catch (error) {
        // P2002 is Prisma's code for a broken unique rule.
        if (error.code === "P2002") return refuse([{ msg: "There is already an account with that email." }]);
        throw error;
      }
      req.login(user, (error) => (error ? next(error) : res.redirect("/folders")));
    },
  ];

  const logInForm = (req, res) => res.render("log-in", { title: "Log in", email: "", errors: [] });

  function logIn(req, res, next) {
    passport.authenticate("local", (error, user, info) => {
      if (error) return next(error);
      if (!user) {
        return res.status(401).render("log-in", {
          title: "Log in",
          email: String(req.body?.email ?? ""),
          errors: [{ msg: info?.message ?? "Give your email and password." }],
        });
      }
      req.login(user, (loginError) => (loginError ? next(loginError) : res.redirect("/folders")));
    })(req, res, next);
  }

  const logOut = (req, res, next) => req.logout((error) => (error ? next(error) : res.redirect("/")));

  return { signUpForm, signUp, logInForm, logIn, logOut };
}
