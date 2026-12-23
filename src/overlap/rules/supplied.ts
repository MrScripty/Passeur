import type { Decl, Resolver } from "../resolver.ts";
import { child, compact, leaves, type Node } from "../syntax.ts";
import { words } from "./words.ts";

/** Annotations known to add nothing to a type that is used by name. */
const HARMLESS =
  words(`Override Deprecated SuppressWarnings FunctionalInterface SafeVarargs Suppress JvmStatic JvmInline Serializable
Obsolete Flags dataclass dataclasses.dataclass final typing.final runtime_checkable typing.runtime_checkable
total_ordering functools.total_ordering unique enum.unique`);

const annotationsOf = (type: Node): string[] => {
  const outer = type.parent?.type === "decorated_definition" ? type.parent : type;
  const found: string[] = [];
  const visit = (node: Node) => {
    if (/^(decorator|annotation|marker_annotation|attribute)$/.test(node.type))
      found.push(/^@?([\w.]*)/.exec(compact(node))?.[1] ?? "");
    else if (/^(modifiers|attribute_list)$/.test(node.type)) node.children.forEach(visit);
  };
  outer.children.forEach(visit);
  return found;
};

const isAnnotated = (type: Decl) => annotationsOf(type.node).some((name) => !HARMLESS.has(name));

const mentions = (type: Decl, wanted: ReadonlySet<string>) =>
  [...leaves(type.node)].some((leaf) => wanted.has(leaf.text));

/** Whether any file of a kind matches. */
const isWritten = ({ tree }: Resolver, extension: string, pattern: RegExp): boolean =>
  tree.remember(`written ${extension} ${pattern.source}`, () =>
    [...tree.paths()].some((path) => path.endsWith(extension) && pattern.test(tree.text(path) ?? "")),
  );

/** Whether a type may have a member that its own definition and its known parents do not show. */
export type Supplied = (type: Decl, name: string, resolver: Resolver) => boolean;

const JAVA_OBJECT = words(`clone equals finalize getClass hashCode notify notifyAll toString wait name ordinal
compareTo getDeclaringClass describeConstable values valueOf`);
const LOMBOK = words("Getter Setter With Wither Delegate Builder SuperBuilder Data Value Slf4j Log");

export const javaSupplies: Supplied = (type, name) =>
  JAVA_OBJECT.has(name) ||
  type.node.type === "record_declaration" ||
  isAnnotated(type) ||
  mentions(type, LOMBOK);

const KOTLIN_ANY = words(
  "equals hashCode toString copy name ordinal compareTo entries values valueOf Companion",
);

export const kotlinSupplies: Supplied = (type, name) =>
  KOTLIN_ANY.has(name) || /^component\d+$/.test(name) || isAnnotated(type) || mentions(type, words("by"));

const DOTNET_OBJECT = words(`Equals GetHashCode GetType MemberwiseClone ReferenceEquals ToString Finalize
Deconstruct HasFlag CompareTo PrintMembers`);

export const csharpSupplies: Supplied = (type, name, resolver) =>
  DOTNET_OBJECT.has(name) ||
  type.node.type === "record_declaration" ||
  isAnnotated(type) ||
  mentions(type, words("partial")) ||
  isWritten(resolver, ".cs", new RegExp(`\\b${name}\\s*(<[^>()]*>)?\\s*\\(\\s*(\\[[^\\]]*\\]\\s*)?this\\b`));

export const pythonSupplies: Supplied = (type, name, resolver) =>
  /^__\w+__$/.test(name) ||
  isAnnotated(type) ||
  mentions(type, words("metaclass setattr __getattr__ __getattribute__ __slots__")) ||
  // It may be set from outside.
  isWritten(resolver, ".py", new RegExp(`\\.${name}\\s*(:[^=\\n]*)?=(?!=)|setattr\\([^)]*["']${name}["']`));

const RUBY_OBJECT =
  words(`allocate class clone define_method display dup equal? extend freeze frozen? hash inspect
instance_eval instance_of? is_a? itself kind_of? method methods name nil? object_id public_send respond_to? send
superclass tap then to_enum to_s`);

export const rubySupplies: Supplied = (type, name, resolver) =>
  RUBY_OBJECT.has(name) ||
  mentions(type, words("method_missing define_method Struct class_eval instance_eval")) ||
  isWritten(
    resolver,
    ".rb",
    new RegExp(`${type.symbol.short}\\.(class_eval|include|prepend|extend|send)\\b`),
  );

/** Traits of the standard library and Serde that only have members named in their own right. */
const RUST_TRAITS =
  words(`Add AddAssign AsMut AsRef BitAnd BitOr BitXor Borrow Clone Copy Debug Default Display Div
DivAssign Drop Eq Error From FromStr Hash Index IndexMut Into Mul MulAssign Neg Not Ord PartialEq PartialOrd Pin Rem
Send Shl Shr Sub SubAssign Sum Sync TryFrom TryInto UnwindSafe Unpin`);
const RUST_PLAIN = /^(allow|expect|cfg|cfg_attr|deny|deprecated|doc|must_use|non_exhaustive|repr|warn)$/;

export const rustSupplies: Supplied = (type, name, resolver) => {
  const siblings = type.node.parent?.children ?? [];
  for (
    let at = siblings.indexOf(type.node) - 1;
    /attribute_item|comment/.test(siblings[at]?.type ?? "");
    at--
  ) {
    const attribute = siblings[at]?.children.find((node) => node.type === "attribute");
    const called = attribute?.children[0]?.text ?? "";
    if (called === "derive") {
      for (const derived of compact(child(attribute, "arguments")).slice(1, -1).split(",").filter(Boolean)) {
        const trait = derived.split("::").at(-1) ?? "";
        const isSerde = /^(Des|S)erialize$/.test(trait) && !/^(de)?serialize/.test(name);
        if (!isSerde && !RUST_TRAITS.has(trait)) return true;
      }
    } else if (!RUST_PLAIN.test(called) && !/^(serde|error)$/.test(called)) return true;
  }
  // A trait from elsewhere may have more members than those written here.
  const { short } = type.symbol;
  const { tree } = resolver;
  const implemented = tree.remember(`traits of ${short}`, () => {
    const pattern = new RegExp(
      `\\bimpl\\b[^{};]*?([A-Za-z_]\\w*)\\s*(?:<[^{};]*>)?\\s+for\\s+[^{};]*\\b${short}\\b`,
      "g",
    );
    return [...tree.paths()]
      .filter((path) => path.endsWith(".rs"))
      .flatMap((path) => [...(tree.text(path) ?? "").matchAll(pattern)].map(([, trait = ""]) => trait));
  });
  return implemented.some(
    (trait) => !RUST_TRAITS.has(trait) && !isWritten(resolver, ".rs", new RegExp(`\\btrait\\s+${trait}\\b`)),
  );
};
