import { buildSubgraphSchema } from '@apollo/subgraph';
import { parse } from 'graphql';

import { applyAuthPolicies } from './auth/policy.js';
import { loadersFor } from './data/loaders.js';
import { resolvers } from './resolvers.js';
import { typeDefs } from './schema.js';

const federationTypeDefs = /* GraphQL */ `
  extend schema @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key"])

  extend type User @key(fields: "id")
  extend type Post @key(fields: "id")
`;

// `_entities` can return either type, whatever the client selected, so it
// needs both scopes. `_service` exposes the full schema, like introspection.
const FEDERATION_POLICIES = {
  'Query._entities': ['users:read', 'posts:read'],
  'Query._service': ['schema:read'],
};

/**
 * Variant of `createSchema` that can join an Apollo Federation 2 supergraph:
 * other subgraphs can reference and extend User and Post by id.
 */
export function createSubgraphSchema({ authRequired = false } = {}) {
  const schema = buildSubgraphSchema({
    typeDefs: [parse(typeDefs), parse(federationTypeDefs)],
    resolvers: {
      ...resolvers,
      User: { ...resolvers.User, __resolveReference: ({ id }, context) => loadersFor(context).userById.load(id) },
      Post: { ...resolvers.Post, __resolveReference: ({ id }, context) => loadersFor(context).postById.load(id) },
    },
  });
  return authRequired ? applyAuthPolicies(schema, FEDERATION_POLICIES) : schema;
}
