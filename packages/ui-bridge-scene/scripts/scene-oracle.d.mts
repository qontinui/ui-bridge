export function verdict(
  input: { report?: unknown; unknown?: string },
  context: {
    sha: string;
    newestSha?: string;
    floor?: number;
    known: { case?: string; fingerprint: string }[];
  }
): { conformance: string; regression: string; reason?: string; unexpectedPass?: string[] };

export function burnIn(runs: { createdAt: string; report: unknown }[]): {
  runs: number;
  judged: number;
  days: number;
  spanDays: number;
  flipsAtConstantInputs: number;
  maxFamilyUnknownRate: number | null;
};

interface Kill {
  name: string;
  exit: number | null;
  killed: boolean;
  declaredSurvivor: boolean;
  ok: boolean;
}

export function certification(
  suite: {
    exit: number | null;
    success: boolean;
    testResults: { name: string; assertionResults: { status: string; meta?: object }[] }[];
  },
  kills: Kill[],
  context: {
    families: string[];
    files: string[];
    mutants: Record<string, { survives?: string; requiredFile: string }>;
  }
): { lines: string[]; ok: boolean };
