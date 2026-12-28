export function assertExecutionPolicy(policy: ExecutionPolicy, request: ExecutionRequest, nowMs = Date.now()): void {
  validate(policy, request, nowMs);
}
