// Kubernetes quantity strings (cpu "4" or "250m", memory "16312384Ki",
// "1.5Gi"). Pure parsing, exercised by property tests, so every boundary
// that reads capacities uses one definition. Exabytes stay out of the
// table: beyond 2^53 a double loses precision, and no machine in this
// cluster will report an exabyte of memory.
const memoryUnitFactor = (unit: string): number => {
  switch (unit) {
    case "B": {
      return 1;
    }
    case "k": {
      return 1000;
    }
    case "Ki": {
      return 1024;
    }
    case "M": {
      return 1_000_000;
    }
    case "Mi": {
      return 1_048_576;
    }
    case "G": {
      return 1_000_000_000;
    }
    case "Gi": {
      return 1_073_741_824;
    }
    case "T": {
      return 1_000_000_000_000;
    }
    case "Ti": {
      return 1_099_511_627_776;
    }
    case "P": {
      return 1_000_000_000_000_000;
    }
    case "Pi": {
      return 1_125_899_906_842_624;
    }
    default: {
      return 0;
    }
  }
};

const QUANTITY = /^(?<value>\d+(?:\.\d+)?)(?<unit>[A-Za-z]+)?$/u;

export const parseCpuQuantity = (raw: string): number => {
  if (raw.endsWith("m")) {
    return Number(raw.slice(0, -1)) / 1000;
  }
  return Number(raw);
};

export const parseMemoryQuantity = (raw: string): number => {
  const match = QUANTITY.exec(raw);
  if (match === null) {
    return 0;
  }
  const value = Number(match.groups?.value);
  const unit = match.groups?.unit ?? "B";
  return value * memoryUnitFactor(unit);
};
