import {
  GraphQLError,
  Kind,
  getNamedType,
  getNullableType,
  getOperationAST,
  isCompositeType,
  isListType,
  valueFromASTUntyped,
} from 'graphql';

export const DEFAULT_MAX_COMPLEXITY = 2000;
export const DEFAULT_MAX_ALIASES = 15;

// Assumed length of lists without a requested page size.
const ASSUMED_LIST_SIZE = 25;
const PAGE_SIZE_ARGUMENTS = ['limit', 'first'];
// Fields that call the finance upstreams cost more than reading the store.
const UPSTREAM_COST = 10;
const UPSTREAM_FIELDS = new Set(['portfolioOverview', 'tradeHistory', 'taxEstimate']);
// Lists below a paged object whose length its page size controls, by parent type.
const PAGED_LISTS = {
  UserConnection: ['edges'],
  PostConnection: ['edges'],
  PortfolioOverview: ['positions'],
  TradeHistory: ['trades', 'orders', 'taxEvents'],
  TaxEstimateSummary: ['events'],
};

/** Variables as execution will see them, including defaults for omitted ones. */
function withDefaults(operation, variables) {
  // No prototype: `constructor` and `toString` are valid variable names.
  const values = Object.assign(Object.create(null), variables);
  for (const { variable, defaultValue } of operation.variableDefinitions ?? []) {
    const name = variable.name.value;
    if (values[name] === undefined && defaultValue) values[name] = valueFromASTUntyped(defaultValue);
  }
  return values;
}

/** Number of items a field was asked for, or undefined when it does not say. */
function requestedSize(node, fieldDefinition, variables) {
  const readArgument = (name) => {
    const argument = node.arguments?.find((candidate) => candidate.name.value === name);
    const value = argument && valueFromASTUntyped(argument.value, variables);
    return value ?? fieldDefinition.args.find((candidate) => candidate.name === name)?.defaultValue;
  };

  // Federation: `_entities` returns one item per representation.
  const representations = readArgument('representations');
  if (Array.isArray(representations)) return representations.length;

  const size = PAGE_SIZE_ARGUMENTS.map(readArgument).find((value) => Number.isFinite(value));
  return size === undefined ? undefined : Math.max(0, size);
}

/**
 * Estimates the work of a validated operation before it runs.
 *
 * Every object costs 1 and lists multiply the cost of their items by the
 * requested page size. The size also applies to the lists it pages directly
 * below that object, such as `edges` or `trades` (see PAGED_LISTS). Scalars are free and introspection is
 * not counted. Fragments are memoized, so repeated spreads stay linear.
 */
export function measureOperation({ schema, document, operationName, variables }) {
  const operation = getOperationAST(document, operationName);
  if (!operation) return { cost: 0, aliases: 0 };

  const values = withDefaults(operation, variables);
  const fragments = new Map(
    document.definitions.filter(({ kind }) => kind === Kind.FRAGMENT_DEFINITION).map((node) => [node.name.value, node])
  );
  const measuredFragments = new Map();

  function measureFragment(name, inheritedSize) {
    const key = `${inheritedSize}:${name}`;
    if (!measuredFragments.has(key)) {
      const { selectionSet, typeCondition } = fragments.get(name);
      measuredFragments.set(key, measureSelections(selectionSet, schema.getType(typeCondition.name.value), inheritedSize));
    }
    return measuredFragments.get(key);
  }

  function measureField(node, parentType, inheritedSize) {
    const aliases = node.alias ? 1 : 0;
    const definition = node.name.value.startsWith('__') ? undefined : parentType.getFields()[node.name.value];
    const type = definition && getNamedType(definition.type);
    if (!isCompositeType(type)) return { cost: 0, aliases };

    const isList = isListType(getNullableType(definition.type));
    const size = requestedSize(node, definition, values);
    const children = measureSelections(node.selectionSet, type, isList ? undefined : size);
    const ownCost = 1 + (parentType === schema.getQueryType() && UPSTREAM_FIELDS.has(node.name.value) ? UPSTREAM_COST : 0);
    const pageSize = PAGED_LISTS[parentType.name]?.includes(node.name.value) ? inheritedSize : undefined;
    const items = isList ? (size ?? pageSize ?? ASSUMED_LIST_SIZE) * (1 + children.cost) : children.cost;
    return { cost: ownCost + items, aliases: aliases + children.aliases };
  }

  function measureSelections(selectionSet, parentType, inheritedSize) {
    const total = { cost: 0, aliases: 0 };
    for (const selection of selectionSet.selections) {
      let measured;
      if (selection.kind === Kind.FIELD) measured = measureField(selection, parentType, inheritedSize);
      else if (selection.kind === Kind.FRAGMENT_SPREAD) measured = measureFragment(selection.name.value, inheritedSize);
      else {
        const type = selection.typeCondition ? schema.getType(selection.typeCondition.name.value) : parentType;
        measured = measureSelections(selection.selectionSet, type, inheritedSize);
      }
      // Saturating keeps huge sizes from turning into Infinity or NaN.
      total.cost = Math.min(total.cost + measured.cost, Number.MAX_SAFE_INTEGER);
      total.aliases = Math.min(total.aliases + measured.aliases, Number.MAX_SAFE_INTEGER);
    }
    return total;
  }

  return measureSelections(operation.selectionSet, schema.getRootType(operation.operation), undefined);
}

/**
 * Returns a check for validated operations that yields a GraphQLError when a
 * limit is exceeded and null otherwise. Shared by Apollo, the SSE endpoint and
 * the in-browser playground.
 */
export function createOperationLimiter({
  schema,
  maxComplexity = DEFAULT_MAX_COMPLEXITY,
  maxAliases = DEFAULT_MAX_ALIASES,
}) {
  return ({ document, operationName, variables }) => {
    const { cost, aliases } = measureOperation({ schema, document, operationName, variables });

    if (aliases > maxAliases) {
      return new GraphQLError(`Operation uses ${aliases} aliases, which exceeds the maximum of ${maxAliases}.`, {
        extensions: { code: 'TOO_MANY_ALIASES' },
      });
    }
    if (cost > maxComplexity) {
      return new GraphQLError(`Operation has complexity ${cost}, which exceeds the maximum of ${maxComplexity}.`, {
        extensions: { code: 'QUERY_TOO_COMPLEX' },
      });
    }
    return null;
  };
}
