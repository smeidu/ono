import { parse, walk, generate, lexer } from "css-tree";

export const MAX_STYLE_BYTES = 48 * 1024;
export const STYLE_PROPERTIES = [
  "color",
  "background-color",
  "border-color",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "outline-color",
  "caret-color",
  "text-decoration-color",
  "accent-color",
  "fill",
  "stroke",
  "border-width",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "border-style",
  "outline-style",
  "outline-width",
  "font-weight",
  "color-scheme",
  "background-image",
  "box-shadow",
  "text-shadow",
  "animation",
  "transition",
] as const;
const colors = new Set([
  "rgb",
  "rgba",
  "hsl",
  "hsla",
  "hwb",
  "lab",
  "lch",
  "oklab",
  "oklch",
  "color",
]);

/** A deliberately small, network-free paint vocabulary, parsed again on every file load. */
export function validateWebsiteCSS(css: unknown, pretty = false): string {
  if (
    typeof css !== "string" ||
    !css.trim() ||
    Buffer.byteLength(css) > MAX_STYLE_BYTES
  )
    throw Error("Use a nonempty stylesheet of at most 48 KiB.");
  const ast = parse(css, {
    onParseError: () => {
      throw Error("The stylesheet contains invalid CSS.");
    },
  });
  if (ast.type !== "StyleSheet") throw Error("Expected CSS rules.");
  let declarations = 0,
    nodes = 0,
    rules = 0;
  walk(ast, (node) => {
    if (++nodes > 15000) throw Error("The stylesheet is too complex.");
    if (["Atrule", "Raw", "Url"].includes(node.type))
      throw Error("Use ordinary CSS rules without imports, URLs or at-rules.");
    if (node.type === "Rule") {
      if (
        ++rules > 300 ||
        node.prelude.type !== "SelectorList" ||
        generate(node.prelude).length > 1024
      )
        throw Error("Use up to 300 simple CSS rules.");
      node.block.children.forEach((child) => {
        if (child.type !== "Declaration")
          throw Error("Nested CSS rules are not supported.");
      });
    }
    if (node.type !== "Declaration") return;
    declarations++;
    const property = node.property.toLowerCase();
    if (!(STYLE_PROPERTIES as readonly string[]).includes(property))
      throw Error(
        `The style cannot change ${property}. Use colors and borders, keeping layout and content intact.`,
      );
    const value = generate(node.value).toLowerCase();
    walk(node.value, (child) => {
      if (child.type === "Function" && !colors.has(child.name.toLowerCase()))
        throw Error(
          "Use literal colors; functions such as url(), var() and attr() are not supported.",
        );
    });
    if (lexer.matchProperty(property, node.value).error)
      throw Error(`Invalid value for ${property}.`);
    if (
      [
        "background-image",
        "box-shadow",
        "text-shadow",
        "animation",
        "transition",
      ].includes(property) &&
      value !== "none"
    )
      throw Error(`${property} can only be set to none.`);
    if (property === "color-scheme" && value !== "light")
      throw Error("Use the light color scheme.");
    if (
      property.endsWith("-width") &&
      !/^(?:0|[012](?:\.\d+)?px)(?: (?:0|[012](?:\.\d+)?px)){0,3}$/.test(value)
    )
      throw Error("Keep borders between zero and three pixels.");
    if (
      property.endsWith("-style") &&
      !/^(solid|none)( (solid|none)){0,3}$/.test(value)
    )
      throw Error("Use solid borders.");
    if (property === "font-weight" && !/^(normal|bold|[4-8]00)$/.test(value))
      throw Error("Use readable text weights between 400 and 800.");
    node.property = property;
    node.important = true;
  });
  if (!rules || !declarations)
    throw Error("Add at least one CSS rule with a supported declaration.");
  if (!pretty) return generate(ast);
  return ast.children
    .toArray()
    .map((node) => {
      if (node.type !== "Rule") return generate(node);
      return `${generate(node.prelude)} {\n${node.block.children
        .toArray()
        .map((declaration) => "  " + generate(declaration) + ";")
        .join("\n")}\n}`;
    })
    .join("\n\n");
}
