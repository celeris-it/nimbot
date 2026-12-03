import { Marked } from "marked";

function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, (character) => {
    return {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[character]!;
  });
}

const markdown = new Marked({
  gfm: true,
  breaks: true,
  async: false,
  renderer: {
    html: ({ text }) => escapeHtml(text),
    image: ({ text }) => escapeHtml(text),
    checkbox: ({ checked }) => (checked ? "☑ " : "☐ "),
  },
});

const elements = [
  "p",
  "br",
  "strong",
  "em",
  "del",
  "a",
  "ul",
  "ol",
  "li",
  "blockquote",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "pre",
  "code",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
];
const attributes = ["href", "title", "start", "align"];
type SafeElement = HTMLElement & {
  setHTML?: (
    html: string,
    options: {
      sanitizer: { elements: string[]; attributes: string[] };
    },
  ) => void;
};
let purifier: typeof import("dompurify").default | undefined;
let preparation: Promise<void> | undefined;

// Prepare before updating the transcript so rendering and scroll restoration
// happen in the same Svelte tick, including browsers without setHTML().
export function prepareMarkdown(): Promise<void> {
  if ("setHTML" in Element.prototype) return Promise.resolve();
  preparation ??= import("dompurify")
    .then((module) => {
      purifier = module.default;
    })
    .catch((error: unknown) => {
      preparation = undefined;
      throw error;
    });
  return preparation;
}

export function renderMarkdown(node: HTMLElement, text: string) {
  const html = markdown.parse(text) as string;
  if ("setHTML" in Element.prototype) {
    (node as SafeElement).setHTML!(html, {
      sanitizer: { elements, attributes },
    });
  } else if (purifier) {
    node.innerHTML = purifier.sanitize(html, {
      ALLOWED_TAGS: [...elements, "#text"],
      ALLOWED_ATTR: attributes,
      ALLOW_ARIA_ATTR: false,
      ALLOW_DATA_ATTR: false,
      KEEP_CONTENT: false,
    });
  } else {
    node.textContent = text;
    return;
  }
  for (const link of node.querySelectorAll("a")) {
    const href = link.getAttribute("href") ?? "";
    if (/^https?:\/\//i.test(href)) {
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.className = "link";
    } else {
      link.replaceWith(...link.childNodes);
    }
  }
  for (const table of node.querySelectorAll("table")) {
    const wrapper = document.createElement("div");
    wrapper.className = "overflow-x-auto";
    wrapper.tabIndex = 0;
    table.before(wrapper);
    wrapper.append(table);
  }
  for (const block of node.querySelectorAll("pre")) block.tabIndex = 0;
  return {
    update: (next: string) => {
      renderMarkdown(node, next);
    },
  };
}
