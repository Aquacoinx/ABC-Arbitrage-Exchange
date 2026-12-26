import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as ts from "typescript";

test("participant portal quote module parses and exposes the quote review controls", () => {
  const html = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
  const marker = '<script type="module">';
  const start = html.indexOf(marker);
  const end = html.indexOf("</script>", start);
  assert.ok(start >= 0 && end > start, "participant portal module script must exist");
  const moduleSource = html.slice(start + marker.length, end);
  const parsed = ts.transpileModule(moduleSource, {
    compilerOptions: { allowJs: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    reportDiagnostics: true,
  });
  const errors = (parsed.diagnostics ?? []).filter((item) => item.category === ts.DiagnosticCategory.Error);
  assert.deepEqual(errors, [], errors.map((item) => ts.flattenDiagnosticMessageText(item.messageText, "\n")).join("\n"));
  assert.match(html, /id="quote-panel"/);
  assert.match(html, /id="request-quote"/);
  assert.match(moduleSource, /function requestParticipantQuote/);
  assert.match(moduleSource, /projectBuybackOfferUsdGAtomic/);
});
