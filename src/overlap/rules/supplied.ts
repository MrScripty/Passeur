import type { Decl, Resolver } from "../resolver.ts";
import { child, compact, leaves, type Node } from "../syntax.ts";
import { words } from "./words.ts";

/** Annotations known to add nothing to a type that is used by name. */
const HARMLESS =
  words(`Serializable Obsolete Flags dataclass dataclasses.dataclass final typing.final runtime_checkable typing.runtime_checkable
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
