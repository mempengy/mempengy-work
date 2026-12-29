// Lint rules that keep one user's data away from another's (docs/user-scopes.md). `.oxlintrc.json` says which files each one reads.

const OWNERSHIP_MODULE = /(^|\/)ownership(\.[cm]?[jt]s)?$/;
const OWNER_NAMES = new Set(['currentOwnerId', 'runAsOwner', 'runUnscoped']);

/** Methods that change the Map, Set or array they are called on. */
const MUTATORS = new Set(['set', 'add', 'delete', 'clear', 'push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin']);

const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

/** A feature is set up for one user and does not ask who that is. */
const noOwnership = {
  create(context) {
    const checkSource = (node) => {
      const source = node.source?.value;
      // The app's own `ownership` only: a feature may have a file of that name, which is a relative path that stays inside it.
      const isOwnership = typeof source === 'string' && OWNERSHIP_MODULE.test(source) && /^@mempengy\/core\/|(^|\/)core\/(src\/)?/.test(source);
      if (isOwnership) {
        context.report({ node, message: 'A feature is set up for one user: it may not import `ownership`.' });
      }
    };

    return {
      ImportDeclaration: checkSource,
      ImportExpression: checkSource,
      ExportAllDeclaration: checkSource,
      ExportNamedDeclaration: checkSource,
      Identifier(node) {
        if (OWNER_NAMES.has(node.name)) {
          context.report({ node, message: `A feature is set up for one user: it may not use \`${node.name}\`.` });
        }
      }
    };
  }
};

const TYPE_WRAPPERS = new Set(['TSNonNullExpression', 'TSAsExpression', 'TSSatisfiesExpression', 'ChainExpression', 'ParenthesizedExpression']);

const isCalled = (node) => node.parent.type === 'CallExpression' && node.parent.callee === node;

/** The next node out that is, or is held by, the same thing: `x.a`, `x[b]`, `x.get(key)`, `x!`. Undefined when there is none. */
function widen(node) {
  const { parent } = node;
  if (TYPE_WRAPPERS.has(parent.type) || (parent.type === 'MemberExpression' && parent.object === node)) {
    return parent;
  }

  const isLookup = node.type === 'MemberExpression' && node.property.name === 'get' && isCalled(node);

  return isLookup ? parent : undefined;
}

/** Whether what `node` names is written to or removed where it stands. */
function isWritten(node) {
  const { parent } = node;
  const isAssigned = parent.type === 'AssignmentExpression' && parent.left === node;
  const isRemoved = parent.type === 'UnaryExpression' && parent.operator === 'delete';

  return isAssigned || isRemoved || parent.type === 'UpdateExpression';
}

/** Whether this is what `Object.assign` writes into. */
function isAssignedInto(node) {
  const { callee, arguments: callArguments } = node.parent;

  return callArguments?.[0] === node && callee?.object?.name === 'Object' && callee.property.name === 'assign';
}

/** Whether this use of a name changes what it holds, itself or anything reached through it, as in `x.get(key).add(value)`. */
function isChange(identifier) {
  for (let node = identifier; node; node = widen(node)) {
    const isMutatorCall = node.type === 'MemberExpression' && isCalled(node) && MUTATORS.has(node.property.name);
    const isMemberWritten = node !== identifier && isWritten(node);
    if (isMutatorCall || isMemberWritten) {
      return true;
    }
  }

  return isAssignedInto(identifier);
}

/** Whether a node runs after the module has loaded: it is inside a function. What runs while loading has no user. */
function isInFunction(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (FUNCTIONS.has(current.type)) {
      return true;
    }
  }

  return false;
}

/**
 * The server is one process for all of its users, so what a module holds is everyone's. State belongs in what is made for a user.
 * What another file changes is not seen here.
 */
const noModuleState = {
  create(context) {
    const checkDeclaration = (declaration) => {
      if (declaration?.type !== 'VariableDeclaration' || declaration.declare) {
        return;
      }

      for (const variable of context.sourceCode.getDeclaredVariables(declaration)) {
        const isReassignable = declaration.kind !== 'const';
        const isChanged = variable.references.some(({ identifier }) => isInFunction(identifier) && isChange(identifier));
        if (isReassignable || isChanged) {
          const what = isReassignable ? `\`${declaration.kind} ${variable.name}\`` : `\`${variable.name}\`, which this file changes,`;
          context.report({
            node: variable.identifiers[0],
            message: `Module-level state: ${what} is shared by every user. Keep it in what is made for one user, or say why it is nobody's.`
          });
        }
      }
    };

    return {
      Program(program) {
        for (const statement of program.body) {
          checkDeclaration(statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement);
        }
      }
    };
  }
};

export default { meta: { name: 'user-scopes' }, rules: { 'no-ownership': noOwnership, 'no-module-state': noModuleState } };
