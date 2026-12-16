export type CustomerScreenPackage = {
  id: string;
  tracking: string;
  stage: string;
  created_at: string | null;
};

export type CustomerScreenContainer = {
  id: string;
  created_at: string | null;
};

function creationTime(value: string | null): number {
  const parsed = value ? new Date(value).getTime() : Number.NaN;
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

export function sortCustomerScreenPackagesNewestFirst<T extends CustomerScreenPackage>(packages: readonly T[]): T[] {
  return [...packages].sort((left, right) => {
    const leftTime = creationTime(left.created_at);
    const rightTime = creationTime(right.created_at);
    if (leftTime !== rightTime) return rightTime - leftTime;
    return left.tracking.localeCompare(right.tracking);
  });
}

export function isCustomerScreenPackagePickedUp(stage: string): boolean {
  return stage === "PICKED_UP";
}

export function areAllCustomerScreenPackagesPickedUp(stages: readonly string[]): boolean {
  return stages.length > 0 && stages.every(isCustomerScreenPackagePickedUp);
}

export function countEarlierUnloadedPackages(
  packages: readonly { stage: string; container_ids: readonly string[] }[],
  containers: readonly CustomerScreenContainer[],
): number {
  const containerTimes = new Map<string, number>();
  for (const container of containers) {
    const createdAt = creationTime(container.created_at);
    if (Number.isFinite(createdAt)) containerTimes.set(container.id, createdAt);
  }
  if (!containerTimes.size) return 0;

  const latestContainerTime = Math.max(...Array.from(containerTimes.values()));
  const earlierContainerIds = new Set(
    Array.from(containerTimes.entries()).filter(([, createdAt]) => createdAt < latestContainerTime).map(([id]) => id),
  );
  if (!earlierContainerIds.size) return 0;

  return packages.filter((shipment) =>
    shipment.stage === "ROATAN_PICKUP" &&
    !shipment.container_ids.some((id) => containerTimes.get(id) === latestContainerTime) &&
    shipment.container_ids.some((id) => earlierContainerIds.has(id)),
  ).length;
}

export function newlyAddedTvCustomerIds(
  previousCustomerIds: ReadonlySet<string> | null,
  currentCustomerIds: readonly string[],
): string[] {
  if (previousCustomerIds === null) return [];
  return currentCustomerIds.filter((id) => !previousCustomerIds.has(id));
}

export function isCustomerScreenPackageVisible(stage: string): boolean {
  return stage === "ROATAN_PICKUP";
}
