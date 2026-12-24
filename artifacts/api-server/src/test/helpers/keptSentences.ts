/**
 * The English sentences a source file writes into fields that are kept and translated only when they are read
 * (i18n/stored.ts). The translation finds a sentence by its wording, so a wording that changes in one place and
 * not in the language files would quietly stay English. Reading them out of the source catches that.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";

/** Stands for every value inside a sentence; it also passes as a number. */
const VALUE = "7";

/** Each text the expression can become: both sides of a condition, a template with its values filled in. */
function texts(node: ts.Expression): string[] {
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return texts(node.expression);
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isConditionalExpression(node)) return [...texts(node.whenTrue), ...texts(node.whenFalse)];
  if (ts.isTemplateExpression(node)) {
    return node.templateSpans.reduce<string[]>((starts, span) => {
      const values = ts.isConditionalExpression(span.expression) ? texts(span.expression) : [VALUE];
      return starts.flatMap((start) => (values.length ? values : [VALUE]).map((value) => start + value + span.literal.text));
    }, [node.head.text]);
  }
  return [];
}

/** `fields`: names of properties and tables, and of functions with the position of the argument, as in "push:1". */
export function keptSentences(file: string, fields: readonly string[]): string[] {
  const path = resolve(import.meta.dirname, "../../..", file);
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const found = new Set<string>();
  const add = (node: ts.Node | undefined): void => {
    if (!node) return;
    if (ts.isArrayLiteralExpression(node)) node.elements.forEach((element) => add(ts.isSpreadElement(element) ? element.expression : element));
    else if (ts.isObjectLiteralExpression(node)) node.properties.forEach((property) => { if (ts.isPropertyAssignment(property)) add(property.initializer); });
    else if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) add(node.body);
    else if (ts.isFunctionLike(node)) ts.forEachChild(node, function returns(child): void { if (ts.isReturnStatement(child)) add(child.expression); else ts.forEachChild(child, returns); });
    else if (ts.isExpression(node)) texts(node).filter((text) => /[A-Za-z]{2}/.test(text)).forEach((text) => found.add(text));
  };
  ts.forEachChild(source, function visit(node): void {
    if (ts.isPropertyAssignment(node) && fields.includes(node.name.getText(source))) add(node.initializer);
    if ((ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node)) && node.name && fields.includes(node.name.getText(source))) {
      add(ts.isVariableDeclaration(node) ? node.initializer : node);
    }
    if (ts.isCallExpression(node)) for (const field of fields) {
      const [name, position] = field.split(":");
      if (position && node.expression.getText(source).split(".").pop() === name) add(node.arguments[Number(position)]);
    }
    ts.forEachChild(node, visit);
  });
  return [...found];
}
