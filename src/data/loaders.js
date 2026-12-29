import DataLoader from 'dataloader';

const loadersByContext = new WeakMap();

function groupBy(records, readKey) {
  const groups = new Map();
  for (const record of records) {
    const key = readKey(record);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(record);
  }
  return groups;
}

/**
 * Loaders batching the relations between users and posts, so a nested list
 * reads the store once per level instead of once per parent.
 *
 * Caching is off on purpose: a mutation can change records midway through a
 * request, and a subscription keeps one context for as long as it is open.
 */
export function createLoaders(store) {
  const options = { cache: false };

  return {
    userById: new DataLoader(async (ids) => {
      const users = new Map(store.getUsersByIds([...new Set(ids)]).map((user) => [user.id, user]));
      return ids.map((id) => users.get(id) ?? null);
    }, options),

    postById: new DataLoader(async (ids) => {
      const posts = new Map(store.getPostsByIds([...new Set(ids)]).map((post) => [post.id, post]));
      return ids.map((id) => posts.get(id) ?? null);
    }, options),

    postsByAuthor: new DataLoader(async (authorIds) => {
      const posts = groupBy(store.listPostsByAuthors([...new Set(authorIds)]), (post) => post.authorId);
      return authorIds.map((authorId) => posts.get(authorId) ?? []);
    }, options),
  };
}

/** Loaders of one request, created on first use. */
export function loadersFor(context) {
  if (!loadersByContext.has(context)) loadersByContext.set(context, createLoaders(context.store));
  return loadersByContext.get(context);
}
