import { readdirSync, readFileSync } from "node:fs";
import { posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import {
  moduleDependencies,
  type ModuleName,
} from "../src/modules/manifest.ts";

export const LEGACY_APP_SERVER_EXCEPTIONS: Readonly<
  Record<string, { removeInWave: string }>
> = {
  "src/server/academic-eligibility.ts": { removeInWave: "Wave 1" },
  "src/server/knowledge-base.ts": { removeInWave: "Wave 2" },
  "src/server/rag-chat.ts": { removeInWave: "Wave 3" },
  "src/server/advisory-tickets.ts": { removeInWave: "Wave 4" },
};

function isAllowedAppServerTarget(target: string): boolean {
  if (target.startsWith("src/server/composition/")) return true;
  if (/^src\/server\/(?:[a-z-]+-)?next-adapter\.tsx?$/.test(target))
    return true;
  return Object.hasOwn(LEGACY_APP_SERVER_EXCEPTIONS, target);
}

export function inspectModuleSource(file: string, source: string): string[] {
  const normalized = file.replaceAll("\\", "/");
  const match = /^src\/modules\/([^/]+)\/([^/]+)/.exec(normalized);
  const composition = normalized.startsWith("src/server/composition/");
  const appEntry = normalized.startsWith("src/app/");
  if (!match && !composition && !appEntry) return [];
  const moduleName = match?.[1];
  const layer = match?.[2];
  const publicEntry = layer === "public.ts" || layer === "index.ts";
  const inner = ["domain", "application", "ports"].includes(layer ?? "");
  const errors: string[] = [];
  const tree = ts.createSourceFile(
    normalized,
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const report = (node: ts.Node, reason: string) => {
    const line =
      tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
    errors.push(`${normalized}:${line}: ${reason}`);
  };
  if (moduleName && !Object.hasOwn(moduleDependencies, moduleName)) {
    report(tree, `Unknown module: ${moduleName}`);
  }
  if (
    moduleName &&
    !publicEntry &&
    !["domain", "application", "ports", "infrastructure"].includes(layer ?? "")
  ) {
    report(tree, `Unclassified module layer: ${layer}`);
  }

  function inspectImport(node: ts.Node, specifier: string) {
    const target = specifier.startsWith("@/")
      ? posix.normalize(`src/${specifier.slice(2)}`)
      : specifier.startsWith(".")
        ? posix.normalize(posix.join(posix.dirname(normalized), specifier))
        : null;

    if (appEntry && target) {
      const modMatch = /^src\/modules\/([^/]+)\/(.+)$/.exec(target);
      if (modMatch) {
        const publicApi = /^(public|index)\.(ts|tsx)$/.test(modMatch[2]!);
        if (!publicApi) {
          report(
            node,
            `App entry points must use the public API of ${modMatch[1]}, not ${specifier}`,
          );
        }
      }
      if (
        target.startsWith("src/server/") &&
        !isAllowedAppServerTarget(target)
      ) {
        report(
          node,
          `App entry points must use module public APIs, composition, or HTTP adapters instead of ${specifier}`,
        );
      }
      return;
    }

    if (inner || publicEntry) {
      if (!target && !["node:crypto", "node:buffer"].includes(specifier)) {
        report(
          node,
          `Inner layers cannot import external adapter ${specifier}`,
        );
      }
      if (
        target &&
        /^(src\/app\/|src\/server\/)|\/infrastructure\//.test(target)
      ) {
        report(
          node,
          `Inner layers cannot depend on infrastructure: ${specifier}`,
        );
      }
      if (
        inner &&
        layer !== "application" &&
        target?.includes("/application/")
      ) {
        report(node, `${layer} cannot depend on application`);
      }
      if (layer === "domain" && target?.includes("/ports/")) {
        report(node, "Domain rules cannot depend on application ports");
      }
      if (
        (layer === "domain" || layer === "ports") &&
        target &&
        /\/(public|index)\.tsx?$/.test(target)
      ) {
        report(
          node,
          "Domain and ports cannot depend on an application public entry point",
        );
      }
    }
    const other = target && /^src\/modules\/([^/]+)\/(.+)$/.exec(target);
    if (other && other[1] !== moduleName && moduleName) {
      const allowed = moduleDependencies[moduleName as ModuleName] as
        readonly string[] | undefined;
      if (!allowed?.includes(other[1]!)) {
        report(
          node,
          `Undeclared module dependency: ${moduleName} -> ${other[1]}`,
        );
      }
      const publicApi = /^(public|index)\.(ts|tsx)$/.test(other[2]!);
      const infrastructureReadApi =
        layer === "infrastructure" && other[2] === "infrastructure/public.ts";
      if (
        (!publicApi && !infrastructureReadApi) ||
        layer === "domain" ||
        layer === "ports"
      ) {
        report(node, `Use the public API of ${other[1]}, not ${specifier}`);
      }
    }
  }

  function visit(node: ts.Node) {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      inspectImport(node, node.moduleSpecifier.text);
    }
    if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      inspectImport(node, node.argument.literal.text);
    }
    if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      inspectImport(node, node.moduleReference.expression.text);
    }
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        node.expression.getText(tree) === "require")
    ) {
      const argument = node.arguments[0];
      if (argument && ts.isStringLiteral(argument))
        inspectImport(node, argument.text);
      else if (inner)
        report(
          node,
          "Dynamic dependency names are not allowed in inner layers",
        );
    }
    if (
      (inner || composition || publicEntry) &&
      (ts.isStringLiteral(node) ||
        ts.isTemplateLiteralToken(node) ||
        ts.isTemplateExpression(node))
    ) {
      if (
        /\b(?:SELECT\b[\s\S]*?\bFROM\b|SELECT\s+[\w."]+\s*\(|INSERT\s+INTO\b|UPDATE\s+[\w."]+\s+SET\b|DELETE\s+FROM\b|BEGIN\s+TRANSACTION\b)/i.test(
          ts.isTemplateExpression(node) ? node.getText(tree) : node.text,
        )
      ) {
        report(node, "SQL belongs in a PostgreSQL adapter");
      }
    }
    if (
      inner &&
      (ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node)) &&
      /^process(?:\.env|\[['"]env['"]\])/.test(node.getText(tree))
    ) {
      report(node, "Pass deployment configuration from the composition root");
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return errors;
}

export function checkArchitecture(root = "src"): string[] {
  const errors: string[] = [];
  function walk(directory: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = `${directory}/${entry.name}`;
      if (entry.isDirectory()) walk(file);
      else if (/\.tsx?$/.test(file))
        errors.push(...inspectModuleSource(file, readFileSync(file, "utf8")));
    }
  }
  walk(root);
  return errors;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const errors = checkArchitecture();
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else {
    const remaining = Object.keys(LEGACY_APP_SERVER_EXCEPTIONS).length;
    console.log(
      remaining === 0
        ? "Architecture boundaries passed (all modules, composition roots, and app entry points)."
        : `Architecture boundaries passed (modules, composition roots, and app entry points; ${remaining} legacy server exception(s) remaining).`,
    );
  }
}
