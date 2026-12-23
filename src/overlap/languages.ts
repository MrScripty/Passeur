/** Which syntax defines a symbol, per language. Supporting another language means adding it here. */

/**
 * - callable: its body can change without affecting users, its other parts cannot
 * - value: the same, with its initial value in place of a body
 * - type: its members are symbols of their own, or its body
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
  property_signature: "value",
  method_signature: "callable",
  enum_assignment: "value",
  variable_declarator: "value",
};

const script = (grammar: string): Language => ({ family: "script", grammar, symbols: SCRIPT });
const cpp: Language = {
  family: "cpp",
  grammar: "cpp",
  symbols: {
    function_definition: "callable",
    declaration: "value",
    field_declaration: "value",
    class_specifier: "type",
    struct_specifier: "type",
    union_specifier: "type",
    enum_specifier: "type",
    enumerator: "value",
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
const kotlin: Language = {
  family: "kotlin",
  grammar: "kotlin",
  symbols: {
    class_declaration: "type",
    object_declaration: "type",
    type_alias: "type",
    function_declaration: "callable",
    property_declaration: "value",
    enum_entry: "value",
    class_parameter: "value",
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
      field_declaration: "value",
      enum_variant: "value",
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
      field_declaration: "value",
      method_elem: "callable",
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
      enum_constant: "value",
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
      property_declaration: "value",
      method_declaration: "callable",
      constructor_declaration: "callable",
      variable_declarator: "value",
      enum_member_declaration: "value",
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
      enum_case: "value",
    },
  },
  kt: kotlin,
  kts: kotlin,
  lua: {
    family: "lua",
    grammar: "lua",
    symbols: { function_declaration: "callable", assignment_statement: "value" },
  },
  zig: {
    family: "zig",
    grammar: "zig",
    symbols: { function_declaration: "callable", variable_declaration: "value", container_field: "value" },
  },
  odin: {
    family: "odin",
    grammar: "odin",
    symbols: {
      procedure_declaration: "callable",
      overloaded_procedure_declaration: "type",
      struct_declaration: "type",
      enum_declaration: "type",
      union_declaration: "type",
      bit_field_declaration: "type",
      const_type_declaration: "type",
      const_declaration: "value",
      var_declaration: "value",
      variable_declaration: "value",
      field: "value",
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
  "function_definition",
  "lambda_literal",
  "test_declaration",
]);

/** Values that make the constant holding them a type. */
export const TYPE_VALUES: ReadonlySet<string> = new Set([
  "struct_declaration",
  "enum_declaration",
  "union_declaration",
  "opaque_declaration",
  "error_set_declaration",
]);
