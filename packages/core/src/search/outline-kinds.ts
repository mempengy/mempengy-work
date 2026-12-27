/** Which syntax nodes make up a file's outline, by extension. */

export interface OutlineSpec {
  lang: string;
  kinds: readonly [kind: string, astKind: string][];
}

const TS_KINDS: readonly [string, string][] = [
  ['function', 'function_declaration'],
  ['class', 'class_declaration'],
  ['interface', 'interface_declaration'],
  ['type', 'type_alias_declaration'],
  ['enum', 'enum_declaration'],
  ['method', 'method_definition']
];
const JS_KINDS: readonly [string, string][] = [
  ['function', 'function_declaration'],
  ['class', 'class_declaration'],
  ['method', 'method_definition']
];
const JAVA_KINDS: readonly [string, string][] = [
  ['class', 'class_declaration'],
  ['interface', 'interface_declaration'],
  ['enum', 'enum_declaration'],
  ['record', 'record_declaration'],
  ['method', 'method_declaration'],
  ['constructor', 'constructor_declaration']
];
const C_KINDS: readonly [string, string][] = [
  ['function', 'function_definition'],
  ['struct', 'struct_specifier'],
  ['enum', 'enum_specifier']
];
const CPP_KINDS: readonly [string, string][] = [
  ['function', 'function_definition'],
  ['class', 'class_specifier'],
  ['struct', 'struct_specifier'],
  ['enum', 'enum_specifier']
];

export const OUTLINE_BY_EXT: Record<string, OutlineSpec> = {
  '.ts': { lang: 'TypeScript', kinds: TS_KINDS },
  '.mts': { lang: 'TypeScript', kinds: TS_KINDS },
  '.cts': { lang: 'TypeScript', kinds: TS_KINDS },
  '.tsx': { lang: 'Tsx', kinds: TS_KINDS },
  '.js': { lang: 'JavaScript', kinds: JS_KINDS },
  '.mjs': { lang: 'JavaScript', kinds: JS_KINDS },
  '.cjs': { lang: 'JavaScript', kinds: JS_KINDS },
  '.jsx': { lang: 'JavaScript', kinds: JS_KINDS },
  '.py': {
    lang: 'Python',
    kinds: [
      ['class', 'class_definition'],
      ['function', 'function_definition']
    ]
  },
  '.java': { lang: 'Java', kinds: JAVA_KINDS },
  '.kt': {
    lang: 'Kotlin',
    kinds: [
      ['class', 'class_declaration'],
      ['object', 'object_declaration'],
      ['function', 'function_declaration']
    ]
  },
  '.kts': {
    lang: 'Kotlin',
    kinds: [
      ['class', 'class_declaration'],
      ['object', 'object_declaration'],
      ['function', 'function_declaration']
    ]
  },
  '.go': {
    lang: 'Go',
    kinds: [
      ['function', 'function_declaration'],
      ['method', 'method_declaration'],
      ['type', 'type_spec']
    ]
  },
  '.rs': {
    lang: 'Rust',
    kinds: [
      ['function', 'function_item'],
      ['struct', 'struct_item'],
      ['enum', 'enum_item'],
      ['trait', 'trait_item'],
      ['impl', 'impl_item']
    ]
  },
  '.c': { lang: 'C', kinds: C_KINDS },
  '.h': { lang: 'C', kinds: C_KINDS },
  '.cpp': { lang: 'Cpp', kinds: CPP_KINDS },
  '.cc': { lang: 'Cpp', kinds: CPP_KINDS },
  '.cxx': { lang: 'Cpp', kinds: CPP_KINDS },
  '.hpp': { lang: 'Cpp', kinds: CPP_KINDS },
  '.cs': {
    lang: 'CSharp',
    kinds: [
      ['class', 'class_declaration'],
      ['interface', 'interface_declaration'],
      ['struct', 'struct_declaration'],
      ['enum', 'enum_declaration'],
      ['method', 'method_declaration']
    ]
  },
  '.rb': {
    lang: 'Ruby',
    kinds: [
      ['class', 'class'],
      ['module', 'module'],
      ['method', 'method']
    ]
  },
  '.swift': {
    lang: 'Swift',
    kinds: [
      ['class', 'class_declaration'],
      ['protocol', 'protocol_declaration'],
      ['function', 'function_declaration']
    ]
  },
  '.php': {
    lang: 'Php',
    kinds: [
      ['class', 'class_declaration'],
      ['interface', 'interface_declaration'],
      ['trait', 'trait_declaration'],
      ['function', 'function_definition'],
      ['method', 'method_declaration']
    ]
  }
};
