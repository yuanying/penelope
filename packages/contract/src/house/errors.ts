// The words in `error` of the house's refusals that its screens tell apart:
// the house writes them, and the house's screen and the iPhone app compare
// them (docs/house/people.md). scripts/swift-contract.ts writes them out for the app.

export const HOUSE_ERRORS = {
  unauthorized: "unauthorized",
  notFound: "not found",
  connectionRequired: "connection-required",
  roomFull: "room is full",
  roomAccessDenied: "room access denied",
  outingClosed: "outing-closed",
  notAway: "not-away",
  deploymentUnsupported: "deployment-unsupported",
  reactionLimit: "reaction-limit",
  notLocationSender: "not-location-sender",
  staleSource: "stale-source",
  drawerUnsupported: "drawer-unsupported",
  orderLimit: "order-limit",
  invalidSleep: "invalid-sleep",
  sleepStatusUnavailable: "sleep-status-unavailable",
  agentPaused: "agent-paused",
  agentNotAwake: "agent-not-awake",
  sleepPending: "sleep-pending",
  approvalClosed: "approval-closed",
} as const;
