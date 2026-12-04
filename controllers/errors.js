// Thrown when something is missing, or belongs to someone else. Both get
// the same 404, so a stranger cannot tell which ids exist.
export class NotFoundError extends Error {
  constructor(message = "That does not exist.") {
    super(message);
    this.name = "NotFoundError";
    this.statusCode = 404;
  }
}

// "12" is an id. "12abc", "1.5" and "-1" are not.
export function toId(value) {
  const id = /^\d{1,9}$/.test(String(value)) ? Number(value) : NaN;
  if (!Number.isSafeInteger(id) || id < 1) throw new NotFoundError();
  return id;
}
