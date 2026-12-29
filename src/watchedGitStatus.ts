import { gitStatus } from "./ipc";

const pending = new Map<string, ReturnType<typeof gitStatus>>();

/** Share the watcher read across UI surfaces. A newer watcher revision can
 * start its own read even while an older one is still running. */
export function watchedGitStatus(path: string, revision?: number) {
  const key = JSON.stringify([path, revision]);
  const current = pending.get(key);
  if (current) return current;
  const request = gitStatus(path).finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}
