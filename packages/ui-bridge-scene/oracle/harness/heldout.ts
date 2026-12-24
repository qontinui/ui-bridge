/**
 * Which family a cluster's held-out seeds are drawn in. It is named by the
 * caller: after a fix no bank case of the cluster fails any more, so it cannot
 * be inferred. Whatever the bank and the known list still record must agree.
 */
export interface KnownFailure {
  case: string;
  fingerprint: string;
}

export function heldoutFamily(
  cluster: string,
  options: { family?: string; case?: string },
  bank: { family: string; cluster?: string }[],
  known: KnownFailure[]
): string {
  const { family } = options;
  if (!family) throw new Error('heldout needs --family: it is never inferred');
  const recorded = [
    ...bank.filter((c) => c.cluster === cluster).map((c) => c.family),
    ...known.filter((k) => k.fingerprint === cluster).map((k) => k.case.split('/')[0]),
    ...(options.case?.includes('/') ? [options.case.split('/')[0]] : []),
  ];
  const other = recorded.find((f) => f !== family);
  if (other) throw new Error(`cluster ${cluster} is recorded in family ${other}, not ${family}`);
  return family;
}
