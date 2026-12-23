/**
 * Finds what a mention of a name refers to. The rules of a language say how its syntax and imports work.
 *
 * A wrong answer would become a wrong warning, so anything not understood gives no answer: an unfamiliar
 * position of a name counts as a possible definition, and one candidate too many is as bad as none.
 */
import { type Call, isSame, type Use, type Written } from "./contract.ts";
import { FUNCTION_VALUES } from "./languages.ts";
import { type FileSymbol, IDENTIFIER } from "./symbols.ts";
import { childOf, closest, compact, isInside, leaves, type Node, text } from "./syntax.ts";
import type { SourceFile, Tree } from "./tree.ts";

export type Decl = Readonly<{ file: SourceFile; symbol: FileSymbol; node: Node }>;

export type Entity =
  /** Something with members that is not a symbol. The language decides what `id` means. */
  | Readonly<{ kind: "module"; id: string }>
  | Readonly<{ kind: "symbol"; decl: Decl }>
  /** A value whose type is the declaration. */
  | Readonly<{ kind: "value"; decl: Decl }>
  /** Certainly not defined. */
  | "missing"
  | undefined;

/** What the syntax says about a local variable. */
export type Known = Readonly<{
  type?: Node | undefined;
  value?: Node | undefined;
  /** Which result of the call that is the value, when it is one of several. */
  result?: number;
}>;

export type Import = Readonly<{
  /** Name it gives the file. Empty if the file cannot use it by name. */
  name: string;
  /** Where the imported thing's own name is written. */
  leaf?: Node | undefined;
  target: () => Entity;
  /** Scope the import is for, if not the whole file. */
  within?: string;
}>;
export type Imports = Readonly<{
  named: readonly Import[];
  /** Imports of everything: what each gives for a name. */
  all: readonly Readonly<{ within?: string; find: (name: string) => Entity }>[];
}>;

export type Rules = Readonly<{
  /** Positions, as `parent` or `parent.field`, where a name is used and never introduced. */
  uses: ReadonlySet<string>;
  /** Positions where a name refers to nothing by itself, such as an argument's label. */
  labels: ReadonlySet<string>;
  /** Import statements. */
  importing?: RegExp;
  /** Syntax a local variable cannot outlive. */
  blocks: RegExp;
  binds(leaf: Node): Known | undefined;
  /** Decides positions that depend on more than the parent. */
  position?(leaf: Node): "use" | "label" | "unknown" | undefined;
  /** `a.b`, however the language writes it. */
  member(node: Node): Readonly<{ object: Node | undefined; name: Node }> | undefined;
  /** What a call calls: the node itself if it is also the member access. */
  called(node: Node): Node | undefined;
  /** The type an expression makes a value of. */
  made?(node: Node): Node | undefined;
  /** The part of an expression or type that has the same members as the whole. */
  inner(node: Node): Node | undefined;
  /** Declared type of a variable or field, or what a function returns. */
  typeOf(node: Node, result?: number): Node | undefined;
  /** What a constant or variable is first set to. */
  initial?(node: Node): Node | undefined;
  /** The type that a type definition only gives another name. */
  aliased?(node: Node): Node | undefined;
  /** Expressions and words with a meaning of their own. "none" if the usual rules apply. */
  special?(node: Node, file: SourceFile, resolver: Resolver): Entity | "none";
  /** A constant set to a type or module is another name for it. */
  aliases?: true;
  /** Words for the enclosing type's value, and for the type. */
  self?: ReadonlySet<string>;
  selfType?: ReadonlySet<string>;
  /** Calling a type makes a value of it. */
  callsMake?: true;
  /** Members can be used without naming the object. */
  implicit?: true;
  /** A member hides those of the same name in the type's parents. Otherwise they may be overloads. */
  hides?: true;
  /** Whether naming a type here lists one of its cases where all must be listed. */
  listsCases?(type: Node): boolean;
  /** Whether a name without an object may be a member of an object the syntax does not show. */
  hasReceiver?(leaf: Node): boolean;
  /** For a member defined apart from its type: where that type is named. */
  ownerOf?(node: Node): Node | undefined;
  /** The word naming a type where one is written, in languages that then infer nothing about it. */
  typeWord?: string;
  /** Positions of a type that is implemented or extended. */
  parents?: RegExp;
  parentsOf?(type: Node): Node[];
  imports(file: SourceFile, resolver: Resolver): Imports;
  /** What a name refers to when neither the enclosing code nor the file's own definitions say. */
  outside?(name: string, file: SourceFile, resolver: Resolver, at: Node | undefined): Entity;
  moduleMember(id: string, name: string, resolver: Resolver): Entity;
  /** Members a type's own definition does not list. Undefined if they cannot be known. */
  members?(type: Decl, name: string, resolver: Resolver): readonly Decl[] | undefined;
  /** Whether a type may have a member that is not written anywhere it is looked for. */
  supplied?(type: Decl, name: string, resolver: Resolver): boolean;
  /** What an attribute that is only ever assigned holds. "none" if there is no such attribute. */
  attribute?(type: Decl, name: string, resolver: Resolver): Entity | "none";
  /** What the enclosing scope is called, for languages with several in one file. */
  scopeOf?(node: Node, file: SourceFile): string;
}>;

/** How a type is used, when it matters for what a change to it breaks. */
export type Role = "use" | "construct" | "implement" | "match";

export type Reference = Readonly<{
  name: string;
  /** Symbol it is written in, or "". */
  place: string;
  written: string;
  role: Role;
  target: Entity;
  use: Use;
  /** Only brings the name in. */
  isImport?: boolean;
}>;

/** Finds the mentions of names in a file, and what they refer to. */
export interface Finder {
  references(path: string, names: ReadonlySet<string>): Reference[];
}

const MAX_DEPTH = 30;
const ARGUMENTS =
  /^(arguments|argument_list|value_arguments|field_initializer_list|initializer_list|literal_value)$/;
/** Directories whose definitions may stand in for others of the same name. */
const STAND_INS = /^(.*?(^|[/._-])(tests?|specs?|stubs?|mocks?|fakes?|fixtures?|examples?|samples?)_*\/)/i;
const TYPE_PARAMETERS = /type_parameter|template_parameter_list|polymorphic_parameters/;

export const isType = (entity: Entity): entity is { kind: "symbol"; decl: Decl } =>
  typeof entity === "object" && entity.kind === "symbol" && entity.decl.symbol.role === "type";

/** What an argument is, if it is written out. */
function writtenAs(argument: Node): Written {
  let at = argument;
  for (;;) {
    if (/^(concatenated_)?string|string(_literal)?$/.test(at.type))
      return /^[bB]/.test(text(at)) ? undefined : "text";
    if (
      /^(integer|float|int_literal|float_literal|integer_literal|real_literal|number_literal)$|^decimal_\w+_literal$/.test(
        at.type,
      )
    )
      return "number";
    if (/^(true|false|boolean_literal)$/.test(at.type)) return "bool";
    if (at.type === "reference_expression") return "reference";
    const [only, ...others] = at.children;
    if (!only || others.length > 0) return undefined;
    at = only;
  }
}

export class Resolver implements Finder {
  readonly tree: Tree;
  readonly rules: Rules;
  /** An earlier state: a module found only there has been removed, rather than being someone else's. */
  readonly #earlier: Tree | undefined;
  #past: Resolver | undefined;
  #depth = 0;
  readonly #known = new Map<Node, Entity>();
  readonly #imports = new Map<SourceFile, Imports>();

  constructor(tree: Tree, rules: Rules, earlier?: Tree) {
    this.tree = tree;
    this.#earlier = earlier;
    this.rules = rules;
  }

  /** The same for the earlier tree. */
  get past(): Resolver | undefined {
    if (this.#earlier) this.#past ??= new Resolver(this.#earlier, this.rules);
    return this.#past;
  }

  references(path: string, names: ReadonlySet<string>): Reference[] {
    const file = this.tree.file(path);
    if (!file) return [];
    const found: Reference[] = [];
    const { named } = this.importsOf(file);
    for (const name of names) {
      // An import can give it another name here.
      const others = named.filter((entry) => entry.leaf?.text === name).map((entry) => entry.name);
      for (const leaf of [...new Set([name, ...others])].flatMap((one) => file.written.get(one) ?? [])) {
        if (!IDENTIFIER.test(leaf.type) || file.defining.has(leaf)) continue;
        const { parent } = leaf;
        const isMember = parent && this.rules.member(parent)?.name === leaf;
        const whole = isMember ? parent : leaf;
        const imported = named.find((entry) => entry.leaf === leaf);
        let target: Entity;
        if (imported) target = imported.target();
        else if (isMember) {
          const special = this.#special(parent, file);
          target = special === "none" ? this.member(parent, file) : special;
        } else if (this.#position(leaf, file) === "use") target = this.lookup(leaf, file, true);
        // A value is reached through a variable of that name, which is not the symbol.
        if (typeof target === "object" && target.kind === "value") target = undefined;
        const role = this.#role(whole, target);
        const place = this.#place(leaf, file);
        const written = text(whole).slice(0, 500);
        const isImport = imported !== undefined;
        found.push({ name, place, written, role, target, use: this.#useOf(whole, leaf), isImport });
      }
    }
    return found;
  }

  #place(leaf: Node, file: SourceFile): string {
    const definition = closest(leaf, (node) => file.names.has(node));
    return (definition && file.names.get(definition)) ?? "";
  }

  /** What is done with the thing a node names. */
  #useOf(node: Node, leaf: Node): Use {
    const { rules } = this;
    const call = this.#callOf(node);
    let whole = node;
    const climb = () => {
      while (whole.parent && rules.inner(whole.parent) === whole) whole = whole.parent;
    };
    climb();
    if (call && whole.parent && rules.called(whole) !== whole && rules.called(whole.parent) === whole)
      whole = whole.parent;
    climb();
    const isAwaited = /^await/.test(whole.parent?.type ?? "");
    if (isAwaited && whole.parent) whole = whole.parent;
    climb();
    const { parent } = whole;
    const access = parent && rules.member(parent);
    const isObject = access?.object === whole;
    const next = parent?.type === "try_expression" ? "?" : isObject ? access.name.text : undefined;
    const isType = leaf.type === rules.typeWord && !call;
    return { call, next, isAwaited, isType: isType && leaf.parent?.type !== "struct_expression" };
  }

  /** How the thing a node names is called. */
  #callOf(node: Node): Call | undefined {
    const { rules } = this;
    let whole = node;
    while (rules.called(whole) !== whole && whole.parent && rules.inner(whole.parent) === whole)
      whole = whole.parent;
    const at = rules.called(whole) === whole ? whole : whole.parent;
    if (!at) return undefined;
    const isMade = rules.made?.(at) === whole;
    const isTakenApart = /^(tuple_)?struct_pattern$/.test(at.type) && at.children[0] === whole;
    if (isTakenApart && childOf(at, "remaining_field_pattern", "..")) return "unknown";
    if (!isMade && !isTakenApart && (!rules.called(at) || (at !== whole && rules.called(at) !== whole)))
      return undefined;
    const list = at.children.find((c) => ARGUMENTS.test(c.type));
    const open = at.children.findIndex((c) => c.text === "(");
    const items = list
      ? list.children
      : isTakenApart || open >= 0
        ? at.children.slice(Math.max(1, open))
        : [];
    const labels: string[] = [];
    const written: Written[] = [];
    for (const [index, item] of items.entries()) {
      if (/^[(){}[\],;]$/.test(item.text)) continue;
      if (/splat|spread|unpack|expansion|base_field/.test(item.type) || /^\.\.\.?/.test(text(item)))
        return "unknown";
      if (item.children.some((c) => /splat|spread|unpack/.test(c.type))) return "unknown";
      // Odin writes the name, the sign and the value side by side.
      if (item.text === "=" || items[index - 1]?.text === "=") continue;
      const [name, sign] = item.children;
      const isBare =
        /^shorthand_field/.test(item.type) ||
        /^shorthand_field/.test(name?.type ?? "") ||
        items[index + 1]?.text === "=";
      if (isBare) labels.push(compact(item));
      else if (name && /^(=|:)$/.test(sign?.text ?? "")) labels.push(compact(name).replace(/^\./, ""));
      else written.push(writtenAs(item));
    }
    if (!list && items.length === 0 && at.type !== "call") return "unknown";
    if (at.children.some((c) => /lambda/.test(c.type) && c !== whole)) return "unknown";
    let around = at.parent;
    if (around?.type === "await_expression" || around?.type === "await") around = around.parent;
    const isResultUsed =
      !/(expression_statement|statement_list|^block|body_statement|^program|^chunk|source_file)$/.test(
        around?.type ?? "",
      );
    return { given: written.length, labels, written, isResultUsed };
  }

  #role(node: Node, target: Entity): Role {
    let whole = node;
    while (whole.parent && this.rules.inner(whole.parent) === whole) whole = whole.parent;
    const { parent } = whole;
    if (!parent || !isType(target)) return "use";
    if (this.rules.made?.(parent) === whole) return "construct";
    if (this.rules.callsMake && this.rules.called(parent) === whole) return "construct";
    if (this.rules.listsCases?.(whole)) return "match";
    const { parents } = this.rules;
    if (parents && (parents.test(`${parent.type}.${whole.field}`) || parents.test(parent.type)))
      return "implement";
    return "use";
  }

  importsOf(file: SourceFile): Imports {
    let imports = this.#imports.get(file);
    if (!imports) {
      imports = this.rules.imports(file, this);
      this.#imports.set(file, imports);
    }
    return imports;
  }

  #position(leaf: Node, file: SourceFile): "definition" | "label" | "import" | "use" | Known | undefined {
    const { parent, field } = leaf;
    if (!parent) return undefined;
    const { labels, importing, uses } = this.rules;
    if (file.defining.has(leaf)) return "definition";
    const special = this.rules.position?.(leaf);
    if (special) return special === "unknown" ? undefined : special;
    const at = `${parent.type}.${field ?? ""}`;
    if (labels.has(at) || labels.has(parent.type)) return "label";
    const access = this.rules.member(parent);
    if (access?.name === leaf && access.object) return "label";
    if (importing && closest(parent, (node) => importing.test(node.type))) return "import";
    return this.rules.binds(leaf) ?? (uses.has(at) || uses.has(parent.type) ? "use" : undefined);
  }

  /** The outermost function around a node: what is defined inside is private to it. */
  #region(node: Node, file: SourceFile): Node | undefined {
    let region: Node | undefined;
    for (let at: Node | undefined = node; at; at = at.parent) {
      const name = file.names.get(at);
      const isCallable = name !== undefined && file.symbols.get(name)?.role === "callable";
      if (isCallable || FUNCTION_VALUES.has(at.type)) region = at;
    }
    return region;
  }

  /** What a name means as a local variable: "none" if it is not one. */
  local(leaf: Node, file: SourceFile): Entity | "none" {
    const region = this.#region(leaf, file);
    const { blocks } = this.rules;
    if (region) {
      const written = file.written.get(leaf.text) ?? [];
      const own = written.indexOf(leaf);
      let nearest: { block: Node; known: Known; order: number } | undefined;
      for (const [order, other] of written.entries()) {
        if (!IDENTIFIER.test(other.type) || !isInside(other, region)) continue;
        const known = this.#position(other, file);
        if (known === undefined) return undefined;
        if (typeof known === "string") continue;
        // A function's name belongs to the code around it.
        const isName = other.field === "name" && blocks.test(other.parent?.type ?? "");
        const from = isName ? other.parent?.parent : other.parent;
        const block = closest(from, (node) => node === region || blocks.test(node.type)) ?? region;
        if (!isInside(leaf, block)) continue;
        if (nearest && (nearest.block === block || isInside(nearest.block, block))) {
          if (nearest.block === block) return undefined;
          continue;
        }
        nearest = { block, known, order };
      }
      if (nearest) {
        const { known, order } = nearest;
        const isOwnValue = known.value && isInside(leaf, known.value);
        if (order > own || isOwnValue) return undefined;
        if (known.type) return this.typed(known.type, file);
        if (!known.value) return undefined;
        if (known.result === undefined) return this.evaluate(known.value, file);
        return this.#call(known.value, file, known.result);
      }
    }
    for (let at = leaf.parent; at; at = at.parent) {
      for (const part of at.children)
        if (
          at.type !== "generic_type" &&
          TYPE_PARAMETERS.test(part.type) &&
          [...leaves(part)].some((inner) => inner.text === leaf.text)
        )
          return undefined;
    }
    return "none";
  }

  /** Undefined is an answer too: it cannot be told. */
  #special(node: Node, file: SourceFile): Entity | "none" {
    return this.rules.special ? this.rules.special(node, file, this) : "none";
  }

  /** What a name refers to where it is written. */
  lookup(leaf: Node, file: SourceFile, notLocal = false): Entity {
    const { rules } = this;
    const special = this.#special(leaf, file);
    if (special !== "none") return special;
    if (rules.self?.has(leaf.text) || rules.selfType?.has(leaf.text)) {
      const type = this.enclosing(leaf, file)[0];
      return type && { kind: rules.self?.has(leaf.text) ? "value" : "symbol", decl: type };
    }
    const local = this.local(leaf, file);
    if (local !== "none") return notLocal ? undefined : local;
    if (rules.hasReceiver?.(leaf)) return undefined;
    if (rules.implicit) {
      for (const type of this.enclosing(leaf, file)) {
        const member = this.findMember(type, leaf.text);
        // Types are not looked for among the members a class may inherit from elsewhere.
        if (member === undefined && !/^\p{Lu}\w*\p{Ll}/u.test(leaf.text)) return undefined;
        if (member !== undefined && member !== "missing") return member;
      }
    }
    return this.inFile(leaf.text, file, rules.scopeOf?.(leaf, file) ?? "", leaf);
  }

  /** The types around a node, innermost first. */
  enclosing(node: Node, file: SourceFile): Decl[] {
    const types: Decl[] = [];
    for (let at = node.parent; at; at = at.parent) {
      const elsewhere = this.rules.ownerOf?.(at);
      const type = elsewhere && this.evaluate(elsewhere, file);
      if (isType(type)) types.push(type.decl);
      const name = file.names.get(at);
      if (name === undefined) continue;
      const owner = file.symbols.get(name)?.role === "type" ? name : undefined;
      const decl = owner && this.declared(file, owner);
      if (decl) types.push(decl);
    }
    return types;
  }

  /** The only definition of a name in a file. */
  declared(file: SourceFile, name: string): Decl | undefined {
    const [symbol, node] = [file.symbols.get(name), file.nodes.get(name)];
    return symbol && node && symbol.parts.length === 1 ? { file, symbol, node } : undefined;
  }

  /** What a name refers to at the top level of a file, or of a scope in it. */
  inFile(name: string, file: SourceFile, scope = "", at?: Node): Entity {
    const { rules } = this;
    const path = scope ? `${scope}.${name}` : name;
    const symbol = file.symbols.get(path);
    const { named, all } = this.importsOf(file);
    const imports = named.filter((entry) => entry.name === name && (entry.within ?? scope) === scope);
    for (const leaf of file.written.get(name) ?? []) {
      if (!IDENTIFIER.test(leaf.type) || typeof this.#position(leaf, file) === "string") continue;
      if (!this.#region(leaf, file)) return undefined; // the file may define it in some other way
    }
    if ((symbol ? 1 : 0) + imports.length > 1) return undefined;
    if (symbol) {
      const decl = this.declared(file, path);
      if (!decl) return undefined;
      if (rules.aliases && symbol.role === "value") {
        const value = rules.initial?.(decl.node);
        const same = value && this.evaluate(value, file);
        if (isType(same) || (typeof same === "object" && same.kind === "module")) return same;
      }
      return { kind: "symbol", decl };
    }
    if (imports[0]) return this.#seen(file, imports[0].target);
    let found: Entity = "missing";
    for (const { within, find } of all) {
      if ((within ?? scope) !== scope) continue;
      const entity = this.#seen(file, () => find(name));
      if (entity === "missing") continue;
      if (entity === undefined || found !== "missing") return undefined;
      found = entity;
    }
    if (found !== "missing") return found;
    if (rules.outside) return this.#seen(file, () => rules.outside?.(name, file, this, at));
    if (!at) return "missing";
    // The language may define it itself, so it is only missing if this file had it.
    const before = this.past?.tree.file(file.path);
    return before && typeof this.past?.inFile(name, before, scope, at) === "object" ? "missing" : undefined;
  }

  /** What is found outside a file. Code that is not a test does not see what tests define. */
  #seen(file: SourceFile, find: () => Entity): Entity {
    const entity = this.#guard(find);
    if (typeof entity !== "object" || entity.kind === "module") return entity;
    const directory = STAND_INS.exec(entity.decl.file.path)?.[1];
    return directory === undefined || file.path.startsWith(directory) ? entity : undefined;
  }

  /** Imports can go in circles. */
  #guard(compute: () => Entity): Entity {
    if (this.#depth > MAX_DEPTH) return undefined;
    this.#depth++;
    try {
      return compute();
    } finally {
      this.#depth--;
    }
  }

  /** What an expression or type refers to, or gives. */
  evaluate(node: Node, file: SourceFile): Entity {
    if (this.#known.has(node)) return this.#known.get(node);
    this.#known.set(node, undefined);
    const entity = this.#guard(() => this.#evaluate(node, file));
    this.#known.set(node, entity);
    return entity;
  }

  #evaluate(node: Node, file: SourceFile): Entity {
    const { rules } = this;
    const special = node.children.length > 0 ? this.#special(node, file) : "none";
    if (special !== "none") return special;
    const inner = rules.inner(node);
    if (inner) return this.evaluate(inner, file);
    const made = rules.made?.(node);
    if (made) {
      const type = this.evaluate(made, file);
      return isType(type) ? { kind: "value", decl: type.decl } : undefined;
    }
    if (rules.called(node)) return this.#call(node, file);
    if (rules.member(node)) return this.member(node, file);
    return node.children.length === 0 ? this.lookup(node, file) : undefined;
  }

  /** What a call gives. */
  #call(node: Node, file: SourceFile, result?: number): Entity {
    const target = this.calledBy(node, file);
    if (!target) return undefined;
    if (target.symbol.role === "type")
      return this.rules.callsMake && result === undefined ? { kind: "value", decl: target } : undefined;
    return target.symbol.role === "callable" ? this.#declaredType(target, result) : undefined;
  }

  /** The function or type a call calls. */
  calledBy(node: Node, file: SourceFile): Decl | undefined {
    const callee = this.rules.called(node);
    if (!callee) return undefined;
    const target = callee === node ? this.member(node, file) : this.evaluate(callee, file);
    return typeof target === "object" && target.kind === "symbol" ? target.decl : undefined;
  }

  #declaredType({ node, file }: Decl, result?: number): Entity {
    const type = this.rules.typeOf(node, result);
    return type && this.typed(type, file);
  }

  /** A value of the type written at a node. */
  typed(type: Node, file: SourceFile): Entity {
    const entity = this.evaluate(type, file);
    return isType(entity) ? { kind: "value", decl: entity.decl } : undefined;
  }

  /** What a member access refers to. */
  member(node: Node, file: SourceFile): Entity {
    const access = this.rules.member(node);
    if (!access) return undefined;
    const name = access.name.text;
    if (!access.object) return this.lookup(access.name, file);
    const object = this.evaluate(access.object, file);
    return this.memberOf(object, name);
  }

  memberOf(object: Entity, name: string): Entity {
    if (object === undefined || object === "missing") return object;
    if (object.kind === "module") return this.#guard(() => this.rules.moduleMember(object.id, name, this));
    let { decl } = object;
    if (object.kind === "symbol" && decl.symbol.role !== "type") {
      if (decl.symbol.role !== "value") return undefined;
      const value = this.valueOf(decl);
      if (typeof value !== "object") return undefined;
      if (value.kind === "module") return this.memberOf(value, name);
      decl = value.decl;
    }
    return this.findMember(decl, name);
  }

  /** What a constant or field holds. */
  valueOf(decl: Decl): Entity {
    const type = this.rules.typeOf(decl.node);
    if (type) return this.typed(type, decl.file);
    const value = this.rules.initial?.(decl.node);
    return value && this.evaluate(value, decl.file);
  }

  findMember(type: Decl, name: string, seen: ReadonlySet<string> = new Set()): Entity {
    const { rules } = this;
    const id = `${type.file.path}\0${type.symbol.name}`;
    if (seen.has(id)) return undefined;
    const same = rules.aliased?.(type.node);
    if (same) {
      const entity = this.evaluate(same, type.file);
      return isType(entity) ? this.findMember(entity.decl, name, new Set([...seen, id])) : undefined;
    }
    // A constructor is not used by name as a member is.
    if (name === type.symbol.short) return "missing";
    const path = `${type.symbol.name}.${name}`;
    const own = type.file.symbols.get(path);
    const listed = this.declared(type.file, path);
    if (own && !listed) return undefined;
    const others = rules.members ? rules.members(type, name, this) : [];
    if (!others) return undefined;
    const members = [...(listed ? [listed] : []), ...others];
    if (members.length > 1) return undefined;
    const [member] = members;
    if (member && rules.hides) return { kind: "symbol", decl: member };

    if (!member) {
      const attribute = rules.attribute ? rules.attribute(type, name, this) : "none";
      if (attribute !== "none") return attribute;
    }
    const inherited: Decl[] = [];
    for (const parent of rules.parentsOf?.(type.node) ?? []) {
      const entity = this.evaluate(parent, type.file);
      if (!isType(entity)) return undefined;
      const found = this.findMember(entity.decl, name, new Set([...seen, id]));
      if (found === undefined) return undefined;
      if (typeof found === "object" && found.kind === "symbol") inherited.push(found.decl);
    }
    if (member) {
      // The same contract means it overrides.
      const overrides = inherited.every((other) => isSame(other.symbol.contract, member.symbol.contract));
      return overrides ? { kind: "symbol", decl: member } : undefined;
    }
    const [only, second] = inherited;
    if (only) return second && second.node !== only.node ? undefined : { kind: "symbol", decl: only };
    // Something in the type mentions the name, so it may be defined in a way not understood here.
    const isMentioned = [...leaves(type.node)].some(
      (leaf) => leaf.text === name && this.#position(leaf, type.file) !== "use",
    );
    return isMentioned || rules.supplied?.(type, name, this) ? undefined : "missing";
  }
}
