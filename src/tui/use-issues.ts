import { useCallback } from "react";
import type { IssueSummary } from "../github";
import { listOpenIssues } from "../github";
import type { RepoContext } from "../repo";
import { usePolled } from "./use-polled";

const ISSUES_MS = 60_000;

export type UseIssuesReturnType = {
  issues: IssueSummary[];
  loading: boolean;
  error: string | null;
  refresh: () => void;
};

/** Open issues, reloaded every minute. */
export const useIssues = (repo: RepoContext): UseIssuesReturnType => {
  const load = useCallback(() => listOpenIssues(repo), [repo]);
  const { data, loading, error, refresh } = usePolled(load, ISSUES_MS);
  return { issues: data, loading, error, refresh };
};
