// Inspect only the calls on the element itself. A nested child's label or
// event handler cannot satisfy its parent's control contract.
import * as is from "typescript-api/ast/is";

const methodsOf = (element, ancestors) => {
  const methods = new Map();
  let receiver = element;
  for (let i = ancestors.length - 1; i > 0; i -= 2) {
    const access = ancestors[i];
    const call = ancestors[i - 1];
    if (
      !is.isPropertyAccessExpression(access) ||
      access.expression !== receiver ||
      !is.isCallExpression(call) ||
      call.expression !== access
    ) {
      break;
    }
    const name = access.name.text;
    if (name === "children") {
      break;
    }
    methods.set(name, call.arguments);
    receiver = call;
  }
  return methods;
};

const attributesOf = (methods) => {
  const names = new Set();
  const attrs = methods.get("attrs")?.[0];
  if (attrs && is.isObjectLiteralExpression(attrs)) {
    for (const field of attrs.properties) {
      names.add(field.name?.text);
    }
  }
  const attr = methods.get("attr")?.[0];
  if (attr && is.isStringLiteral(attr)) {
    names.add(attr.text);
  }
  return names;
};

const controls = new Set([
  "input",
  "select",
  "textarea",
  "button",
  "table",
  "h1",
]);
const statusClass =
  /^(?:status|(?:[\w-]+[-_])?(?:badge|status-dot|status-pill))$/u;

const checkButton = (methods, attrs, node, flag) => {
  const classes = methods.get("class") ?? [];
  const styled =
    classes.some((arg) => arg.text === "button") &&
    classes.some((arg) =>
      /^button-(?:primary|secondary|ghost|danger)$/u.test(arg.text)
    ) &&
    classes.some((arg) => /^button-(?:sm|md|lg)$/u.test(arg.text));
  const toggle = attrs.has("aria-pressed") || attrs.has("aria-expanded");
  if (
    !attrs.has("type") ||
    (!styled && !(toggle && methods.get("on")?.[0]?.text === "click"))
  ) {
    flag(
      node,
      "ui-button",
      "Use Button or IconButton, or a typed interactive toggle with its state"
    );
  }
};
const inputType = (methods) =>
  methods
    .get("attrs")?.[0]
    ?.properties?.find((field) => field.name?.text === "type")?.initializer
    ?.text;
const eventOf = (methods) => methods.get("on")?.[0]?.text;
const namedField = (attrs) =>
  attrs.has("aria-label") || attrs.has("aria-labelledby");
const checkField = (tag, methods, attrs, node, flag) => {
  const event = eventOf(methods);
  const named = namedField(attrs);
  const controlled = attrs.has("value") || methods.has("value");
  if (tag === "select" && named && controlled && event === "change") {
    return;
  }
  if (tag === "input") {
    const type = inputType(methods);
    if (type === "search" && named && controlled && event === "input") {
      return;
    }
    if (
      attrs.has("data-filter") &&
      controlled &&
      event === "input" &&
      ["text", "search"].includes(type)
    ) {
      return;
    }
    if (
      type === "checkbox" &&
      named &&
      attrs.has("checked") &&
      event === "change"
    ) {
      return;
    }
  }
  flag(
    node,
    "ui-field",
    "Use TextField, Checkbox, Select or a labelled controlled native selector"
  );
};

export const checkConsolePattern = (node, ancestors, flag) => {
  if (
    is.isCallExpression(node) &&
    is.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "class"
  ) {
    if (
      node.arguments.some(
        (arg) => is.isStringLiteral(arg) && statusClass.test(arg.text)
      )
    ) {
      flag(
        node.expression.name,
        "ui-status",
        "Use Status or StatusBadge for a labelled state"
      );
    }
    return;
  }
  if (
    !is.isPropertyAccessExpression(node) ||
    !is.isIdentifier(node.expression) ||
    !/(?:^h$|H$|^html$)/u.test(node.expression.text)
  ) {
    return;
  }
  const tag = node.name.text;
  if (!controls.has(tag)) {
    return;
  }
  if (tag === "h1") {
    flag(node, "ui-heading", "Use PageHeader or PageLayout for the page title");
    return;
  }
  if (tag === "table") {
    flag(node, "ui-table", "Use DataTable and NarrowDataTable for collections");
    return;
  }
  const methods = methodsOf(node, ancestors);
  const attrs = attributesOf(methods);
  if (tag === "button") {
    checkButton(methods, attrs, node, flag);
    return;
  }
  checkField(tag, methods, attrs, node, flag);
};
