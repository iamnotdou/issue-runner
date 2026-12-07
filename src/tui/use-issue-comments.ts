import { useEffect, useRef, useState } from "react";
import type { GithubIssue } from "../github";
import { fetchIssue } from "../github";
import type { RepoContext } from "../repo";

export type IssueComment = GithubIssue["comments"][number];

export type UseIssueCommentsReturnType = { comments: IssueComment[] | null; loading: boolean };

/** Comments of the hovered issue — fetched after the cursor rests for a moment, then cached. */
export const useIssueComments = (repo: RepoContext, number: number | null): UseIssueCommentsReturnType => {
  const cache = useRef(new Map<number, IssueComment[]>());
  const [, setVersion] = useState(0);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (number === null || cache.current.has(number)) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(() => {
      fetchIssue(repo, number)
        .then((issue) => {
          cache.current.set(number, issue.comments);
          if (!cancelled) setVersion((v) => v + 1);
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [repo, number]);

  return { comments: number === null ? null : (cache.current.get(number) ?? null), loading };
};
