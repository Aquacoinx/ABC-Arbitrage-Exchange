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

test("participant portal exposes the ABC hold, deposit, verification and cancellation journey", () => {
  const html = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
  const moduleSource = html.slice(html.indexOf('<script type="module">'));
  assert.match(html, /id="cycle-start-hold"/);
  const holdOptions = html.match(/<select id="cycle-wait-band">([\s\S]*?)<\/select>/)?.[1] ?? "";
  assert.equal((holdOptions.match(/<option value="\d{7,8}"/g) ?? []).length, 24);
  assert.match(html, /id="cycle-send-deposit"/);
  assert.match(html, /id="verify-cycle-deposit"/);
  assert.match(html, /id="cycle-cancel"[^>]*>Cancel this ABC cycle</);
  assert.match(moduleSource, /action: "abc-schedule"/);
  assert.match(moduleSource, /action: "abc-status"/);
  assert.match(moduleSource, /action: "abc-prepare-deposit"/);
  assert.match(moduleSource, /action: "abc-deposit"/);
  assert.match(moduleSource, /action: "abc-cancel"/);
  assert.doesNotMatch(html, /id="cycle-return-abc"/);
});

test("participant footer reflects approved programme terms and operating model", () => {
  const html = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
  assert.match(html, /Automated programme processing/);
  assert.match(html, /Manual review for exceptions/);
  assert.match(html, /Participant terms and privacy notice approved/);
  assert.doesNotMatch(html, /Participant-signed Pons swaps|Manual programme settlement|Terms pending legal review/);
});
