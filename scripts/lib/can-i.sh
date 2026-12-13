#!/bin/sh
# Capture kubectl auth can-i's answer and exit status independently. Warnings
# remain on stderr so they cannot change the authorization result.
can_i_probe() {
  if CAN_I_GOT="$(kubectl auth can-i "$@")"; then
    CAN_I_STATUS=0
  else
    CAN_I_STATUS=$?
  fi
}

# can-i returns 0 for yes and 1 for no. Treat every other output/status pair
# as a failed probe, including malformed output from a successful command.
can_i_matches() {
  case "$1:$CAN_I_GOT:$CAN_I_STATUS" in
    yes:yes:0 | no:no:1) return 0 ;;
    *) return 1 ;;
  esac
}
