# File Uploader

A small personal file store, built with Express, Prisma and Passport for
[The Odin Project](https://www.theodinproject.com/lessons/nodejs-file-uploader).

![The My files page with three folders and the upload form](docs/screenshot.jpg)

Sign up, make folders, upload files into them, look at a file's details,
download it, and share a folder with a link that stops working after a
number of days.

## What it does

- **Accounts.** Sign up and log in with Passport. Sessions are rows in the
  database, written by the Prisma session store.
- **Folders.** Create, view, rename and delete. Deleting a folder deletes
  the files in it, and the confirm page says so.
- **Files.** Upload with multer, into a folder or outside one. A details
  page shows name, size and upload time, with a download button.
- **Validation.** Files over 5 MB are refused. Only listed types are
  allowed: images, PDFs, text, spreadsheets, documents and zip files.
- **Share links** (the extra credit). Choose 1, 3, 7, 10 or 30 days and get
  a link like `/share/c758c495-0705-44c6-8bab-6635fd12cf81` that anyone can
  open without an account, until it expires or you stop it.

## Where the files are kept

The app only knows three functions: save, read and remove. Which store is
behind them is chosen by the environment.

| Store | When | State |
| --- | --- | --- |
| A folder on this machine | By default | Used and tested |
| Supabase Storage | `STORAGE=supabase` | **Written but never run against a real Supabase project.** It needs an account. It is tested only against a stand-in for `fetch` |

With the Supabase store, the file's address is saved in the database as the
brief asks. The bucket should be private. The app fetches the file itself,
so its own checks still decide who may download.

## How it keeps things safe

- Every folder and file lookup includes the owner's id. Someone else's
  things are simply not found.
- The name a user gives a file is only ever displayed. The place its bytes
  are kept is a random key the app makes up.
- Downloads are always sent as attachments with `nosniff`, so a browser
  saves them and never runs them.
- A share link opens one folder. It cannot be used to reach the owner's
  other files.
- Passwords are bcrypt hashes. The session cookie is `HttpOnly`,
  `SameSite=Lax`, and `Secure` in production.

## The data

The models are in `prisma/schema.prisma`: `User`, `Session`, `Folder`,
`File` and `ShareLink`.

## Running it

It needs a PostgreSQL server.

```sh
npm install                # also generates the Prisma client
createdb file_uploader
cp .env.sample .env        # then fill it in
npx prisma migrate deploy  # creates the tables
npm run dev                # http://localhost:3000
npm test                   # 24 tests, in a database and a folder of their own
```

After changing `prisma/schema.prisma`, run
`npx prisma migrate dev --name <what changed>` in a real terminal.

## How it is laid out

| Path | Job |
| --- | --- |
| `app.js` | Builds the Express app: session, Passport, routes |
| `prisma/` | The schema and its migrations |
| `lib/prisma.js` | Makes the Prisma Client |
| `lib/files.js` | The upload rules and file name helpers |
| `storage/` | The local and Supabase stores |
| `auth/` | Passport setup and the login guards |
| `routes/router.js` | Every route |
| `controllers/` | Accounts, folders, files and public share pages |
| `views/` | EJS templates |

## Deploying

Set `DATABASE_URL`, `SESSION_SECRET` and `NODE_ENV=production` on the host,
plus the Supabase variables. A host's own disk is usually wiped on each
deploy, so local storage is for development only. Run
`npx prisma migrate deploy` against the hosted database once.
