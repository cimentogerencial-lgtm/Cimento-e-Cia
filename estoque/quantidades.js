export function entryAllocations(entry) {
  if (!Array.isArray(entry.allocations)) entry.allocations = [];
  return entry.allocations;
}

export function entryAllocatedQuantity(entry) {
  return entryAllocations(entry).reduce(
    (sum, allocation) => sum + Number(allocation.qty || 0),
    0,
  );
}

export function entryRemainingQuantity(entry) {
  return Math.max(
    0,
    Number(entry.quantity || 0) - entryAllocatedQuantity(entry),
  );
}
