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
