import { expect, it } from "vitest";
import {
  formatWhatsAppMarkdown,
  plainWhatsAppText,
  splitWhatsAppText,
} from "./whatsapp-markdown.js";

it("converts common Markdown to WhatsApp formatting", () => {
  expect(
    formatWhatsAppMarkdown(
      "# Plan\n**Bold** and __also__, *italic* or _this_, ~~gone~~, `x = 1`, [docs](https://example.com/a)",
    ),
  ).toBe(
    "*Plan*\n*Bold* and *also*, _italic_ or _this_, ~gone~, `x = 1`, docs (https://example.com/a)",
  );
  expect(formatWhatsAppMarkdown("```ts\nconst a = 1;\n```\nafter")).toBe(
    "```\nconst a = 1;\n```\nafter",
  );
  expect(formatWhatsAppMarkdown("snake_case_name and 2*3*4 \\*x\\*")).toBe(
    "snake_case_name and 2*3*4 *x*",
  );
});

it("falls back to plain text without formatting markers", () => {
  expect(
    plainWhatsAppText(
      "**Bold** _it_ ~~s~~ `c` [l](https://e.com)\n```\nblock\n```",
    ),
  ).toBe("Bold it s c l (https://e.com)\nblock");
});

it("splits long replies at line breaks within the limit and keeps code blocks closed", () => {
  const text = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
  const parts = splitWhatsAppText(text, 50);
  expect(parts.every((part) => part.length <= 50)).toBe(true);
  expect(parts.join("").replace(/\n/g, "")).toBe(text.replace(/\n/g, ""));
  const code = "```\n" + "x".repeat(30) + "\n" + "y".repeat(30) + "\n```";
  const split = splitWhatsAppText(code, 50);
  expect(split.length).toBeGreaterThan(1);
  for (const part of split) {
    expect(part.length).toBeLessThanOrEqual(50);
    expect((part.match(/```/g) ?? []).length % 2).toBe(0);
  }
  expect(splitWhatsAppText("😀".repeat(10), 8).join("")).toBe("😀".repeat(10));
  expect(splitWhatsAppText("short")).toEqual(["short"]);
});
