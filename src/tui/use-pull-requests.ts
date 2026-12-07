import { useCallback } from "react";
import type { PullRequestSummary } from "../github";
import { listOpenPullRequests } from "../github";
import type { RepoContext } from "../repo";
import { usePolled } from "./use-polled";

const PRS_MS = 30_000;

export type UsePullRequestsReturnType = {
  pullRequests: PullRequestSummary[];
  loading: boolean;
  error: string | null;
  refreshing: boolean;
  updatedAt: number | null;
  refresh: () => void;
};

/** Open PRs (state, checks, reviews), reloaded every 30 s. */
export const usePullRequests = (repo: RepoContext): UsePullRequestsReturnType => {
  const load = useCallback(() => listOpenPullRequests(repo), [repo]);
  const { data, ...rest } = usePolled(load, PRS_MS);
  return { pullRequests: data, ...rest };
};
