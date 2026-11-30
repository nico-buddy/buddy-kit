import { spawnSync } from "node:child_process";
import { BuddyKitError, type ErrorCode } from "./errors";

export interface CmdResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  status: number | null;
  command: string;
}

/** 跨平台执行命令，不抛异常，返回结构化结果 */
export function run(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}
): CmdResult {
  const isWindows = process.platform === "win32";
  // Windows 下 npm/npx 是 .cmd，必须通过 shell 执行（cmd /c）
  const useShell = isWindows && /^(npm|npx|npm\.cmd|npx\.cmd)$/.test(command);
  const r = spawnSync(command, args, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    shell: useShell,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    ok: r.status === 0,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
    status: r.status,
    command: [command, ...args].join(" "),
  };
}

/** 执行命令，失败时抛 BuddyKitError */
export function runOrThrow(
  command: string,
  args: string[],
  code: ErrorCode,
  options: { cwd?: string; env?: NodeJS.ProcessEnv; hint?: string } = {}
): CmdResult {
  const r = run(command, args, options);
  if (!r.ok) {
    const detail = (r.stderr || r.stdout).trim().slice(0, 2000);
    throw new BuddyKitError(
      code,
      `命令失败：${r.command}${options.hint ? `（${options.hint}）` : ""}\n${detail}`,
      { status: r.status }
    );
  }
  return r;
}

/** 获取 git 仓库当前 commit */
export function gitHead(cwd: string): string {
  const r = runOrThrow("git", ["rev-parse", "HEAD"], "GIT", { cwd });
  return r.stdout.trim();
}

/** 判断目录是否是 git 仓库 */
export function isGitRepo(dir: string): boolean {
  const r = run("git", ["rev-parse", "--git-dir"], { cwd: dir });
  return r.ok;
}
