import { parse, type Node } from 'acorn';

type SyntaxNode = Node & Record<string, any>;
interface Scope { parent?: Scope; names: Set<string>; functionScope: boolean }

/** Only rewrite references to browser globals. Strings, object keys and local bindings stay intact. */
export function adaptPrototypeScript(source: string, module = false): string {
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: module ? 'module' : 'script',
    allowReturnOutsideFunction: !module }) as SyntaxNode;
  const scopes = new WeakMap<SyntaxNode, Scope>();
  const bindings = new WeakSet<SyntaxNode>();
  const root: Scope = { names: new Set(), functionScope: true };
  const globals = new Set(['location', 'localStorage', 'sessionStorage']);

  function children(node: SyntaxNode): SyntaxNode[] {
    return Object.values(node).flatMap(value => Array.isArray(value)
      ? value.filter(item => item && typeof item.type === 'string')
      : value && typeof value.type === 'string' ? [value] : []);
  }

  function bind(pattern: SyntaxNode | null, scope: Scope) {
    if (!pattern) return;
    if (pattern.type === 'Identifier') { scope.names.add(pattern.name); bindings.add(pattern); return; }
    if (pattern.type === 'AssignmentPattern') { bind(pattern.left, scope); return; }
    if (pattern.type === 'Property') { bind(pattern.value, scope); return; }
    for (const child of children(pattern)) bind(child, scope);
  }

  function collect(node: SyntaxNode, parentScope: Scope) {
    let scope = parentScope;
    if (/^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(node.type)) {
      if (node.type === 'FunctionDeclaration') bind(node.id, parentScope);
      scope = { parent: parentScope, names: new Set(), functionScope: true };
      bind(node.id, scope);
      for (const param of node.params) bind(param, scope);
    } else if (['BlockStatement', 'CatchClause', 'ForStatement', 'ForInStatement', 'ForOfStatement', 'SwitchStatement'].includes(node.type)) {
      scope = { parent: parentScope, names: new Set(), functionScope: false };
      if (node.type === 'CatchClause') bind(node.param, scope);
    }
    scopes.set(node, scope);
    if (node.type === 'VariableDeclaration') {
      let target = scope;
      if (node.kind === 'var') while (!target.functionScope && target.parent) target = target.parent;
      for (const declaration of node.declarations) bind(declaration.id, target);
    }
    if (node.type === 'ClassDeclaration' || node.type === 'ImportSpecifier' ||
        node.type === 'ImportDefaultSpecifier' || node.type === 'ImportNamespaceSpecifier') bind(node.id ?? node.local, scope);
    for (const child of children(node)) collect(child, scope);
  }
  collect(ast, root);

  function isBound(name: string, scope: Scope | undefined): boolean {
    for (let current = scope; current; current = current.parent) if (current.names.has(name)) return true;
    return false;
  }

  const edits = new Map<number, { end: number; value: string }>();
  function visit(node: SyntaxNode, parent?: SyntaxNode, key?: string) {
    const scope = scopes.get(node);
    let globalName = '';
    if (node.type === 'MemberExpression' && node.object.type === 'Identifier' &&
        ['window', 'self', 'globalThis', 'document'].includes(node.object.name) && !isBound(node.object.name, scope)) {
      const name = node.computed ? node.property.value : node.property.name;
      if (globals.has(name)) globalName = name;
    } else if (node.type === 'Identifier' && globals.has(node.name) && !bindings.has(node) && !isBound(node.name, scope)) {
      const propertyKey = parent && ((parent.type === 'MemberExpression' && key === 'property' && !parent.computed) ||
        (['Property', 'MethodDefinition', 'PropertyDefinition'].includes(parent.type) && key === 'key' && !parent.computed));
      if (!propertyKey && key !== 'label') globalName = node.name;
    }
    if (globalName) {
      const assignment = parent?.type === 'AssignmentExpression' && parent.left === node && globalName === 'location';
      const shorthand = parent?.type === 'Property' && parent.shorthand && key === 'value';
      edits.set(node.start, { end: node.end,
        value: (shorthand ? globalName + ': ' : '') + 'window.__PS_PROTOTYPE__.' + globalName + (assignment ? '.href' : '') });
      return;
    }
    for (const [childKey, value] of Object.entries(node)) {
      if (Array.isArray(value)) {
        for (const child of value) if (child && typeof child.type === 'string') visit(child, node, childKey);
      } else if (value && typeof value.type === 'string') visit(value, node, childKey);
    }
  }
  visit(ast);
  let result = source;
  for (const [start, edit] of [...edits].sort((a, b) => b[0] - a[0])) result = result.slice(0, start) + edit.value + result.slice(edit.end);
  return result;
}
