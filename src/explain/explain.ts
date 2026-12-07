// "Açıkla": a plain-Turkish explanation of one issue, at whatever step it is:
// what was broken, why, what was done, what no longer happens, where it
// stands. Generated once with `claude -p`, cached on disk, regenerated only
// when asked. Self-contained: src/explain/ plus the `e` key in the dashboard.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeCommand, readRepoConfig } from "../config";
import { commitSubjects, diffStat } from "../git";
import { fetchIssue } from "../github";
import { issueFiles } from "../launch";
import { issueBlock } from "../prompts";
import type { RepoContext } from "../repo";
import { reviewView } from "../review/review";
import type { TrackedIssue } from "../state";
import { readState } from "../state";

export type Explanation = {
  text: string;
  /** Fingerprint of the local work it was written from (see `workFingerprint`). */
  fingerprint: string;
  createdAt: string;
};

const DEFAULT_MODEL = "sonnet";

const cacheFile = (repo: RepoContext, number: number): string => join(repo.home, "explanations", `${number}.json`);

const readIfExists = (file: string): string | null => (existsSync(file) ? readFileSync(file, "utf8") : null);

const mtime = (file: string): string => (existsSync(file) ? String(statSync(file).mtimeMs) : "-");

/**
 * What the explanation depends on, from local files only (cheap, no network):
 * status, verdict, PR state and the session/review files. When it changes
 * after an explanation was written, the explanation is shown as outdated.
 */
export const workFingerprint = (repo: RepoContext, number: number): string => {
  const t: TrackedIssue | undefined = readState(repo).issues[String(number)];
  const f = issueFiles(repo, number);
  const review = reviewView(repo, number);
  const parts = [
    t ? `${t.status}|${t.verdict}|${t.round}|${t.pr?.state ?? "-"}|${t.settledAt ? "settled" : ""}` : "untracked",
    mtime(f.report),
    mtime(f.verifyReport),
    review ? `${review.record.id}|${review.record.phase}|${review.record.verdict ?? ""}` : "-",
  ];
  return createHash("sha1").update(parts.join("\n")).digest("hex").slice(0, 12);
};

export const readExplanation = (repo: RepoContext, number: number): Explanation | null => {
  const raw = readIfExists(cacheFile(repo, number));
  return raw ? (JSON.parse(raw) as Explanation) : null;
};

const STAGE: Record<string, string> = {
  queued: "henüz başlamadı (sırada)",
  fixing: "bir Claude oturumu üzerinde çalışıyor",
  fixed: "çalışma bitti, doğrulanacak kod değişikliği yok",
  verifying: "ikinci bir Claude oturumu (doğrulayıcı) işi kontrol ediyor",
  verified: "doğrulayıcı onayladı",
  failed: "doğrulayıcı onaylamadı, deneme hakkı bitti",
  blocked: "çalışan oturum takıldı, bir karar bekliyor",
};

const section = (title: string, body: string | null): string =>
  body?.trim() ? `<${title}>\n${body.trim()}\n</${title}>` : `<${title}>\n(yok)\n</${title}>`;

const buildPrompt = async (repo: RepoContext, number: number): Promise<string> => {
  const issue = await fetchIssue(repo, number);
  const t = readState(repo).issues[String(number)];
  const f = issueFiles(repo, number);
  const review = reviewView(repo, number);
  const [stat, commits] = t
    ? await Promise.all([diffStat(repo, t.branch).catch(() => null), commitSubjects(repo, t.branch).catch(() => [])])
    : [null, []];
  const pr = t?.pr
    ? `PR #${t.pr.number}: ${t.pr.state === "MERGED" ? "birleştirildi (merged)" : t.pr.state === "CLOSED" ? "kapatıldı" : t.pr.isDraft ? "taslak olarak açık" : "açık"}, CI: ${t.pr.checks}`
    : "PR yok";
  const stage = t
    ? `${STAGE[t.status] ?? t.status}${t.settledAt ? "; kullanıcı işi kapattı (settled)" : ""}. ${pr}.`
    : "Bu issue üzerinde henüz hiç çalışılmadı.";
  return [
    "Aşağıda bir GitHub issue'su ve üzerinde şimdiye kadar yapılan iş var. Bunu, projeyi bilen ama bu issue'nun detaylarını bilmeyen birine sade, günlük Türkçe ile anlat.",
    "",
    "Şu başlıkları kullan (markdown `##`), her birinde birkaç kısa cümle:",
    "## Ne bozuktu — kullanıcı ne yaşıyordu, nerede, ne zaman.",
    "## Neden oluyordu — kök neden, basitçe.",
    "## Ne yaptık — hangi değişiklik yapıldı.",
    "## Artık ne oluyor — düzeltmeden sonra kullanıcı ne görüyor, ne artık olmuyor.",
    "## Şu an nerede — hangi aşamada ve sıradaki adım ne.",
    "",
    "Kurallar:",
    '- Ton örneği: "Şu bozuktu, şöyle oluyordu; şunu yaptık, artık olmuyor." Bu kalıbı tekrar etme, ama bu sadelikte yaz.',
    "- Kısa cümleler. Teknik bir terim gerekiyorsa ilk geçtiği yerde parantez içinde kısaca açıkla.",
    "- Dosya yolları ve kod yerine davranışı anlat. Gerekirse en fazla bir iki dosya adı.",
    '- Henüz yapılmamış bir şeyi yapılmış gibi yazma: bir aşama gelmediyse "henüz yapılmadı" de. Raporlarda olmayanı uydurma.',
    '- Raporlar ya da doğrulayıcı "zaten çözülmüştü" diyorsa bunu açıkça söyle.',
    "- Sadece açıklamayı yaz, giriş ya da kapanış cümlesi ekleme.",
    "",
    `Aşama: ${stage}`,
    stat ? `Kod değişikliği: ${stat.commits} commit, ${stat.files} dosya, +${stat.added} −${stat.removed} satır.` : "",
    commits.length > 0 ? `Commit başlıkları:\n${commits.map((c) => `- ${c}`).join("\n")}` : "",
    "",
    issueBlock(issue),
    "",
    section("fixer_report", readIfExists(f.report)),
    section("verifier_report", readIfExists(f.verifyReport)),
    section("blind_pr_review", review ? [review.blind, review.review].filter(Boolean).join("\n\n") : null),
  ]
    .filter((line) => line !== "")
    .join("\n");
};

/** Writes the explanation with `claude -p` (no tools) and caches it. */
export const generateExplanation = async (repo: RepoContext, number: number): Promise<Explanation> => {
  const fingerprint = workFingerprint(repo, number);
  const prompt = await buildPrompt(repo, number);
  const dir = join(repo.home, "explanations");
  mkdirSync(dir, { recursive: true });
  const config = readRepoConfig(repo.home);
  const claude = claudeCommand(config);
  const model = config.explain && typeof config.explain === "object" ? config.explain.model : undefined;
  const proc = Bun.spawn([claude, "-p", "--model", model ?? DEFAULT_MODEL, "--tools", "", "--no-session-persistence"], {
    cwd: dir,
    // Marks it as an issue-runner session: an MCP server it loads stays read-only (src/mcp.ts).
    env: { ...process.env, ISSUE_RUNNER_SESSION: "explain" },
    stdin: new Blob([prompt]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0 || !out.trim()) throw new Error(`claude -p failed: ${(err || out).trim().slice(0, 200)}`);
  const explanation: Explanation = { text: out.trim(), fingerprint, createdAt: new Date().toISOString() };
  const file = cacheFile(repo, number);
  writeFileSync(`${file}.tmp`, `${JSON.stringify(explanation, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
  return explanation;
};
