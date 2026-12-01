/** Browser-safe contracts for the filesystem-backed skill library. */
export const SKILL_LIMITS = {
  uploadBytes: 10 * 1024 ** 2,
  packageBytes: 25 * 1024 ** 2,
  files: 1000,
  textBytes: 1024 ** 2,
  timeoutMs: 5 * 60_000,
} as const;
export type SkillScope = string | null;
export interface SkillSummary {
  id: string;
  name: string;
  description: string;
  scope: "shared" | "agent";
  error?: string;
  overridden?: boolean;
}
export interface SkillFile {
  path: string;
  size: number;
}
export interface SkillDetail extends SkillSummary {
  files: SkillFile[];
}
export interface SkillList {
  skills: SkillSummary[];
  sharedSkills: SkillSummary[];
}
export interface SkillImport {
  id: string;
  status: "preparing" | "ready" | "completed" | "failed";
  skills: SkillSummary[];
  conflicts: string[];
  error?: string;
}
