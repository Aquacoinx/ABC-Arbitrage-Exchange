import { readFileSync } from "node:fs";
import * as ts from "typescript";

const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
const scripts = [...html.matchAll(/<script\\b[^>]*>([\\s\\S]*?)<\\/script>/gi)];
if (scripts.length === 0) throw new Error("No inline JavaScript blocks found in web/index.html");

let failed = false;
for (const [index, match] of scripts.entries()) {
  const source = ts.createSourceFile(
    `web-inline-${index + 1}.js`,
    match[1] ?? "",
    ts.ScriptTarget.ES2022,
    true,
    ts.ScriptKind.JS,
  );
  for (const diagnostic of source.parseDiagnostics) {
    failed = true;
    const location = diagnostic.file?.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
    const position = location ? `:${location.line + 1}:${location.character + 1}` : "";
    process.stderr.write(`web/index.html script ${index + 1}${position}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\\n")}\\n`);
  }
}
if (failed) process.exitCode = 1;
else process.stdout.write(`Parsed ${scripts.length} inline JavaScript blocks in web/index.html\\n`);
