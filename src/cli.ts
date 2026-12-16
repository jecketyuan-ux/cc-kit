import { createInterface } from "node:readline";
import { Command } from "commander";
import { printDoctorReport, runDoctor } from "./commands/doctor.js";
import { initProject, printInitResult } from "./commands/init.js";
import { addSkill, InstallCancelledError, listSkills, printAddResult, removeSkill } from "./commands/skill.js";
import { displayPath, errorMessage } from "./lib/fs.js";
import { formatReview, type InstallReview } from "./lib/review.js";
import { printable, printableLines, redactCredentials } from "./lib/text.js";
import { VERSION } from "./version.js";

const program = new Command();

program
  .name("cc-kit")
  .description(
    "Claude Code Kit — bootstrap, install, and validate skills, hooks, and CLAUDE.md. Local filesystem only; no telemetry or API keys.",
  )
  .version(VERSION);

program
  .command("init")
  .description("Scaffold .claude/ with CLAUDE.md, example hooks, and one example skill")
  .option(
    "-f, --force",
    "Update existing files: replace CLAUDE.md and the example skill, merge cc-kit hooks into settings.json (keeps other settings; writes .bak copies first)")
  .option("-C, --cwd <path>", "Project directory (default: the current directory)")
  .action((opts: { force?: boolean; cwd?: string }) => {
    const result = initProject({ cwd: opts.cwd, force: opts.force });
    printInitResult(result);
  });

const skill = program.command("skill").description("List, add, or remove Claude Code skills");

skill
  .command("list")
  .description("List installed skills (project and personal)")
  .option("-g, --global", "List personal skills only (~/.claude/skills/)")
  .option("-p, --project", "List project skills only (.claude/skills/)")
  .option("--json", "Print JSON")
  .option("-C, --cwd <path>", "Project directory (default: the current directory)")
  .action((opts: { global?: boolean; project?: boolean; json?: boolean; cwd?: string }) => {
    listSkills(opts);
  });

skill
  .command("add")
  .description(
    "Add skills into .claude/skills/ (or ~/.claude/skills/ with --global). Files are staged and checked first; git sources and skills with scripts, hooks, or allowed-tools are shown for review and need confirmation.",
  )
  .argument(
    "<source>",
    "./local/path, starter pack name (pr-review), owner/repo[#ref:path], github:owner/repo, https://github.com/owner/repo/tree/<ref>/<path>, or a git URL[#ref:path]",
  )
  .option("-g, --global", "Install into ~/.claude/skills/")
  .option("-n, --name <name>", "Install a single skill under this name (rewrites `name` in the installed SKILL.md)")
  .option("-f, --force", "Replace an existing skill with the same name (restored if the install fails)")
  .option("-y, --yes", "Install without asking for confirmation (the review is still printed)")
  .option("-C, --cwd <path>", "Project directory (default: the current directory)")
  .action(
    async (
      source: string,
      opts: { global?: boolean; name?: string; force?: boolean; yes?: boolean; cwd?: string },
    ) => {
      const controller = new AbortController();
      const onSignal = (): void => controller.abort();
      process.on("SIGINT", onSignal);
      process.on("SIGTERM", onSignal);
      try {
        const result = await addSkill(source, {
          ...opts,
          signal: controller.signal,
          onProgress: (message) => {
            process.stderr.write(`${message}\n`);
          },
          onReview: (review) => {
            process.stderr.write(`${formatReview(review, process.cwd(), process.stderr.columns)}\n`);
          },
          confirm: (review) => confirmInstall(review, controller.signal),
        });
        printAddResult(result, Boolean(opts.global));
      } finally {
        process.off("SIGINT", onSignal);
        process.off("SIGTERM", onSignal);
      }
    },
  );

skill
  .command("remove")
  .description("Remove an installed skill by name")
  .argument("<name>", "Skill directory name")
  .option("-g, --global", "Remove from ~/.claude/skills/")
  .option("-C, --cwd <path>", "Project directory (default: the current directory)")
  .action((name: string, opts: { global?: boolean; cwd?: string }) => {
    const dest = removeSkill(name, opts);
    console.log(`✓ removed ${displayPath(dest)}`);
  });

program
  .command("doctor")
  .description("Validate SKILL.md frontmatter, hooks JSON shape, and report missing pieces")
  .option("-g, --global", "Also check personal skills in ~/.claude/skills/")
  .option("--no-packs", "Skip bundled packs/ skills")
  .option("-C, --cwd <path>", "Project directory (default: the current directory)")
  .action((opts: { global?: boolean; packs?: boolean; cwd?: string }) => {
    const report = runDoctor({
      cwd: opts.cwd,
      global: opts.global,
      packs: opts.packs,
    });
    printDoctorReport(report);
    process.exitCode = report.ok ? 0 : 1;
  });

program.configureHelp({
  sortSubcommands: true,
});

async function confirmInstall(review: InstallReview, signal: AbortSignal): Promise<boolean> {
  if (!process.stdin.isTTY) {
    throw new Error(
      `Refusing to install without confirmation because stdin is not a terminal.\nAfter reviewing the details above, re-run with --yes:\n  ${rerunWith("--yes")}`,
    );
  }
  const count = review.skills.length;
  return askYesNo(`Install ${count === 1 ? "this skill" : `these ${count} skills`}? [y/N] `, signal);
}

/** No answer, because of Ctrl-C, the end of the input or `signal`, is a no. */
function askYesNo(question: string, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr, signal });
    let answered = false;
    rl.on("SIGINT", () => rl.close());
    rl.on("close", () => {
      if (!answered) {
        process.stderr.write("\n");
        resolve(false);
      }
    });
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      resolve(/^y(es)?$/i.test(answer.trim()));
    });
  });
}

/** The current command line with `flag` added, quoted for copy and paste. */
function rerunWith(flag: string): string {
  const args = process.argv.slice(2);
  const shown = args.map(redactCredentials);
  const command = ["cc-kit", ...shown, ...(args.includes(flag) ? [] : [flag])].map(quoteArg).join(" ");
  const hidden = shown.some((arg, index) => arg !== args[index]);
  return `${printable(command)}${hidden ? "\n(the credentials in the URL are hidden here)" : ""}`;
}

function quoteArg(arg: string): string {
  if (/^[A-Za-z0-9_/.:=@%+,#~-]+$/.test(arg)) {
    return arg;
  }
  if (process.platform === "win32") {
    return `"${arg.replace(/"/g, '\\"')}"`;
  }
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

async function main(): Promise<void> {
  try {
    await program.parseAsync(process.argv);
  } catch (error) {
    // Last stop for text from git, the file system and the file names in it.
    console.error(`cc-kit: ${printableLines(redactCredentials(errorMessage(error)))}`);
    process.exitCode = error instanceof InstallCancelledError && error.interrupted ? 130 : 1;
  }
}

void main();
