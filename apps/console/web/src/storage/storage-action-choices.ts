import { maxStorageGi } from "@homelab/api/actions";
import type {
  BackupStatus,
  ConsoleAction,
  PvcStatus,
} from "@homelab/api/actions";

import type { AppRoute } from "../registry/routes.ts";

export const pvcTarget = (route: AppRoute) => {
  if (route._tag === "Storage") {
    const { claim, namespace } = route.search;
    if (claim && namespace) {
      return { name: claim, namespace };
    }
  }
};

const storageWorkActive = (status: BackupStatus) =>
  status.activeBackup !== null ||
  status.activeDrill !== null ||
  status.activeCleanup !== null;

export const backupActions = (status: BackupStatus | null): ConsoleAction[] =>
  !status || storageWorkActive(status)
    ? []
    : [
        { _tag: "TriggerBackup", confirmation: true, target: status.target },
        { _tag: "RunRestoreDrill", confirmation: true, target: status.target },
      ];

export const pvcActions = (
  status: PvcStatus | null,
  backup: BackupStatus | null
): ConsoleAction[] => {
  if (!status) {
    return [];
  }
  const actions: ConsoleAction[] = [];
  const nextGi = Math.floor(status.requestedBytes / 1_073_741_824) + 1;
  if (status.canExpand && nextGi <= maxStorageGi) {
    actions.push({
      _tag: "ExpandPvc",
      confirmation: true,
      storageGi: nextGi,
      target: status.target,
    });
  }
  if (status.canCleanup && backup && !storageWorkActive(backup)) {
    actions.push({
      _tag: "CleanupPvc",
      confirmation: true,
      target: status.target,
    });
  }
  return actions;
};
