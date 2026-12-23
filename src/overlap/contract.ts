/**
 * What code using a definition relies on, read from its syntax, and whether a change to it breaks a use.
 * Whatever cannot be told counts as not broken.
 */
import { child, childOf, closest, compact, leaves, type Node } from "./syntax.ts";

export type Parameter = Readonly<{
  name: string;
  /** "" if none is written. */
  type: string;
  isOptional: boolean;
  /** Takes any number of arguments. */
  isRest: boolean;
  /** Can only be given by name. */
  isNamed: boolean;
}>;

export type Contract = Readonly<{
  /** Undefined for what cannot be called. */
  parameters: readonly Parameter[] | undefined;
  /** What it returns or holds. "" if that is not written, or cannot be compared. */
  type: string;
  isStatic: boolean;
  isAsync: boolean;
  isGetter: boolean;
  /** How many type arguments it takes, at least and at most. */
  generics: readonly [number, number];
}>;

/** What an argument is as written: only what needs no knowledge of types. */
export type Written = "text" | "number" | "bool" | "reference" | undefined;

/** How a use calls what it refers to. "unknown" if its arguments cannot be counted. */
export type Call =
  | Readonly<{
      given: number;
      labels: readonly string[];
      /** What the arguments without a name are. */
      written: readonly Written[];
      isResultUsed: boolean;
    }>
  | "unknown";

/** What a use shows about how it relies on what it refers to. */
export type Use = Readonly<{
  /** Undefined if it is not called here. */
  call: Call | undefined;
  /** The member taken from it or from its result, or "?" for Rust's operator. */
  next: string | undefined;
  isAwaited: boolean;
  /** Names a type where one is written, so that nothing about it is inferred. */
  isType: boolean;
}>;

/** What decides whether a use and a definition fit, besides the two themselves. */
export type Setting = Readonly<{
  family: string;
  /** JavaScript, which accepts any number of arguments. */
  isLoose: boolean;
  /** The use names the type a member belongs to, as in `Box.size()`. */
  isThroughType: boolean;
}>;

const HIDDEN =
  /^(visibility_modifier|accessibility_modifier|decorator|attribute_list|annotation|marker_annotation|attributes|where_clause|type_constraints|noexcept|virtual_specifier)$/;
const DROPPED: ReadonlySet<string> = new Set(
  `export default declare pub public private protected internal function def func fun fn proc const let var val final
abstract virtual override open sealed inline constexpr consteval partial synchronized native strictfp extern local
operator readonly new static async suspend get set struct class interface enum union object data record mut comptime
end lateinit volatile transient register mutable explicit friend typedef using type
: :: := = ; , -> =>`.split(/\s+/),
);
const GENERICS = /^(type_parameters|type_parameter_list|template_parameter_list)$/;
const PARAMETERS =
  /^(formal_parameters|parameters|parameter_list|function_value_parameters|method_parameters|lambda_parameters|closure_parameters|class_parameters|preproc_params)$/;
/** Python decorators that leave what a function takes as it is written. */
const PLAIN_DECORATORS =
  /^@((functools|abc|typing|contextlib|typing_extensions)\.)?(staticmethod|classmethod|property|cached_property|cache|lru_cache|abstractmethod|override|final|contextmanager|asynccontextmanager)\b|^@\w+\.(setter|getter|deleter)$/;
const SEPARATOR = /^[(),|;<>]$/;

function* parts(node: Node, skip: (node: Node) => boolean): Generator<Node> {
  if (skip(node) || HIDDEN.test(node.type)) return;
  yield node;
  for (const inner of node.children) yield* parts(inner, skip);
}

/** Names of a definition's own type parameters, which can be changed freely. */
function genericsOf(
  outer: Node,
  skip: (node: Node) => boolean,
): { names: string[]; range: [number, number] } {
  const names: string[] = [];
  const range: [number, number] = [0, 0];
  for (const node of parts(outer, skip)) {
    if (!GENERICS.test(node.type)) continue;
    for (const item of node.children) {
      if (SEPARATOR.test(item.type) || /lifetime/.test(item.type)) continue;
      const own = [...leaves(item)];
      if (own[0]?.text.startsWith("'")) continue;
      const name = own.find((leaf) => /identifier$/.test(leaf.type))?.text;
      if (name) names.push(name);
      range[1]++;
      if (!own.some((leaf) => /^(=|\.\.\.)$/.test(leaf.text))) range[0]++;
    }
    break;
  }
  return { names, range };
}

const typeText = (nodes: Iterable<Node>, generics: readonly string[]) =>
  [...nodes]
    .flatMap(({ text }) => {
      const index = generics.indexOf(text);
      if (index >= 0) return [`$${index}`];
      return DROPPED.has(text) ? [] : [text];
    })
    .join(" ");

/** The parameters one item of a list introduces. */
function parametersOf(item: Node, generics: readonly string[], isNamed: boolean): Parameter[] {
  const names: Node[] = [];
  const isOutside = (node: Node) => node.field === "default_value" || node.field === "value";
  const isPattern = (node: Node) => {
    if (node.field === "name" || node.field === "pattern") return true;
    return node.type === "identifier" && isUnlabelledName(node, item);
  };
  let equals = false;
  const type: Node[] = [];
  const visit = (node: Node) => {
    if (equals || isOutside(node)) return;
    if (/^:?=$/.test(node.text)) {
      equals = true;
      return;
    }
    if (isPattern(node)) names.push(node);
    else if (node.children.length === 0) type.push(node);
    else node.children.forEach(visit);
  };
  visit(item);
  const has = (pattern: RegExp) => type.some((leaf) => pattern.test(leaf.text));
  const isBlock = item.type === "block_parameter" || names.some((name) => /^(\.\.\.|\*)/.test(compact(name)));
  const isRest = /splat|rest|variadic/.test(item.type) || has(/^(\.\.\.?|vararg|params)$/) || isBlock;
  const isOptional =
    equals || isRest || (/^optional|optional_parameter/.test(item.type) && !/type/.test(item.type));
  const written = typeText(
    type.filter(
      (leaf) =>
        !(leaf.text === "?" && leaf.parent === item) && !/^(\*|\*\*|&)$/.test(isRest ? leaf.text : ""),
    ),
    generics,
  );
  const isKeyword = item.type === "keyword_parameter";
  const all = names.length > 0 ? names : [undefined];
  return all.map((name) => ({
    name: compact(name).replace(/^[$*&.]+/, ""),
    type: written,
    isOptional: isOptional || (isKeyword && child(item, "value") !== undefined),
    isRest,
    isNamed: isNamed || isKeyword,
  }));
}

/** Some grammars do not label a parameter's name: it is what comes before the type, or the whole parameter. */
function isUnlabelledName(node: Node, item: Node): boolean {
  if (node === item) return true;
  if (closest(node, (at) => at === item || at.field === "type" || at.type === "type") !== item) return false;
  // C++ writes it inside the declarator.
  if (closest(node.parent, (at) => at === item || /_declarator$/.test(at.type)) !== item) return true;
  if (node.field === "declarator") return true;
  if (node.parent !== item) return false;
  const colon = item.children.findIndex((c) => c.text === ":");
  return colon < 0
    ? /splat|rest/.test(item.type) || item.children[0] === node
    : item.children.indexOf(node) < colon;
}

const OWN = /^(self|cls|this)$/;

function listed(list: Node, generics: readonly string[]) {
  const found: Parameter[] = [];
  let hasOwn = false;
  let isNamed = false;
  let isRest = false;
  const items = list.field === "parameter" ? [list] : list.children;
  for (const [index, item] of items.entries()) {
    const { type, text } = item;
    if (type === "keyword_separator") isNamed = true;
    if (/^(keyword_separator|positional_separator)$/.test(type) || SEPARATOR.test(text)) continue;
    if (text === "=" || items[index - 1]?.text === "=") {
      // Kotlin writes the default beside the parameter.
      const last = found.pop();
      if (last) found.push({ ...last, isOptional: true });
      continue;
    }
    if (/^(parameter_modifiers|params)$/.test(type)) {
      isRest = /vararg|params/.test(compact(item));
      continue;
    }
    const isOwn = type === "self_parameter" || childOf(item, "modifier")?.text === "this";
    const first = [...leaves(item)][0];
    if (isOwn || (index <= 1 && OWN.test(first?.text ?? ""))) {
      hasOwn = true;
      continue;
    }
    if (compact(item) === "void") continue;
    const own = parametersOf(item, generics, isNamed);
    found.push(...own.map((one) => (isRest ? { ...one, isRest, isOptional: true } : one)));
    if (/^list_splat_pattern$/.test(type)) isNamed = true;
    isRest = false;
  }
  return { parameters: found, hasOwn };
}

/** Parameters written on their own, such as a class's primary constructor. */
export const parametersIn = (list: Node | undefined): Contract | undefined =>
  list && { ...NOTHING, parameters: listed(childOf(list, "class_parameters") ?? list, []).parameters };

/** What a function takes that a decorator may have replaced. */
const ANYTHING: readonly Parameter[] = [
  { name: "", type: "", isOptional: true, isRest: true, isNamed: false },
];

const NOTHING: Contract = {
  parameters: undefined,
  type: "",
  isStatic: false,
  isAsync: false,
  isGetter: false,
  generics: [0, 0],
};

/** Fields that a value is made of by naming them. */
export const fieldsOf = (fields: readonly Node[]): Contract => ({
  ...NOTHING,
  parameters: fields.map((field) => ({
    name: child(field, "name", "left")?.text ?? field.children[0]?.text ?? "",
    type: typeText(leaves(child(field, "type") ?? { ...field, children: [], text: "" }), []),
    isOptional: childOf(field, "=") !== undefined,
    isRest: false,
    isNamed: false,
  })),
});

/** What a Rust struct or enum case is made of: `(A, B)` or `{ a: A }`. */
export function contentsOf(body: Node | undefined): Contract {
  if (body?.type !== "ordered_field_declaration_list")
    return fieldsOf(body?.children.filter((c) => c.type === "field_declaration") ?? []);
  const types = body.children.filter(
    (c) => !SEPARATOR.test(c.text) && !/^(attribute_item|visibility_modifier)$/.test(c.type),
  );
  const parameters = types.map((type) => ({
    ...{ name: "", type: typeText(leaves(type), []) },
    ...{ isOptional: false, isRest: false, isNamed: false },
  }));
  return { ...NOTHING, parameters };
}

export function contractOf(
  outer: Node,
  family: string,
  role: string,
  names: ReadonlySet<Node>,
  skip: (node: Node) => boolean,
): Contract {
  const generics = genericsOf(outer, skip);
  // What a type stands for can be written in several ways that mean the same.
  if (role === "type") return { ...NOTHING, generics: generics.range };
  if (outer.type === "enum_variant") return contentsOf(child(outer, "body"));
  let list: Node | undefined;
  for (const node of parts(outer, skip)) {
    if (closest(node, (at) => at === outer || at.field === "receiver" || at.field === "result") !== outer)
      continue;
    const isList =
      PARAMETERS.test(node.type) || (node.field === "parameter" && node.parent?.type === "arrow_function");
    if (isList && closest(node, (at) => at === outer || GENERICS.test(at.type)) === outer) {
      list = node;
      break;
    }
  }
  const isLeft = (node: Node) =>
    skip(node) ||
    node === list ||
    node.field === "receiver" ||
    (node.field === "value" && node.parent?.type === "property_declaration") ||
    names.has(node) ||
    HIDDEN.test(node.type) ||
    GENERICS.test(node.type) ||
    (node.type === "type_qualifier" && node.parent?.type === "function_declarator") ||
    (node.type === "qualified_identifier" && node.field === "declarator");
  const words = [...leaves(outer, isLeft)];
  const has = (word: string) =>
    words.some((leaf) => leaf.text === word && !leaf.parent?.type.includes("type"));
  const read = list && listed(list, generics.names);
  const isCallable = read !== undefined || role === "callable";
  let type = typeText(words, generics.names);
  if (isCallable && type === "" && /^(rust|go|odin)$/.test(family)) type = "()";
  const decorators = outer.children.filter((c) => c.type === "decorator").map(compact);
  const inClass = closest(outer.parent, (at) => /^(impl_item|field_declaration_list)$/.test(at.type));
  let isStatic = has("static");
  if (family === "cpp") isStatic &&= inClass !== undefined;
  if (family === "rust") isStatic = isCallable && inClass !== undefined && !read?.hasOwn;
  if (family === "python") isStatic = decorators.some((one) => /^@(static|class)method$/.test(one));
  const isWrapped = decorators.some((one) => !PLAIN_DECORATORS.test(one));
  return {
    parameters: isCallable ? (isWrapped ? ANYTHING : (read?.parameters ?? [])) : undefined,
    type: isWrapped ? "" : type,
    isStatic,
    isAsync: family !== "csharp" && !isWrapped && has("async"),
    isGetter: has("get") || decorators.some((one) => /^@(property|(functools\.)?cached_property)$/.test(one)),
    generics: generics.range,
  };
}

export const isSame = (a: Contract, b: Contract): boolean => {
  const shape = ({ parameters, type, isStatic }: Contract) =>
    JSON.stringify([parameters?.map((p) => [p.type, p.isOptional, p.isRest]), type, isStatic]);
  return shape(a) === shape(b);
};

/** Families where a value of one kind is never quietly turned into another. */
const STRICT = /^(rust|go|java|csharp|kotlin|script|python)$/;

type Kind = "text" | "number" | "bool" | "bytes" | "maybe" | "list" | "nothing";

const KINDS: readonly (readonly [Kind, RegExp])[] = [
  ["text", /^(& ?('? ?\w+ )?(mut )?)?(string|String|str)$/],
  [
    "number",
    /^(number|int|long|short|byte|uint|ulong|ushort|sbyte|float|double|decimal|Int|Long|Short|Byte|Float|Double|[iuf]\d+|[iu]size|u?int\d+|float\d+)$/,
  ],
  ["bool", /^(bool|boolean|Boolean)$/],
  ["bytes", /^bytes$/],
  ["maybe", /^((std|core) :: )?((option|result|io|fmt) :: )?(Option|Result)( <|$)/],
  ["list", /^Vec <.*>$/],
  ["nothing", /^(\( ?\)|void)$/],
];

/** What kind of value a type stands for, for the few where the name alone tells. */
const kindOf = (type: string): Kind | undefined => KINDS.find(([, pattern]) => pattern.test(type))?.[0];

/** Members only values of some kinds have. */
const MEMBERS: Readonly<Partial<Record<Kind, RegExp>>> = {
  text: /^(len|length|Length|is_empty|isEmpty|trim\w*|strip|split\w*|starts_?[wW]ith|StartsWith|ends_?[wW]ith|EndsWith|to_?[uU]pper\w*|to_?[lL]ower\w*|ToUpper\w*|ToLower\w*|upper|lower|chars|as_str|push_str|charAt|[sS]ubstring)$/,
  maybe: /^(\?|unwrap|unwrap_or\w*|expect|is_(some|none|ok|err)|ok_or\w*|and_then|map_err|ok)$/,
  number: /^(toFixed|toPrecision|abs|sqrt|round|floor|ceil|pow[if]?)$/,
  list: /^(len|is_empty|push|sort\w*)$/,
};

/** Whether a value has lost the member a use takes from it. */
function losesMember(before: string, after: string, next: string | undefined): boolean {
  const [old, now] = [kindOf(before), kindOf(after)];
  if (next === undefined || !old || !now || old === now) return false;
  return MEMBERS[old]?.test(next) === true && !MEMBERS[now]?.test(next);
}

/** Whether an argument fitted one type and cannot fit the other. Types alone do not tell: they convert. */
function isRejected(argument: Written, before: string, after: string, family: string): boolean {
  if (!argument || !STRICT.test(family)) return false;
  const [old, now] = [kindOf(before), kindOf(after)];
  if (!now) return false;
  if (argument === "reference") return family === "rust" && /^&/.test(before) && !/^&/.test(after);
  if (family === "python" && argument === "bool" && now === "number") return false;
  return old === argument && now !== argument;
}

/** Whether a call's arguments are what the parameters ask for, by number and name. */
function accepts(
  parameters: readonly Parameter[],
  { given, labels }: Exclude<Call, "unknown">,
  { family, isLoose }: Setting,
): boolean {
  const inOrder = parameters.filter((p) => !p.isNamed && !p.isRest);
  const hasRest = parameters.some((p) => p.isRest);
  const takesAny = isLoose || /^(lua|shell)$/.test(family);
  if (given > inOrder.length && !hasRest && !takesAny && family !== "php") return false;
  if (labels.some((label) => !hasRest && !parameters.some((p) => p.name === label))) return false;
  if (takesAny) return true;
  return parameters.every(
    (p) => p.isOptional || labels.includes(p.name) || inOrder.slice(0, given).includes(p),
  );
}

/** Whether a call that fits one list of parameters no longer fits the other. */
export function breaksCall(
  before: readonly Parameter[],
  after: readonly Parameter[],
  call: Call | undefined,
  setting: Setting,
): boolean {
  // Whoever is handed a function may call it in any way, and can often tell what it takes.
  if (!call || call === "unknown") return false;
  // A call that does not fit what it was written for is not understood.
  if (!accepts(before, call, setting)) return false;
  if (!accepts(after, call, setting)) return true;
  const [old, now] = [before, after].map((list) => list.filter((p) => !p.isNamed && !p.isRest));
  return call.written.some((argument, i) => {
    const [a, b] = [old?.[i], now?.[i]];
    return a !== undefined && b !== undefined && isRejected(argument, a.type, b.type, setting.family);
  });
}

/** Whether a call written for a plain function is still one now that it waits for something. */
function breaksByWaiting(before: Contract, after: Contract, use: Use, family: string): boolean {
  if (!use.call || use.call === "unknown" || use.isAwaited) return false;
  if (/Promise|Async|Await|Coroutine|Future|Iterator|Generator/.test(before.type)) return false;
  if (family === "script") return use.next !== undefined && !/^(then|catch|finally)$/.test(use.next);
  if (before.type !== "" && before.type === after.type) return true;
  return before.type === "" && (!use.call.isResultUsed || use.next !== undefined);
}

/** Whether a use written for one contract no longer fits the other. */
export function breaks(before: Contract, after: Contract, use: Use, setting: Setting): boolean {
  const { family } = setting;
  const { call, next } = use;
  if (use.isType && !before.parameters && !after.parameters)
    return before.generics[0] > after.generics[1] || after.generics[0] > before.generics[1];
  if (!before.parameters !== !after.parameters) return false;
  if (before.isGetter !== after.isGetter)
    return after.isGetter ? call !== undefined : call === undefined && next !== undefined;
  if (before.isStatic && !after.isStatic) {
    if (!setting.isThroughType || !call || call === "unknown") return false;
    if (/^(java|csharp|script)$/.test(family)) return true;
    // `Box::size(b)` names the object itself.
    const others = { ...call, given: call.given - 1 };
    return (
      /^(rust|python)$/.test(family) &&
      (call.given === 0 || !accepts(after.parameters ?? [], others, setting))
    );
  }
  if (after.isAsync && !before.isAsync) return breaksByWaiting(before, after, use, family);
  if (before.isAsync === after.isAsync && losesMember(before.type, after.type, next)) return true;
  return breaksCall(before.parameters ?? [], after.parameters ?? [], call, setting);
}

/** Whether what implements a member still does so. `own` is how it is defined there. */
export function implementsStill(own: Contract, needed: Contract, family: string): boolean {
  const [has, wants] = [own.parameters, needed.parameters];
  if (!has || !wants || has.some((p) => p.isRest) || wants.some((p) => p.isRest)) return true;
  // TypeScript lets it take fewer.
  if (family === "script") return has.filter((p) => !p.isOptional).length <= wants.length;
  return /^(python|ruby|php|lua)$/.test(family) || has.length === wants.length;
}
