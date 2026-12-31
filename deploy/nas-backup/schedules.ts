export const pvcBackupClaims = {
  agents: [
    "data-hermes-0",
    "data-t3code-0",
    "t3state-t3code-0",
    "data-t3code-desktop-0",
    "t3state-t3code-desktop",
    "console-model-feedback",
    "panel-stats",
  ],
  "email-agent": ["email-classifier-state", "email-classifier-neural"],
  work: [
    "data-work-t3code-ssd",
    "t3state-work-t3code-ssd",
    "t3state-work-t3code-0",
    "data-work-t3code-desktop",
    "t3state-work-t3code-desktop",
  ],
} as const;

export const workVmDrillName = "work-vm-restore-drill";
