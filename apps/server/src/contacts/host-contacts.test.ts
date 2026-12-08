import { expect, it, vi } from "vitest";
import { createHostContacts } from "./host-contacts.js";

it("maps the Host's answer and never throws", async () => {
  const request = vi.fn<typeof fetch>();
  const contacts = createHostContacts(
    async () => ({ url: "http://127.0.0.1:1", token: "t" }),
    request,
  );
  request.mockResolvedValueOnce(new Response("{}", { status: 200 }));
  expect(await contacts.forget("shop", "contact-1")).toBe("deleted");
  expect(request.mock.calls[0]![0]).toBe(
    "http://127.0.0.1:1/contacts/contact-1/delete",
  );
  request.mockResolvedValueOnce(new Response("{}", { status: 409 }));
  expect(await contacts.forget("shop", "contact-1")).toBe("busy");
  request.mockResolvedValueOnce(new Response("{}", { status: 503 }));
  expect(await contacts.forget("shop", "contact-1")).toBe("unavailable");
  request.mockRejectedValueOnce(new Error("refused"));
  expect(await contacts.forget("shop", "contact-1")).toBe("unavailable");
});
