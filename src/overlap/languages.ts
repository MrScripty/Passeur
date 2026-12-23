/** Which syntax defines a symbol, per language. Supporting another language means adding it here. */

/**
 * - callable: its body can change without affecting users, its other parts cannot
 * - value: the same, with its initial value in place of a body
 * - type: any part of it can affect users
 * - scope: only names what is inside it
 */
export type Role = "callable" | "value" | "type" | "scope";

export type Language = Readonly<{
  /** Files of one family can use each other's symbols. */
  family: string;
  grammar: string;
  symbols: Readonly<Record<string, Role>>;
  /** Parse only the contents of <script> elements. */
  embedded?: true;
}>;

const SCRIPT: Language["symbols"] = {
  function_declaration: "callable",
  generator_function_declaration: "callable",
  function_signature: "callable",
  method_definition: "callable",
  abstract_method_signature: "callable",
  class_declaration: "type",
  abstract_class_declaration: "type",
  interface_declaration: "type",
  type_alias_declaration: "type",
  enum_declaration: "type",
  internal_module: "scope",
  public_field_definition: "value",
  field_definition: "value",
  variable_declarator: "value",
};

const script = (grammar: string): Language => ({ family: "script", grammar, symbols: SCRIPT });
const cpp: Language = {
  family: "cpp",
  grammar: "cpp",
  symbols: {
    function_definition: "callable",
    declaration: "value",
    field_declaration: "type",
    class_specifier: "type",
    struct_specifier: "type",
    union_specifier: "type",
    enum_specifier: "type",
    alias_declaration: "type",
    type_definition: "type",
    preproc_def: "value",
    preproc_function_def: "callable",
    namespace_definition: "scope",
  },
};
const embedded: Language = { ...script("typescript"), embedded: true };
const shell: Language = { family: "shell", grammar: "bash", symbols: { function_definition: "callable" } };
const ruby: Language = {
  family: "ruby",
  grammar: "ruby",
  symbols: {
    method: "callable",
    singleton_method: "callable",
    class: "type",
    module: "scope",
    assignment: "value",
  },
};

const byExtension: Readonly<Record<string, Language>> = {
  ts: script("typescript"),
  mts: script("typescript"),
  cts: script("typescript"),
  tsx: script("tsx"),
  js: script("javascript"),
  mjs: script("javascript"),
  cjs: script("javascript"),
  jsx: script("javascript"),
  svelte: embedded,
  vue: embedded,
  py: {
    family: "python",
    grammar: "python",
    symbols: { function_definition: "callable", class_definition: "type", assignment: "value" },
  },
  rs: {
    family: "rust",
    grammar: "rust",
    symbols: {
      function_item: "callable",
      function_signature_item: "callable",
      struct_item: "type",
      enum_item: "type",
      union_item: "type",
      trait_item: "type",
      type_item: "type",
      macro_definition: "type",
      const_item: "value",
      static_item: "value",
      impl_item: "scope",
      mod_item: "scope",
    },
  },
  go: {
    family: "go",
    grammar: "go",
    symbols: {
      function_declaration: "callable",
      method_declaration: "callable",
      type_spec: "type",
      type_alias: "type",
      const_spec: "value",
      var_spec: "value",
    },
  },
  java: {
    family: "java",
    grammar: "java",
    symbols: {
      class_declaration: "type",
      interface_declaration: "type",
      enum_declaration: "type",
      record_declaration: "type",
      annotation_type_declaration: "type",
      method_declaration: "callable",
      constructor_declaration: "callable",
      variable_declarator: "value",
    },
  },
  cs: {
    family: "csharp",
    grammar: "c-sharp",
    symbols: {
      class_declaration: "type",
      struct_declaration: "type",
      record_declaration: "type",
      interface_declaration: "type",
      enum_declaration: "type",
      delegate_declaration: "type",
      property_declaration: "type",
      method_declaration: "callable",
      constructor_declaration: "callable",
      variable_declarator: "value",
      namespace_declaration: "scope",
    },
  },
  php: {
    family: "php",
    grammar: "php",
    symbols: {
      class_declaration: "type",
      interface_declaration: "type",
      trait_declaration: "type",
      enum_declaration: "type",
      function_definition: "callable",
      method_declaration: "callable",
      const_element: "value",
      property_element: "value",
    },
  },
  rb: ruby,
  rake: ruby,
  sh: shell,
  bash: shell,
  c: cpp,
  h: cpp,
  cc: cpp,
  cpp,
  cxx: cpp,
  hh: cpp,
  hpp: cpp,
  hxx: cpp,
};

export function languageOf(path: string): Language | undefined {
  const extension = /\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase();
  return extension && Object.hasOwn(byExtension, extension) ? byExtension[extension] : undefined;
}

/** Syntax around a definition that belongs to it, such as `export`, decorators and field types. */
export const WRAPPERS: ReadonlySet<string> = new Set([
  "export_statement",
  "decorated_definition",
  "template_declaration",
  "lexical_declaration",
  "variable_declaration",
  "field_declaration",
  "const_declaration",
  "var_declaration",
  "type_declaration",
  "property_declaration",
]);

/** Function values. Definitions inside them, as inside any callable, are private to them. */
export const FUNCTION_VALUES: ReadonlySet<string> = new Set([
  "arrow_function",
  "function_expression",
  "generator_function",
  "lambda",
  "lambda_expression",
  "closure_expression",
  "func_literal",
  "anonymous_function",
  "anonymous_function_creation_expression",
  "anonymous_method_expression",
]);
