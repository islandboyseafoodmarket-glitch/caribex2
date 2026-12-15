export type CustomerScreenPackage = {
  id: string;
  tracking: string;
  stage: string;
  last_scan_at: string | null;
};

function scanTime(value: string | null): number {
  const parsed = value ? new Date(value).getTime() : Number.NaN;
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

export function sortCustomerScreenPackagesNewestFirst<T extends CustomerScreenPackage>(packages: readonly T[]): T[] {
  return [...packages].sort((left, right) => {
    const leftTime = scanTime(left.last_scan_at);
    const rightTime = scanTime(right.last_scan_at);
    if (leftTime !== rightTime) return rightTime - leftTime;
    return left.tracking.localeCompare(right.tracking);
  });
}

export function isCustomerScreenPackagePickedUp(stage: string): boolean {
  return stage === "PICKED_UP";
}
