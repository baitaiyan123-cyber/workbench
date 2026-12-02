export type ConnectionPrerequisite = "AUTH_REQUIRED";

export function getConnectionPrerequisite(
  hasCredentials: boolean,
  _hasWorkspace: boolean,
): ConnectionPrerequisite | null {
  if (!hasCredentials) return "AUTH_REQUIRED";
  return null;
}
