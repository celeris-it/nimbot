import { expect, it, vi } from "vitest";
import {
  deleteOpenCodeSession,
  OpenCodeApiError,
  type OpenCodeRequest,
} from "./opencode-api.js";

it("deletes a session by ID and treats an unknown session as deleted", async () => {
  const request = vi.fn<OpenCodeRequest>(async () => undefined);
  await deleteOpenCodeSession(request, "ses_1/x");
  expect(request).toHaveBeenCalledWith("/api/session/ses_1%2Fx", {
    method: "DELETE",
  });
  request.mockRejectedValueOnce(new OpenCodeApiError(404));
  await expect(
    deleteOpenCodeSession(request, "ses_2"),
  ).resolves.toBeUndefined();
  request.mockRejectedValueOnce(new OpenCodeApiError(500));
  await expect(deleteOpenCodeSession(request, "ses_3")).rejects.toThrow();
});
