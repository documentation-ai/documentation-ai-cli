export type ValidationSeverity = 'error' | 'warning';

export interface ValidationFinding {
  severity: ValidationSeverity;
  code: string;
  message: string;
  /** What to do about it, when that is the same for every finding with this code. */
  hint?: string;
  file: string;
  line?: number;
  column?: number;
  pointer?: string;
}

export interface ValidateSummary {
  filesChecked: number;
  specsChecked: number;
  errorCount: number;
  warningCount: number;
}

export interface ValidateResult {
  ok: boolean;
  directory: string;
  errors: ValidationFinding[];
  warnings: ValidationFinding[];
  summary: ValidateSummary;
}
