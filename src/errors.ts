/** 错误码 -> 退出码映射 */
export type ErrorCode =
  | "USAGE"
  | "CONFIG"
  | "NOT_FOUND"
  | "ANCHOR"
  | "LEAK"
  | "GIT"
  | "NPM"
  | "NETWORK"
  | "IO"
  | "UNKNOWN";

export class BuddyKitError extends Error {
  readonly code: ErrorCode;
  readonly detail?: unknown;

  constructor(code: ErrorCode, message: string, detail?: unknown) {
    super(message);
    this.name = "BuddyKitError";
    this.code = code;
    this.detail = detail;
  }
}

export class UsageError extends BuddyKitError {
  constructor(message: string) {
    super("USAGE", message);
  }
}

export class ConfigError extends BuddyKitError {
  constructor(message: string, detail?: unknown) {
    super("CONFIG", message, detail);
  }
}

export class NotFoundError extends BuddyKitError {
  constructor(message: string) {
    super("NOT_FOUND", message);
  }
}

export class AnchorError extends BuddyKitError {
  constructor(message: string, detail?: unknown) {
    super("ANCHOR", message, detail);
  }
}

export class LeakError extends BuddyKitError {
  constructor(message: string, detail?: unknown) {
    super("LEAK", message, detail);
  }
}

export function exitCodeFor(err: unknown): number {
  if (err instanceof BuddyKitError) {
    switch (err.code) {
      case "USAGE":
      case "CONFIG":
        return 2;
      case "NOT_FOUND":
        return 3;
      case "ANCHOR":
      case "LEAK":
        return 5;
      case "GIT":
      case "NPM":
      case "NETWORK":
        return 4;
      default:
        return 1;
    }
  }
  return 1;
}

export function errorCodeFor(err: unknown): ErrorCode {
  if (err instanceof BuddyKitError) return err.code;
  return "UNKNOWN";
}

export function describeError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
