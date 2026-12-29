import { GraphQLError } from 'graphql';

/**
 * Apollo plugin rejecting operations with HTTP 400 before any resolver runs.
 * It uses `didResolveOperation` because variables are needed to estimate the
 * cost, and because errors thrown there keep their `extensions.code`.
 */
export function createOperationGuardPlugin({ checkLimits, persistedOperations }) {
  return {
    async requestDidStart() {
      return {
        async didResolveOperation({ source, document, request }) {
          const error =
            persistedOperations?.check(source) ??
            checkLimits({ document, operationName: request.operationName, variables: request.variables });
          if (error) {
            throw new GraphQLError(error.message, { extensions: { ...error.extensions, http: { status: 400 } } });
          }
        },
      };
    },
  };
}
