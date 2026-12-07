import { useCallback, useEffect, useState } from "react";
import type { BranchDetails, BranchSummary } from "../branches";
import { branchDetails, listBranches } from "../branches";
import type { RepoContext } from "../repo";
import type { UsePolledReturnType } from "./use-polled";
import { usePolled } from "./use-polled";

const BRANCHES_MS = 15_000;

/** Every local and origin branch, re-read from the local refs every 15 s (no fetch). */
export const useBranches = (repo: RepoContext): UsePolledReturnType<BranchSummary> => {
  const load = useCallback(() => listBranches(repo), [repo]);
  return usePolled(load, BRANCHES_MS);
};

export type UseBranchDetailsReturnType = { details: BranchDetails | null; loading: boolean };

/** The hovered branch's commits and files, read when it (or its head) changes. */
export const useBranchDetails = (repo: RepoContext, branch: BranchSummary | null): UseBranchDetailsReturnType => {
  const [details, setDetails] = useState<BranchDetails | null>(null);
  const [loading, setLoading] = useState(false);
  const key = branch ? `${branch.name}@${branch.sha}` : null;
  useEffect(() => {
    setDetails(null);
    if (!branch) return;
    let alive = true;
    setLoading(true);
    // A short wait, so holding ↓ through the list doesn't run git for every row.
    const timer = setTimeout(() => {
      void branchDetails(repo, branch)
        .then((d) => alive && setDetails(d))
        .finally(() => alive && setLoading(false));
    }, 120);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [repo, key]);
  return { details, loading };
};
