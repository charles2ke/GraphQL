/**
 * Opaque pagination cursors. A cursor names the last item of a page, so pages
 * stay stable when records are added or removed before it. Only web-standard
 * APIs are used because the playground also runs this module in the browser.
 */

export class InvalidCursorError extends Error {}

/** `kind` keeps a cursor of one collection from being used with another. */
export function encodeCursor(kind, id) {
  return btoa(`${kind}:${encodeURIComponent(id)}`);
}

/** Returns the id in the cursor; throws InvalidCursorError when it is malformed. */
export function decodeCursor(kind, cursor) {
  try {
    const decoded = atob(cursor);
    if (decoded.startsWith(`${kind}:`)) return decodeURIComponent(decoded.slice(kind.length + 1));
  } catch {
    // Not base64 or not URI-encoded: reported below like any other bad cursor.
  }
  throw new InvalidCursorError('after must be a cursor returned by this field');
}
