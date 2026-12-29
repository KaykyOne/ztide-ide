import { expect, it, vi } from "vitest";
import { gitStatus, type GitStatusResult } from "./ipc";
import { watchedGitStatus } from "./watchedGitStatus";

vi.mock("./ipc", () => ({ gitStatus: vi.fn() }));

it("shares a pending read and starts a fresh read for a newer revision", async () => {
  const status = { is_repo: true, branch: "main", entries: [] } as GitStatusResult;
  const call = vi.mocked(gitStatus);
  call.mockImplementation(async () => status);

  const first = watchedGitStatus("/repo", 1);
  expect(watchedGitStatus("/repo", 1)).toBe(first);
  expect(watchedGitStatus("/repo", 2)).not.toBe(first);
  await expect(first).resolves.toBe(status);
  expect(call).toHaveBeenCalledTimes(2);
  await watchedGitStatus("/repo", 1);
  expect(call).toHaveBeenCalledTimes(3);
});
