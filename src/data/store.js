/**
 * In-memory data store.
 *
 * Keeping the data in memory means the service runs without any external
 * dependency (no database required). The store is intentionally tiny and
 * exposes a small, database-like API so that resolvers stay simple.
 */

/** Seed data used whenever a fresh store is created. */
export const seedUsers = [
  { id: '1', name: 'Ada Lovelace', email: 'ada@example.com' },
  { id: '2', name: 'Alan Turing', email: 'alan@example.com' },
];

export const seedPosts = [
  {
    id: '1',
    title: 'Hello GraphQL',
    content: 'A first post about querying exactly what you need.',
    authorId: '1',
  },
  {
    id: '2',
    title: 'On computable numbers',
    content: 'Notes about machines that compute.',
    authorId: '2',
  },
];

/** Lower-cased search term, or `null` when no filtering was requested. */
export function normalizeSearch(search) {
  const term = typeof search === 'string' ? search.trim().toLowerCase() : '';
  return term === '' ? null : term;
}

const containsTerm = (term, ...values) => values.some((value) => value.toLowerCase().includes(term));

/**
 * Offset/limit slice; an omitted limit returns everything after the offset.
 * `afterId` first skips every record up to that id. Ids only ever grow, so
 * this works even when the record itself has been deleted.
 */
function paginate(items, { afterId, limit, offset } = {}) {
  const candidates = afterId === undefined || afterId === null ? items : items.filter((item) => Number(item.id) > Number(afterId));
  const start = offset ?? 0;
  return limit === undefined || limit === null ? candidates.slice(start) : candidates.slice(start, start + limit);
}

/**
 * Replaces the record with `id` by a copy carrying the provided changes.
 * Records are swapped rather than mutated so payloads that were already handed
 * out (e.g. queued subscription events) keep their original values.
 */
function replaceById(records, id, changes) {
  const index = records.findIndex((record) => record.id === id);
  if (index === -1) return null;

  const defined = Object.entries(changes).filter(([, value]) => value !== undefined && value !== null);
  records[index] = { ...records[index], ...Object.fromEntries(defined) };
  return records[index];
}

function removeById(records, id) {
  const index = records.findIndex((record) => record.id === id);
  return index === -1 ? null : records.splice(index, 1)[0];
}

export function createStore() {
  const users = seedUsers.map((user) => ({ ...user }));
  const posts = seedPosts.map((post) => ({ ...post }));

  // Ids are handed out sequentially, continuing after the seed data, and are
  // never reused after a delete.
  let nextUserId = users.length + 1;
  let nextPostId = posts.length + 1;

  return {
    /** Users matching a case-insensitive name/email search, then paginated. */
    listUsers: ({ search, ...page } = {}) => {
      const term = normalizeSearch(search);
      const matching = term ? users.filter((user) => containsTerm(term, user.name, user.email)) : users;
      return paginate(matching, page);
    },
    getUser: (id) => users.find((user) => user.id === id) ?? null,
    getUsersByIds: (ids) => users.filter((user) => ids.includes(user.id)),
    /** Case-insensitive lookup used to keep emails unique. */
    findUserByEmail: (email) => {
      const normalized = String(email).trim().toLowerCase();
      return users.find((user) => user.email.toLowerCase() === normalized) ?? null;
    },
    /** Posts filtered by author and a case-insensitive title/content search, then paginated. */
    listPosts: ({ search, authorId, ...page } = {}) => {
      const term = normalizeSearch(search);
      const matching = posts.filter(
        (post) =>
          (authorId === undefined || authorId === null || post.authorId === authorId) &&
          (!term || containsTerm(term, post.title, post.content))
      );
      return paginate(matching, page);
    },
    getPost: (id) => posts.find((post) => post.id === id) ?? null,
    getPostsByIds: (ids) => posts.filter((post) => ids.includes(post.id)),
    listPostsByAuthor: (authorId) => posts.filter((post) => post.authorId === authorId),
    listPostsByAuthors: (authorIds) => posts.filter((post) => authorIds.includes(post.authorId)),

    createUser: ({ name, email }) => {
      const user = { id: String(nextUserId++), name, email };
      users.push(user);
      return user;
    },

    /** Applies the provided name/email; returns `null` for an unknown id. */
    updateUser: (id, { name, email } = {}) => replaceById(users, id, { name, email }),

    /** Removes and returns the user, or `null` for an unknown id. */
    deleteUser: (id) => removeById(users, id),

    createPost: ({ title, content, authorId }) => {
      const post = { id: String(nextPostId++), title, content, authorId };
      posts.push(post);
      return post;
    },

    /** Applies the provided title/content; returns `null` for an unknown id. */
    updatePost: (id, { title, content } = {}) => replaceById(posts, id, { title, content }),

    /** Removes and returns the post, or `null` for an unknown id. */
    deletePost: (id) => removeById(posts, id),
  };
}

/** Default store instance shared by the running server. */
export const store = createStore();
