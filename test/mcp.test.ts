import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer, insideSession } from "../src/mcp";
import type { RepoContext } from "../src/repo";

const connect = async (readOnly = false): Promise<Client> => {
  const repo = { slug: "o/r", home: "/nonexistent" } as RepoContext;
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMcpServer(repo, { readOnly }).connect(serverSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
  return client;
};

describe("MCP server", () => {
  test("a few outcome tools; only the ones that only look are read-only", async () => {
    const { tools } = await (await connect()).listTools();
    const readOnly = tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name);
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "activity",
        "approve_plan",
        "cancel_find",
        "cancel_pr_review",
        "find_issues",
        "list_drafts",
        "open_draft",
        "reject_draft",
        "issue_details",
        "list_prs",
        "merge_pr",
        "message_fixer",
        "open_pr",
        "pr_review_report",
        "push_to_pr",
        "reject_plan",
        "release_issue",
        "review_pr",
        "send_back",
        "settle_issue",
        "start_issues",
        "verify_again",
        "work_status",
      ].sort(),
    );
    expect(readOnly.sort()).toEqual([
      "activity",
      "issue_details",
      "list_drafts",
      "list_prs",
      "pr_review_report",
      "work_status",
    ]);
  });

  test("merge_pr is the one destructive tool; tools that act on GitHub say so", async () => {
    const { tools } = await (await connect()).listTools();
    expect(tools.filter((t) => t.annotations?.destructiveHint).map((t) => t.name)).toEqual(["merge_pr"]);
    const github = tools.filter((t) => !t.annotations?.readOnlyHint && t.annotations?.openWorldHint).map((t) => t.name);
    expect(github.sort()).toEqual(["merge_pr", "open_draft", "open_pr", "push_to_pr", "review_pr"]);
  });

  test("tells the agent to act on GitHub only when asked", async () => {
    expect((await connect()).getInstructions()).toContain("only when the user asked");
  });

  test("inside an issue-runner session only the read-only tools are offered", async () => {
    const client = await connect(true);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "activity",
      "issue_details",
      "list_drafts",
      "list_prs",
      "pr_review_report",
      "work_status",
    ]);
    expect(client.getInstructions()).toContain("Read-only here");
  });

  test("a session is recognised by the variables its launcher sets", () => {
    expect(insideSession({})).toBe(false);
    expect(insideSession({ ISSUE_RUNNER_SESSION: "fixer" })).toBe(true);
    expect(insideSession({ ISSUE_RUNNER_ISSUE: "12" })).toBe(true);
    expect(insideSession({ PR_REVIEW_REPORT: "/x" })).toBe(true);
  });
});
