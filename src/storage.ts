import type { Platform, Report } from "./report.ts";

export type IssueState = "open" | "resolved" | "ignored";

export type SymbolFormat = "apple" | "r8" | "source-map";

export type StoredReport = Report & { user?: string; outdated?: boolean };

export type Batch = {
  issues: Array<{
    app: string;
    fingerprint: string;
    platform: Platform;
    type: string;
    message: string;
    normalizedMessage: string;
    culprit: string | null;
    version: string;
    isOutdated: boolean;
    count: number;
    firstAt: string;
    lastAt: string;
    visitors: Array<string>;
    examples: Array<StoredReport>;
  }>;
  dropped: Array<{ app: string; reason: string; count: number }>;
};

export type SavedIssue = {
  id: string;
  app: string;
  type: string;
  message: string;
  change: "new" | "returned" | null;
};

export type Issue = {
  id: string;
  app: string;
  platform: Platform;
  type: string;
  message: string;
  culprit: string | null;
  state: IssueState;
  stateChangedAt: Date | null;
  stateChangedBy: string | null;
  count: number;
  firstAt: Date;
  lastAt: Date;
  firstVersion: string;
  lastVersion: string;
};

export type Storage = {
  registerVersion: (app: string, version: string) => Promise<void>;
  save: (batch: Batch) => Promise<Array<SavedIssue>>;
  maintain: () => Promise<void>;
  /** Returns the gzip-compressed symbol file of one build. Without it, native stacks stay as they arrive. */
  loadSymbols?: (
    app: string,
    format: SymbolFormat,
    build: string,
  ) => Promise<Uint8Array | null>;
};
