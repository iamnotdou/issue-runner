import { useCallback } from "react";
import type { RepoContext } from "../repo";
import type { WorktreeSummary } from "../worktrees";
import { listWorktrees } from "../worktrees";
import type { UsePolledReturnType } from "./use-polled";
import { usePolled } from "./use-polled";

const WORKTREES_MS = 15_000;

/** Every worktree of the repo, re-read every 15 s. */
export const useWorktrees = (repo: RepoContext): UsePolledReturnType<WorktreeSummary> => {
  const load = useCallback(() => listWorktrees(repo), [repo]);
  return usePolled(load, WORKTREES_MS);
};
