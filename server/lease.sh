#!/usr/bin/env bash
# The world lease: one launcher at a time owns the Minecraft world, from its reset to the end of its runs.
# Source this file, then `lease_acquire` (exits the script if another live launcher holds it). The lease is a
# directory (mkdir is atomic) holding the owner's PID; a lease whose owner has died is taken over.
# Child commands see LORDSTAR_LEASE_PID, and reset-world.sh refuses to wipe a world leased to someone else.
LEASE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/.lease"

lease_acquire() {
  local owner
  for _ in 1 2 3; do
    if mkdir "$LEASE_DIR" 2>/dev/null; then
      echo "$$" > "$LEASE_DIR/pid"
      export LORDSTAR_LEASE_PID="$$"
      trap 'lease_release' EXIT
      return 0
    fi
    owner="$(cat "$LEASE_DIR/pid" 2>/dev/null || true)"
    if [ -n "$owner" ] && [ "$owner" != "$$" ] && kill -0 "$owner" 2>/dev/null; then
      echo "the Minecraft world is in use by another Lordstar launcher (pid $owner); wait for it or stop it first" >&2
      exit 1
    fi
    rm -rf "$LEASE_DIR" # its owner is gone
  done
  echo "could not take the world lease ($LEASE_DIR)" >&2
  exit 1
}

lease_release() {
  [ "$(cat "$LEASE_DIR/pid" 2>/dev/null)" = "$$" ] && rm -rf "$LEASE_DIR"
  return 0
}
