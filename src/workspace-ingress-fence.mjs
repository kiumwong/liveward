// Explicit candidate-only operational ingress fence. Default off.
// This does not replace edge traffic shutdown, old-version isolation,
// draining already admitted provider/OAuth work, or a frozen backup cut.
export const workspaceIngressFenced = (env) =>
  env?.WORKSPACE_MAINTENANCE_FENCE !== undefined &&
  env.WORKSPACE_MAINTENANCE_FENCE !== "" &&
  env.WORKSPACE_MAINTENANCE_FENCE !== "false";

// During a compatible flag-off deployment after Workspace DDL, the
// founder/pilot route must stay disabled independently of presentation.
// This protects only the new compatible Worker, not old deployed versions.
export const legacyWorkspaceIngressDisabled = (env) =>
  env?.WORKSPACE_LEGACY_INGRESS_DISABLED !== undefined &&
  env.WORKSPACE_LEGACY_INGRESS_DISABLED !== "" &&
  env.WORKSPACE_LEGACY_INGRESS_DISABLED !== "false";

export function fencedWorkspaceRequest(request, env) {
  if (!workspaceIngressFenced(env)) return null;
  const path = new URL(request.url).pathname;
  if (path === "/api/studio/config" && request.method === "GET")
    return Response.json(
      { workspaceMountEnabled: false },
      { headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } },
    );
  if (
    path === "/api" ||
    path.startsWith("/api/") ||
    path === "/auth/test" ||
    path === "/s" ||
    path.startsWith("/s/") ||
    path === "/workspace-runtime" ||
    path.startsWith("/workspace-runtime/") ||
    !["GET", "HEAD"].includes(request.method)
  )
    return Response.json(
      { status: "maintenance" },
      {
        status: 503,
        headers: {
          "Cache-Control": "private, no-store",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  return null;
}
