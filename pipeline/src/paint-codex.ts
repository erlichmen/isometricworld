import { spawn } from "node:child_process";
import { accessSync, closeSync, constants, existsSync, openSync, readFileSync } from "node:fs";
import { join, resolve as resolvePath } from "node:path";

export function codexPath() {
  // The app's CLI supports its model settings; an older Homebrew CLI may reject them.
  const bundled = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
  return process.env.CODEX_PATH || (existsSync(bundled) ? bundled : "codex");
}

export function codex(cwd: string, prompt: string, options: { images?: string[]; outputSchema?: string; output?: string } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const directory = resolvePath(cwd);
    const images = (options.images ?? ["input.png", "height.png", "style.png", "trees.png"]).map(image => resolvePath(directory, image));
    for (const image of images) accessSync(image, constants.R_OK);
    const logPath = join(directory, "codex.log"), log = openSync(logPath, "w");
    const executable = codexPath();
    const args = ["exec", "--skip-git-repo-check", "-s", "workspace-write", "-C", directory,
      ...images.flatMap(image => ["-i", image]),
      ...(options.outputSchema ? ["--output-schema", resolvePath(directory, options.outputSchema)] : []),
      ...(options.output ? ["-o", resolvePath(directory, options.output)] : []), "-"];
    const p = spawn(executable, args, { cwd: directory, stdio: ["pipe", log, log] });
    const timer = setTimeout(() => p.kill("SIGTERM"), 900_000);
    p.once("error", error => reject(new Error(`Could not start Codex (${executable}): ${error.message}`)));
    p.once("close", () => {
      clearTimeout(timer); closeSync(log);
      try {
        const detail = readFileSync(logPath, "utf8").slice(-4000).trim();
        if (/model_not_found|not supported when using Codex|not logged in|please (?:log|sign) in/i.test(detail)) {
          reject(new Error(`Codex cannot start painting. Check its model/login and update the CLI if needed.\n${detail}`));
        } else resolve(detail);
      } catch (error) { reject(error); }
    });
    p.stdin!.on("error", error => { if ((error as NodeJS.ErrnoException).code !== "EPIPE") reject(error); });
    p.stdin!.end(prompt);
  });
}
