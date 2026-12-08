import { useCallback } from "react";
import type { DraftListJson } from "../json";
import { draftList } from "../operations";
import type { RepoContext } from "../repo";
import { usePolled } from "./use-polled";

const DRAFTS_MS = 3_000;

type UseDraftsReturnType = { list: DraftListJson | null; refresh: () => void };

/** Every draft, the find run going or last, and the accept rate: local files, re-read every 3 s. */
export const useDrafts = (repo: RepoContext): UseDraftsReturnType => {
  const load = useCallback(async () => [draftList(repo, true)], [repo]);
  const { data, refresh } = usePolled(load, DRAFTS_MS);
  return { list: data[0] ?? null, refresh };
};
