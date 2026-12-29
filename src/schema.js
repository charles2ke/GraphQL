import { makeExecutableSchema } from '@graphql-tools/schema';

import { applyAuthPolicies } from './auth/policy.js';
import { resolvers } from './resolvers.js';

/** GraphQL schema definition for the demo service. */
export const typeDefs = /* GraphQL */ `
  "Requires the caller to hold every listed scope when authentication is enabled."
  directive @auth(scopes: [String!]!) on FIELD_DEFINITION

  "A person who can author posts."
  type User {
    id: ID!
    name: String!
    email: String!
    "Posts written by this user."
    posts: [Post!]! @auth(scopes: ["posts:read"])
  }

  "A piece of content written by a user."
  type Post {
    id: ID!
    title: String!
    content: String!
    "The user who wrote the post."
    author: User! @auth(scopes: ["users:read"])
  }

  "Position of a page within a cursor-paginated collection."
  type CursorPageInfo {
    hasNextPage: Boolean!
    hasPreviousPage: Boolean!
    startCursor: String
    "Pass as after to fetch the next page."
    endCursor: String
  }

  type UserEdge {
    cursor: String!
    node: User!
  }

  type UserConnection {
    edges: [UserEdge!]!
    pageInfo: CursorPageInfo!
  }

  type PostEdge {
    cursor: String!
    node: Post!
  }

  type PostConnection {
    edges: [PostEdge!]!
    pageInfo: CursorPageInfo!
  }

  "A normalized brokerage or tax account from the finance cluster."
  type Account {
    id: ID!
    name: String!
    type: String!
    currency: String!
    provider: String!
  }

  "A normalized holding/position with market value and unrealized P/L."
  type Holding {
    id: ID!
    accountId: ID!
    symbol: String!
    quantity: Float!
    averageCost: Float!
    marketPrice: Float!
    marketValue: Float!
    unrealizedPnL: Float!
  }

  "A single execution fill for an order or trade."
  type Fill {
    id: ID!
    quantity: Float!
    price: Float!
    executedAt: String!
  }

  "A normalized OpenTrading order."
  type Order {
    id: ID!
    accountId: ID!
    symbol: String!
    side: String!
    quantity: Float!
    limitPrice: Float
    status: String!
    createdAt: String!
    fills: [Fill!]!
  }

  "A normalized OpenTrading trade."
  type Trade {
    id: ID!
    accountId: ID!
    orderId: ID!
    symbol: String!
    side: String!
    quantity: Float!
    price: Float!
    status: String!
    executedAt: String!
    fills: [Fill!]!
  }

  "A Portfolio-Watcher valuation snapshot."
  type PerformanceSnapshot {
    id: ID!
    accountId: ID!
    asOf: String!
    totalValue: Float!
    cash: Float!
    marketValue: Float!
    dayPnL: Float!
    totalPnL: Float!
  }

  "A tax-relevant event derived from trading activity."
  type TaxEvent {
    id: ID!
    tradeId: ID!
    symbol: String!
    quantity: Float!
    proceeds: Float!
    costBasis: Float!
    realizedGain: Float!
    holdingPeriod: String!
    occurredAt: String!
  }

  "Actionable upstream error details returned with partial finance data."
  type FinanceUpstreamError {
    source: String!
    code: String!
    "Stable failure class: AUTH, RATE_LIMIT, TIMEOUT, NETWORK, UPSTREAM_CLIENT_ERROR, UPSTREAM_SERVER_ERROR or UNKNOWN."
    category: String!
    "HTTP status when the failure came from an upstream response."
    status: Int
    "True when retrying the request may succeed."
    retryable: Boolean!
    message: String!
  }

  "Pagination metadata for finance collections."
  type PageInfo {
    totalCount: Int!
    limit: Int!
    offset: Int!
    hasNextPage: Boolean!
    hasPreviousPage: Boolean!
    "Pass as after to fetch the next page; null when the page is empty."
    endCursor: String
  }

  "Cross-source portfolio overview composed from OpenTrading and Portfolio-Watcher."
  type PortfolioOverview {
    accounts: [Account!]!
    positions: [Holding!]!
    performance: [PerformanceSnapshot!]!
    currency: String!
    totalMarketValue: Float!
    totalUnrealizedPnL: Float!
    "Pagination metadata for the returned positions."
    pageInfo: PageInfo!
    errors: [FinanceUpstreamError!]!
  }

  "Trade/order history enriched with tax-relevant events."
  type TradeHistory {
    trades: [Trade!]!
    orders: [Order!]!
    taxEvents: [TaxEvent!]!
    "Pagination metadata for the returned trades."
    pageInfo: PageInfo!
    errors: [FinanceUpstreamError!]!
  }

  "Tax estimate summary traceable to underlying tax events."
  type TaxEstimateSummary {
    taxYear: Int!
    currency: String!
    totalProceeds: Float!
    totalCostBasis: Float!
    realizedGain: Float!
    estimatedTax: Float!
    taxRate: Float!
    events: [TaxEvent!]!
    "Pagination metadata for the returned tax events."
    pageInfo: PageInfo!
    errors: [FinanceUpstreamError!]!
  }

  type Query {
    """
    Users, optionally filtered by a case-insensitive search over name and
    email, then paginated with limit/offset. Omitting limit returns every match.
    """
    users(search: String, limit: Int, offset: Int): [User!]! @auth(scopes: ["users:read"])
    "A single user by id, or null when not found."
    user(id: ID!): User @auth(scopes: ["users:read"])
    """
    Posts, optionally filtered by author and a case-insensitive search over
    title and content, then paginated with limit/offset. Omitting limit
    returns every match.
    """
    posts(search: String, authorId: ID, limit: Int, offset: Int): [Post!]! @auth(scopes: ["posts:read"])
    "A single post by id, or null when not found."
    post(id: ID!): Post @auth(scopes: ["posts:read"])
    """
    Users in id order with cursor pagination, which stays stable while users
    are created or deleted. first must be between 1 and 100.
    """
    usersConnection(search: String, first: Int = 20, after: String): UserConnection! @auth(scopes: ["users:read"])
    "Posts in id order with cursor pagination; see usersConnection."
    postsConnection(search: String, authorId: ID, first: Int = 20, after: String): PostConnection! @auth(scopes: ["posts:read"])
    """
    Unified finance overview with accounts, positions, snapshots, and P/L.
    Date bounds (from/to, inclusive ISO-8601) apply to performance snapshots;
    limit/offset paginate the returned positions. On every finance field, after
    (pageInfo.endCursor of the previous page) can replace offset.
    """
    portfolioOverview(
      accountId: ID
      from: String
      to: String
      limit: Int
      offset: Int
      after: String
    ): PortfolioOverview! @auth(scopes: ["finance:read"])
    """
    OpenTrading trades/orders mapped to tax-break tax events.
    Trades and orders can be filtered by account, symbol, side, status, and an
    inclusive ISO-8601 execution date range, then paginated.
    """
    tradeHistory(
      accountId: ID
      symbol: String
      side: String
      status: String
      from: String
      to: String
      limit: Int
      offset: Int
      after: String
    ): TradeHistory! @auth(scopes: ["finance:read"])
    """
    Tax estimate derived from normalized trading activity. Totals always cover
    every matching event; limit/offset only paginate the returned events.
    """
    taxEstimate(
      taxYear: Int!
      accountId: ID
      symbol: String
      from: String
      to: String
      limit: Int
      offset: Int
      after: String
    ): TaxEstimateSummary! @auth(scopes: ["finance:read"])
  }

  """
  Errors use extensions.code: BAD_USER_INPUT (invalid arguments, details in
  extensions.details), NOT_FOUND (unknown id), CONFLICT (duplicate email, or
  deleting a user who still has posts), UNAUTHENTICATED (no credentials), or
  FORBIDDEN (missing scope).
  """
  type Mutation {
    "Creates a user. The name must be non-blank and the email valid and unique (case-insensitive)."
    createUser(name: String!, email: String!): User! @auth(scopes: ["users:write"])
    "Updates the provided fields of a user; omitted fields are unchanged and at least one is required."
    updateUser(id: ID!, name: String, email: String): User! @auth(scopes: ["users:write"])
    "Deletes a user that has no posts and returns the deleted user."
    deleteUser(id: ID!): User! @auth(scopes: ["users:write"])
    "Creates a post for an existing author. Title and content must be non-blank."
    createPost(title: String!, content: String!, authorId: ID!): Post! @auth(scopes: ["posts:write"])
    "Updates the provided fields of a post; omitted fields are unchanged and at least one is required."
    updatePost(id: ID!, title: String, content: String): Post! @auth(scopes: ["posts:write"])
    "Deletes a post and returns the deleted post."
    deletePost(id: ID!): Post! @auth(scopes: ["posts:write"])
  }

  "Streaming operations delivered over Server-Sent Events at /graphql/stream."
  type Subscription {
    "Emitted whenever a user is created."
    userCreated: User! @auth(scopes: ["users:read"])
    "Emitted whenever a user is updated."
    userUpdated: User! @auth(scopes: ["users:read"])
    "Emitted whenever a user is deleted, carrying the deleted user."
    userDeleted: User! @auth(scopes: ["users:read"])
    "Emitted whenever a post is created, optionally filtered by author."
    postCreated(authorId: ID): Post! @auth(scopes: ["posts:read"])
    "Emitted whenever a post is updated, optionally filtered by author."
    postUpdated(authorId: ID): Post! @auth(scopes: ["posts:read"])
    "Emitted whenever a post is deleted, carrying the deleted post, optionally filtered by author."
    postDeleted(authorId: ID): Post! @auth(scopes: ["posts:read"])
  }
`;

/**
 * Builds the executable schema. Apollo Server and the SSE streaming endpoint
 * share the same instance so subscriptions and queries stay in sync.
 *
 * With `authRequired`, the `@auth` policies are enforced against the
 * `principal` on the GraphQL context; without it they are only documentation.
 */
export function createSchema({ authRequired = false } = {}) {
  const schema = makeExecutableSchema({ typeDefs, resolvers });
  return authRequired ? applyAuthPolicies(schema) : schema;
}
