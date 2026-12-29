import { GraphQLError, defaultFieldResolver, getDirectiveValues, isObjectType } from 'graphql';

/** Scope granting every permission, intended for administrators and local tools. */
export const WILDCARD_SCOPE = '*';

/**
 * Explains why `principal` may not use something protected by `scopes`, or
 * returns null when access is allowed. All listed scopes are required; an
 * undefined policy denies everyone, so forgetting one never exposes data.
 *
 * @returns {{ code: 'UNAUTHENTICATED' | 'FORBIDDEN', message: string } | null}
 */
export function findAccessViolation(principal, scopes) {
  if (!principal) return { code: 'UNAUTHENTICATED', message: 'Authentication is required.' };
  if (!scopes) return { code: 'FORBIDDEN', message: 'No authorization policy allows this access.' };

  const granted = principal.scopes;
  if (!Array.isArray(granted) || granted.some((scope) => typeof scope !== 'string' || scope === '')) {
    return { code: 'FORBIDDEN', message: 'Invalid principal scopes.' };
  }
  if (granted.includes(WILDCARD_SCOPE)) return null;
  const missing = scopes.filter((scope) => !granted.includes(scope));
  return missing.length > 0 ? { code: 'FORBIDDEN', message: `Missing required scope: ${missing.join(', ')}.` } : null;
}

function guard(resolve, scopes) {
  return (parent, args, context, info) => {
    const violation = findAccessViolation(context?.principal, scopes);
    if (violation) throw new GraphQLError(violation.message, { extensions: { code: violation.code } });
    return resolve(parent, args, context, info);
  };
}

/**
 * Enforces the `@auth(scopes: [...])` directives of `schema` in place. Root
 * fields without a policy are denied. `extraPolicies` covers fields that are
 * generated rather than declared, keyed as `Type.field`.
 */
export function applyAuthPolicies(schema, extraPolicies = {}) {
  const directive = schema.getDirective('auth');
  const subscriptionType = schema.getSubscriptionType();
  const rootTypes = new Set([schema.getQueryType(), schema.getMutationType(), subscriptionType]);

  for (const type of Object.values(schema.getTypeMap())) {
    if (!isObjectType(type) || type.name.startsWith('__')) continue;

    for (const field of Object.values(type.getFields())) {
      const declared = field.astNode ? getDirectiveValues(directive, field.astNode)?.scopes : undefined;
      const scopes = declared ?? extraPolicies[`${type.name}.${field.name}`];
      if (!scopes && !rootTypes.has(type)) continue;

      // Subscriptions are checked once, before the event source is opened.
      if (type === subscriptionType) field.subscribe = guard(field.subscribe, scopes);
      else field.resolve = guard(field.resolve ?? defaultFieldResolver, scopes);
    }
  }
  return schema;
}
