/** WhatsApp rejects text messages longer than this. */
export const WHATSAPP_TEXT_LIMIT = 4096;

// Match code and escapes before inline markup, like the Telegram formatter.
const markup = new RegExp(
  [
    /^ {0,3}```[\w+-]*[^\S\n]*\n(?<block>[\s\S]*?)(?:^ {0,3}```[^\S\n]*$|(?![\s\S]))/,
    /(?<escaped>\\[\\`*_~[\]#])/,
    /`(?<code>[^`\n]+)`/,
    /^ {0,3}#{1,6}[^\S\n]+(?<heading>[^\n]+?)[^\S\n]*#*[^\S\n]*$/,
    /\*\*(?<bold>[^*\n]+)\*\*/,
    /__(?<underscoreBold>[^_\n]+)__/,
    /~~(?<strike>[^~\n]+)~~/,
    /(?<![\w*])\*(?<italic>[^*\s][^*\n]*?)\*(?![\w*])/,
    /(?<![\w_])_(?<underscoreItalic>[^_\s][^_\n]*?)_(?![\w_])/,
    /\[(?<label>[^\][\n]+)\]\((?<url>https?:\/\/(?:[^\s()]|\([^\s()]*\))+)\)/,
  ]
    .map((pattern) => pattern.source)
    .join("|"),
  "gm",
);

function convert(markdown: string, plain: boolean) {
  let text = "";
  let cursor = 0;
  for (const match of markdown.matchAll(markup)) {
    const groups = match.groups!;
    text += markdown.slice(cursor, match.index);
    cursor = match.index + match[0].length;
    const block = groups.block?.replace(/\r?\n$/, "");
    const bold = groups.bold ?? groups.underscoreBold ?? groups.heading;
    const italic = groups.italic ?? groups.underscoreItalic;
    if (block?.trim()) text += plain ? block : "```\n" + block + "\n```";
    else if (groups.code?.trim())
      text += plain ? groups.code : "`" + groups.code + "`";
    else if (bold?.trim()) text += plain ? bold : `*${bold}*`;
    else if (groups.strike?.trim())
      text += plain ? groups.strike : `~${groups.strike}~`;
    else if (italic?.trim()) text += plain ? italic : `_${italic}_`;
    else if (groups.label?.trim() && groups.url && URL.canParse(groups.url))
      text += `${groups.label} (${groups.url})`;
    else text += groups.escaped?.slice(1) ?? match[0];
  }
  return text + markdown.slice(cursor);
}

/** Converts common Markdown to WhatsApp's `*bold*`, `_italic_`, `~strike~` and monospace. */
export function formatWhatsAppMarkdown(markdown: string) {
  return convert(markdown, false);
}

/** The same text without formatting markers, for a delivery Meta rejected as formatted. */
export function plainWhatsAppText(markdown: string) {
  return convert(markdown, true);
}

/**
 * Splits text into parts of at most `limit` characters, preferring line
 * breaks, and closes and reopens monospace blocks that cross a split.
 */
export function splitWhatsAppText(text: string, limit = WHATSAPP_TEXT_LIMIT) {
  const fence = "```";
  const parts: string[] = [];
  let rest = text;
  let reopen = false;
  while (rest) {
    const prefix: string = reopen ? fence + "\n" : "";
    const room = limit - prefix.length - fence.length - 1;
    if (prefix.length + rest.length <= limit) {
      parts.push(prefix + rest);
      break;
    }
    const characters = Array.from(rest);
    let cut = characters.slice(0, room).join("");
    const newline = cut.lastIndexOf("\n");
    if (newline > room / 2) cut = cut.slice(0, newline + 1);
    rest = rest.slice(cut.length);
    let part: string = prefix + cut;
    const open: boolean = (part.split(fence).length - 1) % 2 === 1;
    if (open) part = part.replace(/\n?$/, "\n") + fence;
    reopen = open;
    parts.push(part);
  }
  return parts.filter((part) => part.trim());
}
